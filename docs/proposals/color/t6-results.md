# Color search, round 2: T6a results (matching)

Approved by the human on 2026-12-20 ("Approve and build", `t6-design.md`). T6a is built and its
gate is passed (2026-12-20): the numbers and the names are settled (**Settled at the gate**, below).
T6b (keyboard rules for the search field, pills and results) is built too (**T6b: keyboard rules**,
below) and waits for the human's check in the native Linux window.

## What changed

- **Matching by share** (`gallery-core/src/color/ranking.rs`). A searched color's weight for each
  palette color is its *membership*, 0 to 1; the photo's *share* of that color is the coverage of
  every palette color times its membership, added up (so a sky the palette splits into three blues
  counts together, and a speck counts as a speck). A photo is shown only if every searched color
  reaches the minimum share; its relevance is the smallest share. The Hungarian assignment, the
  Gaussian closeness, the prominence blend and the relative cutoff (0.4 × best) are gone.
- **Hex codes, a small area:** full weight within 0.03 (OKLab), fading smoothly (smoothstep) to
  nothing at 0.08; today's reach was 0.12.
- **Names, broad and soft** (`names.rs`): the same hue arcs and lightness and chroma ranges as T5b,
  but past each range the weight fades over a margin (hue 25°, lightness 0.1, chroma 0.04) instead
  of stopping at an edge, so neighbouring names overlap. A true neutral (chroma under 0.008) never
  counts for a hued name, however soft the margin: its hue is noise.
- **Colors alone:** the most of the color first; equal shares newest first.
- **Words and colors:** `color_rank` keeps the word results in the order given and only filters
  them (minimum share for word results, its own setting). The frontend already sends the words'
  ranked order (names, then meaning), so results now keep it. Comments and tests updated
  (`field-search.ts`, `use-palette-results.ts`; the test mock now filters in order instead of
  reversing).
- All numbers live in one place, `Matching::DEFAULT`. The first draft, before the suggestion below:

| Setting | Now | Meaning |
|---|---|---|
| `hex_core` | 0.03 | hex code: full weight up to this distance |
| `hex_edge` | 0.08 | hex code: no weight from this distance |
| `hue_margin` | 25° | name: hue fade past its arc |
| `lightness_margin` | 0.1 | name: lightness fade past its range |
| `chroma_margin` | 0.04 | name: chroma fade past its range |
| `min_share` | 5% | least share of the photo every searched color must cover |
| (with words) | 5% | the same, filtering word results; now one rule for both |

## Calibration report

```text
cargo run --release -p gallery-core --example color_calibration -- <out-dir> ~/Documents/hd ~/Pictures
```

It reads the photos (never writes next to them), computes their palettes as the cache does, and
writes `<out-dir>/index.html` with a thumbnail per photo. For six hex codes and all thirteen names it
shows every photo the color covers at least 1% of, most first, with red lines at 30%, 20%, 10%, 5%
and 2%, the photo's palette with the colors that count marked, today's rule beside it for hex codes,
and how the counts move with a narrower or wider hex area (edge 0.06, 0.08, 0.10) or name band (hue
margin 15°, 25°, 35°). Run on the human's 311 photos (236 in `~/Documents/hd`, 75 in `~/Pictures`)
in about 20 s:

| Searched | Today | ≥ 30% | ≥ 20% | ≥ 10% | ≥ 5% | ≥ 2% |
|---|---|---|---|---|---|---|
| `#3a74d4` | 34 | 0 | 0 | 3 | 6 | 7 |
| `#87ceeb` | 81 | 2 | 3 | 5 | 9 | 14 |
| `#4aa356` | 16 | 0 | 0 | 0 | 0 | 0 |
| `#c0392b` | 34 | 0 | 1 | 1 | 1 | 2 |
| `#e9c43c` | 30 | 0 | 0 | 0 | 1 | 2 |
| `#e8812c` | 94 | 0 | 1 | 1 | 3 | 6 |
| `#red` | – | 14 | 33 | 53 | 84 | 124 |
| `#orange` | – | 8 | 17 | 37 | 57 | 78 |
| `#yellow` | – | 0 | 3 | 8 | 12 | 36 |
| `#green` | – | 8 | 11 | 22 | 30 | 42 |
| `#teal` | – | 8 | 12 | 17 | 24 | 29 |
| `#blue` | – | 25 | 44 | 59 | 74 | 92 |
| `#purple` | – | 4 | 7 | 14 | 21 | 35 |
| `#pink` | – | 3 | 8 | 20 | 34 | 65 |
| `#brown` | – | 180 | 204 | 223 | 234 | 243 |
| `#beige` | – | 85 | 123 | 180 | 201 | 215 |
| `#gray` | – | 207 | 242 | 281 | 291 | 299 |
| `#black` | – | 94 | 135 | 207 | 255 | 292 |
| `#white` | – | 19 | 32 | 90 | 152 | 186 |

