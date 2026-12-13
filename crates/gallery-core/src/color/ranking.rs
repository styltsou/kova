//! Ranking one photo's palette against the colors a user searched for.
//!
//! Ported from mnemee's `services/color-search` (`color-assignment.ts`, `color-search-ranker.ts`),
//! with the constants unchanged. Everything here is pure: no files, no cache. See
//! `docs/proposals/color/color.md` section 5.
//!
//! A photo matches when every searched color can be given its own palette color within
//! [`MAX_MATCH_DISTANCE`] (OKLab distance), so one palette color cannot stand for two searched
//! colors. A searched color is a point (a hex code) or a named region (`#blue`, see
//! [`super::names`]), which is measured from its nearest edge with its own, tighter limits. Among the possible assignments the one with the least total distance wins, and
//! prominence only breaks ties. The score multiplies how close each match is by how prominent the
//! matched palette color is, then blends the geometric mean with the worst match.

use super::names::{NamedColor, REGION_MAX_DISTANCE, REGION_SIGMA, named_color};
use super::oklab::{Oklab, hex, parse_hex};
use super::palette::{MAX_COLORS, PaletteColor};

/// Most colors a search can hold.
pub const MAX_QUERY_COLORS: usize = 5;
/// Searched colors this close are one color; the first is kept.
pub const DUPLICATE_DISTANCE: f32 = 0.008;
/// A palette color further than this from a searched color cannot stand for it.
pub const MAX_MATCH_DISTANCE: f32 = 0.12;
/// Width of the Gaussian that turns a distance into a score.
const SIGMA: f32 = 0.075;
/// A result needs at least this relevance, however poor the other results are.
pub const ABSOLUTE_FLOOR: f32 = 0.24;
/// A result needs at least this share of the best result's relevance.
pub const RELATIVE_FLOOR: f32 = 0.4;

/// A color the user searched for: an exact color, or a name standing for a region of colors.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct QueryColor {
    /// The exact color, or the name's typical shade.
    pub rgb: [u8; 3],
    pub oklab: Oklab,
    /// The name, for a named color.
    pub named: Option<&'static NamedColor>,
}

impl QueryColor {
    pub fn new(rgb: [u8; 3]) -> Self {
        Self {
            rgb,
            oklab: Oklab::from_srgb(rgb),
            named: None,
        }
    }

    pub fn named(named: &'static NamedColor) -> Self {
        Self {
            named: Some(named),
            ..Self::new(named.swatch)
        }
    }

    /// A color as the search field sends it: `#rrggbb`, `#rgb` (the `#` optional), or a name.
    pub fn parse(text: &str) -> Option<Self> {
        parse_hex(text)
            .map(Self::new)
            .or_else(|| named_color(text.trim().trim_start_matches('#')).map(Self::named))
    }

    /// `#rrggbb`, or the name.
    pub fn label(&self) -> String {
        self.named
            .map_or_else(|| hex(self.rgb), |named| named.name.to_owned())
    }

    /// How far `color` is from what was searched: from the point, or from the region's edge.
    pub fn distance(&self, color: Oklab) -> f32 {
        match self.named {
            Some(named) => named.distance(color),
            None => self.oklab.distance(color),
        }
    }

    /// Past this distance a palette color cannot stand for this searched color.
    pub fn max_distance(&self) -> f32 {
        if self.named.is_some() {
            REGION_MAX_DISTANCE
        } else {
            MAX_MATCH_DISTANCE
        }
    }

    fn sigma(&self) -> f32 {
        if self.named.is_some() {
            REGION_SIGMA
        } else {
            SIGMA
        }
    }

    /// The same search color: the same name, or exact colors closer than [`DUPLICATE_DISTANCE`].
    fn duplicates(&self, other: &Self) -> bool {
        match (self.named, other.named) {
            (Some(a), Some(b)) => a.name == b.name,
            (None, None) => self.oklab.distance(other.oklab) <= DUPLICATE_DISTANCE,
            _ => false,
        }
    }
}

impl From<[u8; 3]> for QueryColor {
    fn from(rgb: [u8; 3]) -> Self {
        Self::new(rgb)
    }
}