What it shows:

- **Hex codes went from too loose to very strict.** Today `#3a74d4` shows 34 photos, 28 of them
  with the color in under 5% of the photo; the new matching shows 6 at 5%. A pasted hex is rarely
  exactly a photo's color, so a wider edge (0.10) or a lower minimum may suit hex codes better.
- **Hued names behave as a ballpark:** `#blue` keeps sea and sky photos first; 5% is a reasonable
  floor for them.
- **Neutrals and muted names need more.** Nearly every photo has 5% shadows (`#black` 255 of 311)
  or 5% gray (291), and **`#brown` and `#beige` take skin tones**, which lie in the muted orange
  range those names cover (`#brown` keeps 180 photos even at 30%). Options: a higher minimum for
  neutrals and muted names (say 20–30%), narrower margins for them, or moving skin-like
  lightness and chroma out of `#brown` and `#beige`.

## Settled at the gate (2026-12-20)

The human asked for suggested numbers, then cut the names to the basic colors and left the rest to
Claude ("do what you think is best"). The numbers were tried on the human's palettes with a script
that mirrors the Rust matching, then run through the report.

| Setting | First draft | Settled | Why |
|---|---|---|---|
| Hex area | full to 0.03, none at 0.08 | full to **0.04**, none at **0.10** | 0.03/0.08 found almost nothing (`#3a74d4`: 6 photos, `#c0392b`: 3); 0.04/0.10 finds the same shade under different light (9 and 4) and still far less than the old 0.12 (34 and 34, mostly specks) |
| Minimum, hex codes and hued names | 5% | **5%** | keeps sea and sky first for `#blue`; below it are specks |
| Minimum, `#black` `#white` | 5% | **20%** | 5% shadow is in 250 of 311 photos |
| Minimum among word results | 5% | **the same** | a pill means "this photo has that color", with or without words |
| Name margins (hue, lightness, chroma) | 25°, 0.1, 0.04 | **25°, 0.08, 0.03** | hue stays broad (the ballpark); the narrower lightness and chroma fades keep pale skin out of orange |
| `#orange` chroma | from 0.10 | from **0.13** | every orange tried (rust to amber) is 0.127 or more; tanned skin is 0.10 to 0.115 |
| Names | 13 | **9**: red, orange, yellow, green, blue, purple, pink, black, white | the basic colors; see below |
| `#green`, `#blue` hue arcs | 115–170°, 215–280° | **115–190°**, **190–280°** | they meet where teal was, so teal and turquoise count for both |