/// The searched colors without duplicates (the first of a group stays), in the order given.
pub fn normalize_query<C: Copy + Into<QueryColor>>(colors: &[C]) -> Vec<QueryColor> {
    let mut kept: Vec<QueryColor> = Vec::new();
    for &color in colors {
        let color = color.into();
        if !kept.iter().any(|existing| existing.duplicates(&color)) {
            kept.push(color);
        }
    }
    kept
}

/// One searched color matched to one palette color.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Match {
    /// Index into the searched colors.
    pub query: usize,
    /// Index into the palette.
    pub palette: usize,
    pub distance: f32,
}

/// A cost no allowed pairing reaches: a pairing further apart than its color's limit.
const FORBIDDEN: f64 = 1e3;
/// How much a prominent palette color is preferred over an equally close one: far below any
/// difference in distance, so it only settles exact ties.
const PROMINENCE_PREFERENCE: f64 = 1e-9;

/// The one-to-one assignment of every searched color to a palette color within
/// [`MAX_MATCH_DISTANCE`] with the least total distance, or `None` when there is none. Of two
/// assignments equally far in total, the one with the more prominent palette colors wins.
///
/// The Hungarian algorithm on at most five searched colors and the ten palette colors, with no
/// allocation: it takes about a microsecond even when every palette color is near every searched
/// color (a black-and-white library searched for grays). Trying every assignment, as mnemee's
/// bitmask search does, took 190 µs for the same palette.
pub fn assign(query: &[QueryColor], palette: &[PaletteColor]) -> Option<Vec<Match>> {
    const ROWS: usize = MAX_QUERY_COLORS;
    const COLUMNS: usize = MAX_COLORS;
    let (n, m) = (query.len(), palette.len());
    if n == 0 || n > ROWS || n > m || m > COLUMNS {
        return None;
    }
    // cost[i][j]: searched color i with palette color j (1-based, as the algorithm wants).
    let mut cost = [[FORBIDDEN; COLUMNS + 1]; ROWS + 1];
    let mut distance = [[0.0_f32; COLUMNS + 1]; ROWS + 1];
    for (i, q) in query.iter().enumerate() {
        let mut any = false;
        for (j, color) in palette.iter().enumerate() {
            let d = q.distance(color.oklab);
            distance[i + 1][j + 1] = d;
            if d <= q.max_distance() {
                any = true;
                let prominence = f64::from(color.coverage + color.salience);
                cost[i + 1][j + 1] = f64::from(d) - PROMINENCE_PREFERENCE * prominence;
            }
        }
        // Most photos end here: some searched color has nothing near it.
        if !any {
            return None;
        }
    }

    let mut u = [0.0_f64; ROWS + 1];
    let mut v = [0.0_f64; COLUMNS + 1];
    // `owner[j]`: the row holding column j (0: nobody).
    let mut owner = [0_usize; COLUMNS + 1];
    let mut way = [0_usize; COLUMNS + 1];
    for row in 1..=n {
        owner[0] = row;
        let mut column = 0;
        let mut slack = [f64::INFINITY; COLUMNS + 1];
        let mut used = [false; COLUMNS + 1];
        loop {
            used[column] = true;
            let current = owner[column];
            let mut delta = f64::INFINITY;
            let mut next = 0;
            for j in 1..=m {
                if used[j] {
                    continue;
                }
                let reduced = cost[current][j] - u[current] - v[j];
                if reduced < slack[j] {
                    slack[j] = reduced;
                    way[j] = column;
                }
                if slack[j] < delta {
                    delta = slack[j];
                    next = j;
                }
            }
            for j in 0..=m {
                if used[j] {
                    u[owner[j]] += delta;
                    v[j] -= delta;
                } else {
                    slack[j] -= delta;
                }
            }
            column = next;
            if owner[column] == 0 {
                break;
            }
        }
        loop {
            let before = way[column];
            owner[column] = owner[before];
            column = before;
            if column == 0 {
                break;
            }
        }
    }

    let mut matches: Vec<Match> = (1..=m)
        .filter(|&j| owner[j] != 0)
        .map(|j| Match {
            query: owner[j] - 1,
            palette: j - 1,
            distance: distance[owner[j]][j],
        })
        .collect();
    // A forbidden pairing in the best assignment means no allowed assignment exists.
    if matches
        .iter()
        .any(|found| found.distance > query[found.query].max_distance())
    {
        return None;
    }
    matches.sort_by_key(|found| found.query);
    Some(matches)
}

/// How well `palette` answers the search, 0 to 1, or `None` when some searched color has no
/// palette color to stand for it.
pub fn relevance(query: &[QueryColor], palette: &[PaletteColor]) -> Option<f32> {
    let matches = assign(query, palette)?;
    let scores: Vec<f32> = matches
        .iter()
        .map(|m| {
            let color = &palette[m.palette];
            let sigma = query[m.query].sigma();
            let closeness = (-0.5 * (m.distance / sigma).powi(2)).exp();
            let prominence = 0.7 + 0.15 * color.coverage.sqrt() + 0.15 * color.salience;
            closeness * prominence
        })
        .collect();
    let geometric_mean = (scores.iter().map(|s| s.ln()).sum::<f32>() / scores.len() as f32).exp();
    let worst = scores.iter().copied().fold(f32::INFINITY, f32::min);
    Some(0.8 * geometric_mean + 0.2 * worst)
}

/// The least relevance a result may have, given the best one found.
pub fn cutoff(best: f32) -> f32 {
    ABSOLUTE_FLOOR.max(RELATIVE_FLOOR * best)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn oklab(l: f32, a: f32, b: f32) -> Oklab {
        Oklab { l, a, b }
    }

    fn color(oklab: Oklab, coverage: f32, salience: f32, accent: bool) -> PaletteColor {
        PaletteColor {
            rgb: oklab.to_srgb(),
            oklab,
            coverage,
            salience,
            accent,
        }
    }

    fn query(oklab: Oklab) -> QueryColor {
        QueryColor {
            rgb: oklab.to_srgb(),
            oklab,
            named: None,
        }
    }

    const RED: Oklab = Oklab {
        l: 0.628,
        a: 0.225,
        b: 0.126,
    };
    const GREEN: Oklab = Oklab {
        l: 0.728,
        a: -0.171,
        b: 0.091,
    };

    fn red_and_green() -> Vec<PaletteColor> {
        vec![color(RED, 0.6, 0.8, false), color(GREEN, 0.2, 0.9, true)]
    }

    #[test]
    fn near_duplicate_searched_colors_collapse_to_the_first() {
        let first = RED.to_srgb();
        let near = oklab(0.631, 0.225, 0.126).to_srgb();
        let other = GREEN.to_srgb();
        let kept = normalize_query(&[first, near, other]);
        assert_eq!(
            kept.iter().map(|c| c.rgb).collect::<Vec<_>>(),
            [first, other]
        );
        // Distinct colors that are merely similar stay.
        assert_eq!(normalize_query(&[[200, 20, 20], [200, 60, 20]]).len(), 2);
    }

    #[test]
    fn every_searched_color_gets_its_own_palette_color() {
        let matches = assign(&[query(RED), query(GREEN)], &red_and_green()).expect("assigned");
        assert_eq!(
            matches.iter().map(|m| m.palette).collect::<Vec<_>>(),
            [0, 1]
        );
    }

    #[test]
    fn one_palette_color_cannot_satisfy_two_searched_colors() {
        let palette = [color(RED, 0.6, 0.8, false)];
        let near_red = oklab(0.635, 0.22, 0.13);
        assert!(assign(&[query(RED), query(near_red)], &palette).is_none());
        // Nor can two palette colors that are both far from the second searched color.
        assert!(assign(&[query(RED), query(GREEN)], &palette).is_none());
    }

    #[test]
    fn the_closest_assignment_wins_before_prominence_is_considered() {
        let palette = [
            color(RED, 0.0, 0.0, false),
            color(oklab(0.64, 0.225, 0.126), 1.0, 1.0, false),
        ];
        let matches = assign(&[query(RED)], &palette).expect("assigned");
        assert_eq!(matches[0].palette, 0);
    }

    #[test]
    fn the_assignment_may_leave_a_closer_color_to_another_searched_color() {
        // Both searched colors prefer palette 0, but together they are closest when the first
        // takes palette 1.
        let a = oklab(0.60, 0.10, 0.00);
        let b = oklab(0.60, 0.15, 0.00);
        let palette = [
            color(oklab(0.60, 0.13, 0.00), 0.5, 0.5, false),
            color(a, 0.5, 0.5, false),
        ];
        let matches = assign(&[query(a), query(b)], &palette).expect("assigned");
        let by_query: Vec<usize> = matches.iter().map(|m| m.palette).collect();
        assert_eq!(by_query, [1, 0]);
    }

    #[test]
    fn a_distance_over_the_limit_is_no_match_even_for_a_lone_color() {
        let far = oklab(0.628 + MAX_MATCH_DISTANCE + 0.01, 0.225, 0.126);
        assert!(relevance(&[query(far)], &[color(RED, 1.0, 1.0, false)]).is_none());
    }

    #[test]
    fn a_small_vivid_accent_stays_searchable() {
        let palette = [color(RED, 0.01, 1.0, true)];
        let found = relevance(&[query(RED)], &palette).expect("matches");
        assert!(found > 0.6, "{found}");
    }

    #[test]
    fn a_closer_and_more_prominent_color_scores_higher() {
        let search = [query(RED)];
        let exact_big = relevance(&search, &[color(RED, 0.5, 0.8, false)]).unwrap();
        let exact_small = relevance(&search, &[color(RED, 0.01, 0.2, false)]).unwrap();
        let near_big = relevance(
            &search,
            &[color(oklab(0.66, 0.225, 0.126), 0.5, 0.8, false)],
        )
        .unwrap();
        assert!(exact_big > exact_small, "{exact_big} {exact_small}");
        assert!(exact_big > near_big, "{exact_big} {near_big}");
    }

    #[test]
    fn the_worst_match_pulls_a_multi_color_score_down() {
        let search = [query(RED), query(GREEN)];
        let good = relevance(&search, &red_and_green()).unwrap();
        let mut weak = red_and_green();
        weak[1] = color(oklab(0.728 + 0.1, -0.171, 0.091), 0.2, 0.9, true);
        let worse = relevance(&search, &weak).unwrap();
        assert!(good > worse, "{good} {worse}");
    }

    #[test]
    fn the_cutoff_never_goes_below_the_absolute_floor() {
        assert_eq!(cutoff(0.23), ABSOLUTE_FLOOR);
        assert_eq!(cutoff(0.0), ABSOLUTE_FLOOR);
        assert!((cutoff(0.9) - 0.36).abs() < 1e-6, "{}", cutoff(0.9));
    }

    /// Every assignment of the searched colors to distinct palette colors within the limit; the
    /// least total distance, or `None`.
    fn brute_force(query: &[QueryColor], palette: &[PaletteColor]) -> Option<f32> {
        fn go(
            query: &[QueryColor],
            palette: &[PaletteColor],
            used: &mut Vec<bool>,
            at: usize,
        ) -> Option<f32> {
            if at == query.len() {
                return Some(0.0);
            }
            let mut best: Option<f32> = None;
            for j in 0..palette.len() {
                let d = query[at].distance(palette[j].oklab);
                if used[j] || d > query[at].max_distance() {
                    continue;
                }
                used[j] = true;
                if let Some(rest) = go(query, palette, used, at + 1) {
                    best = Some(best.map_or(d + rest, |b| b.min(d + rest)));
                }
                used[j] = false;
            }
            best
        }
        go(query, palette, &mut vec![false; palette.len()], 0)
    }

    #[test]
    fn the_assignment_is_the_closest_one_there_is_for_any_palette() {
        let mut seed = 0x2545_f491_4f6c_dd1d_u64;
        let mut next = move || {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            (seed % 10_000) as f32 / 10_000.0
        };
        let (mut found, mut refused) = (0, 0);
        for case in 0..4000 {
            // Crowded around a middle gray, so that many colors compete for the same ones.
            let spread = if case % 2 == 0 { 0.06 } else { 0.25 };
            let around = |next: &mut dyn FnMut() -> f32| Oklab {
                l: 0.6 + (next() - 0.5) * spread,
                a: (next() - 0.5) * spread,
                b: (next() - 0.5) * spread,
            };
            let queries = 1 + (next() * 4.99) as usize;
            let colors = 1 + (next() * 9.99) as usize;
            // Every third case mixes in names: grays around the middle gray, and muted hues.
            let names = ["gray", "beige", "blue", "brown", "green"];
            let query: Vec<_> = (0..queries)
                .map(|_| {
                    let pick = next();
                    if case % 3 == 0 && pick < 0.4 {
                        let name = names[(next() * 4.99) as usize];
                        QueryColor::named(named_color(name).unwrap())
                    } else {
                        query(around(&mut next))
                    }
                })
                .collect();
            let palette: Vec<_> = (0..colors)
                .map(|_| color(around(&mut next), next(), next(), false))
                .collect();
            let expected = brute_force(&query, &palette);
            let got = assign(&query, &palette);
            match (expected, got) {
                (None, None) => refused += 1,
                (Some(total), Some(matches)) => {
                    found += 1;
                    let sum: f32 = matches.iter().map(|m| m.distance).sum();
                    assert!(
                        (sum - total).abs() < 1e-4,
                        "case {case}: {sum} against {total}"
                    );
                    // Each searched color once, each palette color at most once, all in range.
                    let mut columns: Vec<_> = matches.iter().map(|m| m.palette).collect();
                    columns.sort_unstable();
                    columns.dedup();
                    assert_eq!(columns.len(), query.len(), "case {case}");
                    assert_eq!(
                        matches.iter().map(|m| m.query).collect::<Vec<_>>(),
                        (0..query.len()).collect::<Vec<_>>()
                    );
                    assert!(
                        matches
                            .iter()
                            .all(|m| m.distance <= query[m.query].max_distance())
                    );
                }
                (expected, got) => panic!("case {case}: {expected:?} against {got:?}"),
            }
        }
        // The cases were not all the same easy answer.
        assert!(
            found > 500 && refused > 500,
            "{found} found, {refused} refused"
        );
    }

    #[test]
    fn a_name_matches_any_shade_in_its_region_fully_and_neutral_gray_not_at_all() {
        let blue = QueryColor::named(named_color("blue").unwrap());
        let shade = |rgb: [u8; 3]| color(Oklab::from_srgb(rgb), 0.5, 0.5, false);
        // Navy and sky are both blue, equally: no distance inside the region.
        let navy = relevance(&[blue], &[shade([0x1f, 0x2f, 0x5a])]).unwrap();
        let sky = relevance(&[blue], &[shade([0x87, 0xce, 0xeb])]).unwrap();
        assert!((navy - sky).abs() < 1e-6, "{navy} {sky}");
        // A hex code for the swatch would miss navy entirely.
        assert!(relevance(&[QueryColor::new(blue.rgb)], &[shade([0x1f, 0x2f, 0x5a])]).is_none());
        // Neutral gray is no blue: below the floor every search applies. A bluish gray (slate) is
        // blue enough to be found, though less than a real blue.
        let gray = relevance(&[blue], &[shade([0x80, 0x80, 0x80])]).unwrap_or(0.0);
        assert!(gray < ABSOLUTE_FLOOR, "{gray}");
        let slate = relevance(&[blue], &[shade([0x6a, 0x70, 0x78])]).unwrap();
        assert!(slate >= ABSOLUTE_FLOOR && slate < navy, "{slate} {navy}");
    }

    #[test]
    fn names_and_hex_codes_parse_and_label_as_the_field_sends_them() {
        assert_eq!(
            QueryColor::parse("#C0392B").map(|c| c.label()),
            Some("#c0392b".into())
        );
        assert_eq!(
            QueryColor::parse("blue").map(|c| c.label()),
            Some("blue".into())
        );
        assert_eq!(
            QueryColor::parse("#Grey").map(|c| c.label()),
            Some("gray".into())
        );
        assert_eq!(QueryColor::parse("papayawhip"), None);
        // The same name twice is one color; a name and its own swatch's hex are two.
        let blue = QueryColor::parse("blue").unwrap();
        let swatch = QueryColor::new(blue.rgb);
        assert_eq!(normalize_query(&[blue, blue]).len(), 1);
        assert_eq!(normalize_query(&[blue, swatch]).len(), 2);
    }

    #[test]
    fn an_empty_search_or_palette_matches_nothing() {
        assert!(assign(&[], &red_and_green()).is_none());
        assert!(assign(&[query(RED)], &[]).is_none());
        assert!(relevance(&[query(RED)], &[]).is_none());
    }
}