**Names dropped** (the human's call, 2026-12-20):

- `#teal`: more specific than the other names; green and blue now share its hues.
- `#brown` and `#beige`: most of the human's photos are of people, and skin has their colors. A
  tighter band kept lit skin out of beige, but skin in shade is brown by color, and any band that
  left it out left out wood and coffee too (`#brown` still kept 188 of 311 photos, mostly people).
- `#gray`: even at 20% it kept 214 of 311 photos; a filter that keeps most photos does little.
- The alias `#grey` went with it.

`#brown` and the others are now plain words. A hex code still searches any of those colors, in its
small area. Names have a kind (`NameKind`: hued or neutral), which picks their minimum.

Settled, on the same 311 photos ("Shown" is what search shows):

| Searched | Today | Shown | ≥ 30% | ≥ 20% | ≥ 10% | ≥ 5% | ≥ 2% |
|---|---|---|---|---|---|---|---|
| `#3a74d4` | 34 | 9 at 5% | 1 | 1 | 7 | 9 | 11 |
| `#87ceeb` | 81 | 23 at 5% | 3 | 4 | 9 | 23 | 30 |
| `#4aa356` | 16 | 0 at 5% | 0 | 0 | 0 | 0 | 1 |
| `#c0392b` | 34 | 2 at 5% | 0 | 1 | 1 | 2 | 5 |
| `#e9c43c` | 30 | 2 at 5% | 0 | 0 | 1 | 2 | 4 |
| `#e8812c` | 94 | 10 at 5% | 0 | 1 | 5 | 10 | 25 |
| `#red` | – | 58 at 5% | 12 | 23 | 41 | 58 | 95 |
| `#orange` | – | 5 at 5% | 1 | 2 | 4 | 5 | 10 |
| `#yellow` | – | 10 at 5% | 0 | 3 | 7 | 10 | 27 |
| `#green` | – | 33 at 5% | 8 | 14 | 24 | 33 | 47 |
| `#blue` | – | 74 at 5% | 28 | 43 | 58 | 74 | 91 |
| `#purple` | – | 18 at 5% | 3 | 4 | 13 | 18 | 27 |
| `#pink` | – | 30 at 5% | 2 | 4 | 16 | 30 | 55 |
| `#black` | – | 126 at 20% | 90 | 126 | 194 | 250 | 288 |
| `#white` | – | 32 at 20% | 19 | 32 | 79 | 137 | 169 |

## T6b: keyboard rules (2026-12-20)

Started on the human's "Start T6b". The rules are those of `t6-design.md` §4, now in
`docs/interaction.md` (folder search **Keys**, the palette's **Keys**, and the pills).

**What was wrong.** In the palette the field keeps focus and Left and Right stepped through the
results only "while the text cursor is at the end". With pills and no words the cursor is at the
start and the end at once, so Left selected a pill instead of the result to the left, and Right
on the pill came back: the arrows bounced between the pills and the results. In the folder
search, Down from the field focused the grid's frame rather than a result, and Shift+Tab from a
result stopped on that frame.

**What changed.**

- Folder search (`SearchBar.tsx`, `ColorPills.tsx`, `grid-keyboard.ts`, `search-store.ts`): Down
  from the words or a pill focuses the first result tile; Tab the result focused there before;
  Up from the first row and Shift+Tab return to the words with the cursor at the end
  (`returnToField`). Both finish a code half typed first, as leaving the field does. This also
  holds over the folder's grid before anything is searched.
- Palette (`navigation.ts`, `PaletteBody.tsx`): the Search tab has a words/results state. In the
  words Left and Right are the text cursor's and Up does nothing; Down enters the results. In the
  results every arrow moves between them (no wrapping), and Up from the first row returns to the
  words. Typing, a click in the field and switching tabs end it. Down on a pill enters the
  results too.

**Decisions made while building** (for the human's check):

- In the palette, Down from the words moves a row down from the highlighted result rather than
  landing on the first one: the first is already highlighted while typing (Enter opens it), so
  landing on it would look like nothing happened. Up then reaches the first row.
- Tab from the folder search's field goes straight to the results, so the buttons beside the
  field (Clear, Refresh results, Set up AI Search when results show) are off that path: Refresh is
  also F5 and Escape closes the search. With no results, Tab moves as it always did.
- The palette's results no longer wrap from the last row to the first or from the first to the
  last; Up from the first row is the way back to the words.

**Tests:** `color-search.test.tsx` (Down from a pill onto the first result, Left and Right staying
in the results, Shift+Tab and Tab, Up from the first row), `palette-color.test.tsx` (the pill case
that went wrong: arrows in the results never reach the pills), and the palette grid test rewritten
for the new rules (`palette.test.tsx`).

## Checks

`cargo fmt --check`, `cargo clippy --all-targets --workspace -D warnings`, `cargo test --workspace`
(new and rewritten tests in `ranking.rs`, `names.rs`, `search_tests.rs`: specks left out, shades
adding up, the hex area's fade, the weakest color counting, neutrals never hued, word order kept),
`bun run typecheck`, `lint`, `test`, `build`. Not checked in the native window; the numbers are
provisional.
