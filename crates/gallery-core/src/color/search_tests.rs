//! Color search over generated photos: what is found, in what order, what scope it covers, how it
//! stays honest about photos it has not read, and how requests supersede each other. All fixtures
//! are generated in temporary folders.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant, SystemTime};

use image::{Rgb, RgbImage};

use super::search::{ColorResults, ColorSearch, MAX_RESULTS};
use super::store::ensure_palette;
use super::{Oklab, hex};
use crate::error::CoreError;
use crate::meta::MetadataCache;
use crate::thumbs::{ThumbnailConfig, ThumbnailService};

const RED: [u8; 3] = [200, 30, 30];
const BLUE: [u8; 3] = [30, 60, 200];
const GREEN: [u8; 3] = [40, 170, 60];

struct Fixture {
    temp: tempfile::TempDir,
    root: PathBuf,
    cache: Arc<MetadataCache>,
    thumbs: Arc<ThumbnailService>,
    search: ColorSearch,
    requests: AtomicU64,
}

impl Fixture {
    fn new() -> Self {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("Pictures");
        fs::create_dir(&root).unwrap();
        let root = root.canonicalize().unwrap();
        let cache = Arc::new(MetadataCache::open(&temp.path().join("metadata.sqlite3")).unwrap());
        let thumbs = Arc::new(ThumbnailService::new(ThumbnailConfig {
            cache_dir: temp.path().join("thumbs"),
            freedesktop_cache_dir: None,
            workers: 2,
            video_workers: 1,
            memory_bytes: 8 * 1024 * 1024,
        }));
        thumbs.store_palettes_in(Arc::clone(&cache));
        let search = ColorSearch::new(Arc::clone(&cache), Arc::clone(&thumbs));
        Self {
            temp,
            root,
            cache,
            thumbs,
            search,
            requests: AtomicU64::new(0),
        }
    }

    /// A solid photo at `relative` under the root, with no palette yet.
    fn solid(&self, relative: &str, rgb: [u8; 3]) -> PathBuf {
        self.write(relative, |_, _| Rgb(rgb))
    }

    /// A photo whose left half is `left` and right half `right`.
    fn halves(&self, relative: &str, left: [u8; 3], right: [u8; 3]) -> PathBuf {
        self.write(relative, |x, _| Rgb(if x < 300 { left } else { right }))
    }

    /// A `background` photo with a `side` px square of `spot` in its corner.
    fn spot(&self, relative: &str, background: [u8; 3], spot: [u8; 3], side: u32) -> PathBuf {
        self.write(relative, |x, y| {
            Rgb(if x < side && y < side {
                spot
            } else {
                background
            })
        })
    }

    fn write(&self, relative: &str, pixel: impl Fn(u32, u32) -> Rgb<u8>) -> PathBuf {
        let path = self.root.join(relative);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        RgbImage::from_fn(600, 400, pixel).save(&path).unwrap();
        path
    }

    /// The same, with its palette computed.
    fn read(&self, path: &Path) {
        assert!(ensure_palette(&self.cache, path).unwrap());
    }

    fn find(&self, colors: &[[u8; 3]]) -> ColorResults {
        self.find_in(&self.root, colors)
    }

    fn find_in(&self, folder: &Path, colors: &[[u8; 3]]) -> ColorResults {
        let request = self.requests.fetch_add(1, Ordering::SeqCst) + 1;
        self.search
            .search(request, folder, colors, MAX_RESULTS)
            .unwrap()
    }

    /// The file names of the hits, best first.
    fn names(results: &ColorResults) -> Vec<String> {
        results
            .hits
            .iter()
            .map(|hit| hit.path.file_name().unwrap().to_string_lossy().into_owned())
            .collect()
    }
}

/// A color `distance` away from `from` in OKLab (within 0.004), found by mixing in white.
fn at_distance(from: [u8; 3], distance: f32) -> [u8; 3] {
    let origin = Oklab::from_srgb(from);
    (0..=1000)
        .map(|step| {
            let mix = step as f32 / 1000.0;
            from.map(|channel| {
                (f32::from(channel) + mix * (255.0 - f32::from(channel))).round() as u8
            })
        })
        .find(|candidate| (Oklab::from_srgb(*candidate).distance(origin) - distance).abs() < 0.004)
        .expect("a color at that distance")
}

#[test]
fn photos_with_the_color_are_found_closest_and_most_prominent_first() {
    let f = Fixture::new();
    // Past the code's core, so it counts for less than the color itself.
    let near = at_distance(RED, 0.06);
    let exact = f.solid("exact.jpg", RED);
    let close = f.solid("close.jpg", near);
    let other = f.solid("green.jpg", GREEN);
    let blue = f.solid("blue.jpg", BLUE);
    for path in [&exact, &close, &other, &blue] {
        f.read(path);
    }
    let found = f.find(&[RED]);
    assert_eq!(Fixture::names(&found), ["exact.jpg", "close.jpg"]);
    assert!(found.hits[0].relevance > found.hits[1].relevance);
    assert!(found.hits.iter().all(|hit| hit.relevance <= 1.0));
    assert_eq!(found.colors, [hex(RED)]);
    assert_eq!(
        (
            found.coverage.photos,
            found.coverage.ready,
            found.coverage.waiting
        ),
        (4, 4, 0)
    );
    // The hit carries what a grid tile needs.
    let hit = &found.hits[0];
    assert_eq!(hit.path, exact);
    assert_eq!(hit.size, fs::metadata(&exact).unwrap().len());
}

#[test]
fn a_photo_needs_every_searched_color_and_each_gets_its_own() {
    let f = Fixture::new();
    let both = f.halves("both.jpg", RED, BLUE);
    let red = f.solid("red.jpg", RED);
    let blue = f.solid("blue.jpg", BLUE);
    for path in [&both, &red, &blue] {
        f.read(path);
    }
    assert_eq!(Fixture::names(&f.find(&[RED, BLUE])), ["both.jpg"]);
    // One color: the photo that is all red beats the one that is half red.
    assert_eq!(Fixture::names(&f.find(&[RED])), ["red.jpg", "both.jpg"]);
    // Two searched colors that are almost the same one are the same search as one.
    let twin = [RED[0] + 1, RED[1], RED[2]];
    let merged = f.find(&[RED, twin]);
    assert_eq!(merged.colors, [hex(RED)]);
    assert_eq!(Fixture::names(&merged), ["red.jpg", "both.jpg"]);
}

#[test]
fn a_shade_past_the_codes_area_is_not_found_and_one_inside_ranks_below_the_color() {
    let f = Fixture::new();
    let exact = f.solid("exact.jpg", RED);
    let inside = f.solid("inside.jpg", at_distance(RED, 0.05));
    let past = f.solid("past.jpg", at_distance(RED, 0.11));
    for path in [&exact, &inside, &past] {
        f.read(path);
    }
    assert_eq!(Fixture::names(&f.find(&[RED])), ["exact.jpg", "inside.jpg"]);
}

#[test]
fn a_photo_with_only_a_spot_of_the_color_is_left_out() {
    let f = Fixture::new();
    // About 1% of the photo red, then about a quarter.
    let spot = f.spot("spot.jpg", GREEN, RED, 50);
    let patch = f.spot("patch.jpg", GREEN, RED, 250);
    f.read(&spot);
    f.read(&patch);
    let found = f.find(&[RED]);
    assert_eq!(Fixture::names(&found), ["patch.jpg"]);
    assert!(found.hits[0].relevance > 0.2, "{}", found.hits[0].relevance);
}

#[test]
fn the_scope_is_the_folder_and_its_subfolders_and_photos_only() {
    let f = Fixture::new();
    let top = f.solid("top.jpg", RED);
    let nested = f.solid("trips/2024/nested.jpg", RED);
    let hidden = f.solid(".private/hidden.jpg", RED);
    let skipped = f.solid("skipme/skipped.jpg", RED);
    fs::write(f.root.join("skipme/.nomedia"), b"").unwrap();
    let outside = f.temp.path().join("Elsewhere");
    fs::create_dir(&outside).unwrap();
    RgbImage::from_pixel(600, 400, Rgb(RED))
        .save(outside.join("out.jpg"))
        .unwrap();
    // A video is in the folder but is never searched, and not counted.
    fs::write(f.root.join("clip.mp4"), b"not really a video").unwrap();
    for path in [&top, &nested, &hidden, &skipped, &outside.join("out.jpg")] {
        f.read(path);
    }

    let all = f.find(&[RED]);
    let mut found: Vec<_> = all.hits.iter().map(|hit| hit.path.clone()).collect();
    found.sort();
    let mut expected = vec![top, nested.clone()];
    expected.sort();
    assert_eq!(
        found, expected,
        "not the hidden, .nomedia or outside photos"
    );
    assert_eq!(all.coverage.photos, 2, "the video is not a searched photo");

    let trips = f.find_in(&f.root.join("trips"), &[RED]);
    assert_eq!(
        trips
            .hits
            .iter()
            .map(|hit| hit.path.clone())
            .collect::<Vec<_>>(),
        [nested]
    );
}

#[test]
fn a_photo_without_a_palette_is_counted_and_read_in_the_background() {
    let f = Fixture::new();
    for n in 0..6 {
        f.solid(&format!("red{n}.jpg"), RED);
    }
    f.solid("blue.jpg", BLUE);

    let first = f.find(&[RED]);
    assert!(first.hits.is_empty());
    assert_eq!(
        (
            first.coverage.photos,
            first.coverage.ready,
            first.coverage.waiting
        ),
        (7, 0, 7)
    );

    // The filler reads them while nothing else waits; asking again finds more.
    let deadline = Instant::now() + Duration::from_secs(30);
    let found = loop {
        let found = f.find(&[RED]);
        if found.coverage.waiting == 0 {
            break found;
        }
        assert!(
            Instant::now() < deadline,
            "palettes were not read: {:?}",
            found.coverage
        );
        std::thread::sleep(Duration::from_millis(50));
    };
    assert_eq!(found.hits.len(), 6);
    assert_eq!(found.coverage.ready, 7);
    assert_eq!(f.search.waiting(), 0);
}

#[test]
fn cancelling_a_search_drops_the_photos_still_waiting_to_be_read() {
    let f = Fixture::new();
    for n in 0..4 {
        f.solid(&format!("p{n}.jpg"), RED);
    }
    let request = f.requests.fetch_add(1, Ordering::SeqCst) + 1;
    let results = f.search.search(request, &f.root, &[RED], 10).unwrap();
    assert_eq!(results.coverage.waiting, 4);
    f.search.cancel(request);
    assert_eq!(f.search.waiting(), 0);
}

#[test]
fn a_changed_photo_is_not_judged_by_its_old_palette() {
    let f = Fixture::new();
    let photo = f.solid("shot.jpg", RED);
    f.read(&photo);
    assert_eq!(f.find(&[RED]).hits.len(), 1);

    // Replaced by a blue photo with a new date.
    RgbImage::from_pixel(600, 400, Rgb(BLUE))
        .save(&photo)
        .unwrap();
    fs::File::options()
        .write(true)
        .open(&photo)
        .unwrap()
        .set_modified(SystemTime::now() + Duration::from_secs(60))
        .unwrap();
    let after = f.find(&[RED]);
    assert!(
        after.hits.is_empty(),
        "the old red palette must not answer for the blue photo"
    );
    assert_eq!((after.coverage.ready, after.coverage.waiting), (0, 1));
}

#[test]
fn a_palette_row_for_a_file_that_is_gone_is_ignored() {
    let f = Fixture::new();
    let gone = f.solid("gone.jpg", RED);
    let kept = f.solid("kept.jpg", RED);
    f.read(&gone);
    f.read(&kept);
    fs::remove_file(&gone).unwrap();
    let found = f.find(&[RED]);
    assert_eq!(found.hits.len(), 1);
    assert!(found.hits[0].path.ends_with("kept.jpg"));
    assert_eq!(found.coverage.photos, 1);
}

#[test]
fn results_are_limited_and_equal_shares_list_newest_first() {
    let f = Fixture::new();
    let start = std::time::SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(1_700_000_000);
    for (n, hours) in [(0, 3), (1, 1), (2, 4), (3, 0), (4, 2)] {
        let path = f.solid(&format!("same{n}.jpg"), RED);
        fs::File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(start + std::time::Duration::from_secs(hours * 3_600))
            .unwrap();
        f.read(&path);
    }
    let request = f.requests.fetch_add(1, Ordering::SeqCst) + 1;
    let found = f.search.search(request, &f.root, &[RED], 3).unwrap();
    assert_eq!(
        Fixture::names(&found),
        ["same2.jpg", "same0.jpg", "same4.jpg"]
    );
}

#[test]
fn an_older_request_never_answers_after_a_newer_one() {
    let f = Fixture::new();
    let photo = f.solid("a.jpg", RED);
    f.read(&photo);
    assert!(f.search.search(5, &f.root, &[RED], 10).is_ok());
    assert!(matches!(
        f.search.search(4, &f.root, &[RED], 10),
        Err(CoreError::Cancelled)
    ));
    // The same request may run again; a cancelled one and everything before it may not.
    assert!(f.search.search(5, &f.root, &[RED], 10).is_ok());
    f.search.cancel(9);
    assert!(matches!(
        f.search.search(9, &f.root, &[RED], 10),
        Err(CoreError::Cancelled)
    ));
    assert!(f.search.search(10, &f.root, &[RED], 10).is_ok());
}

#[test]
fn a_newer_search_cancels_one_that_is_still_listing() {
    let f = Fixture::new();
    let photo = f.solid("a.jpg", RED);
    f.read(&photo);
    let search = Arc::new(f.search);
    let (older, newer) = (Arc::clone(&search), Arc::clone(&search));
    let root = f.root.clone();
    let root2 = root.clone();
    // Started in the other order they would both finish: what is checked is that whichever
    // finishes last never returns an answer to the superseded request.
    let first = std::thread::spawn(move || older.search(1, &root, &[RED], 10));
    let second = std::thread::spawn(move || newer.search(2, &root2, &[RED], 10));
    let (first, second) = (first.join().unwrap(), second.join().unwrap());
    assert!(second.is_ok(), "the newest request is always answered");
    if let Ok(answer) = first {
        assert_eq!(answer.request, 1);
    } else {
        assert!(matches!(first, Err(CoreError::Cancelled)));
    }
}

#[test]
fn bad_searches_are_refused() {
    let f = Fixture::new();
    let search =
        |colors: &[[u8; 3]], folder: &Path, limit: usize| f.search.search(1, folder, colors, limit);
    let many = [
        RED,
        BLUE,
        GREEN,
        [250, 250, 0],
        [0, 250, 250],
        [250, 0, 250],
    ];
    assert!(matches!(
        search(&[], &f.root, 10),
        Err(CoreError::InvalidQuery(_))
    ));
    assert!(matches!(
        search(&many, &f.root, 10),
        Err(CoreError::InvalidQuery(_))
    ));
    assert!(search(&many[..5], &f.root, 10).is_ok());
    assert!(matches!(
        search(&[RED], &f.root, 0),
        Err(CoreError::InvalidQuery(_))
    ));
    assert!(matches!(
        search(&[RED], &f.root, MAX_RESULTS + 1),
        Err(CoreError::InvalidQuery(_))
    ));
    assert!(search(&[RED], Path::new("relative/folder"), 10).is_err());
    assert!(search(&[RED], &f.root.join("missing"), 10).is_err());
    assert!(search(&[RED], &f.root.join("nothing.jpg"), 10).is_err());
}

#[test]
fn the_thumbnail_service_can_shut_down_with_work_waiting() {
    let f = Fixture::new();
    for n in 0..3 {
        f.solid(&format!("p{n}.jpg"), RED);
    }
    f.find(&[RED]);
    // Dropping the service joins the filler threads, however much is queued.
    let Fixture { search, thumbs, .. } = f;
    drop(search);
    drop(thumbs);
}

#[test]
fn colors_filter_word_results_and_keep_the_words_order() {
    let f = Fixture::new();
    let near = at_distance(RED, 0.05);
    let close = f.solid("close.jpg", near);
    let blue = f.solid("blue.jpg", BLUE);
    let exact = f.solid("exact.jpg", RED);
    let both = f.halves("both.jpg", RED, BLUE);
    let spot = f.spot("spot.jpg", BLUE, RED, 50);
    for path in [&close, &blue, &exact, &both, &spot] {
        f.read(path);
    }
    // The words' order stays; the photos without (enough) red drop out.
    let words = [
        close.clone(),
        blue.clone(),
        spot.clone(),
        exact.clone(),
        both.clone(),
    ];
    let ranked = f.search.rank(1, &words, &[RED]).unwrap();
    assert_eq!(
        Fixture::names(&ranked),
        ["close.jpg", "exact.jpg", "both.jpg"]
    );
    assert_eq!(
        (
            ranked.coverage.photos,
            ranked.coverage.ready,
            ranked.coverage.waiting
        ),
        (5, 5, 0)
    );
    // Every color is needed.
    let two = f.search.rank(2, &words, &[RED, BLUE]).unwrap();
    assert_eq!(Fixture::names(&two), ["both.jpg"]);
}

#[test]
fn ranking_keeps_the_words_order_between_equal_matches() {
    let f = Fixture::new();
    let paths: Vec<PathBuf> = ["c.jpg", "a.jpg", "b.jpg"]
        .iter()
        .map(|name| {
            let path = f.solid(name, RED);
            f.read(&path);
            path
        })
        .collect();
    let ranked = f.search.rank(1, &paths, &[RED]).unwrap();
    assert_eq!(Fixture::names(&ranked), ["c.jpg", "a.jpg", "b.jpg"]);
}

#[test]
fn ranking_counts_photos_without_a_palette_and_ignores_what_is_not_a_photo() {
    let f = Fixture::new();
    let read = f.solid("read.jpg", RED);
    f.read(&read);
    let unread = f.solid("unread.jpg", RED);
    let video = f.root.join("clip.mp4");
    fs::write(&video, b"not really a video").unwrap();
    let folder = f.root.join("sub");
    fs::create_dir(&folder).unwrap();
    let paths = [
        read.clone(),
        unread.clone(),
        video,
        folder,
        f.root.join("gone.jpg"),
        PathBuf::from("relative.jpg"),
    ];
    let ranked = f.search.rank(1, &paths, &[RED]).unwrap();
    assert_eq!(Fixture::names(&ranked), ["read.jpg"]);
    assert_eq!(
        (
            ranked.coverage.photos,
            ranked.coverage.ready,
            ranked.coverage.waiting
        ),
        (2, 1, 1)
    );
    // The unread photo is read in the background; ranking again finds it.
    let deadline = Instant::now() + Duration::from_secs(30);
    loop {
        let again = f
            .search
            .rank(
                f.requests.fetch_add(1, Ordering::SeqCst) + 2,
                &paths,
                &[RED],
            )
            .unwrap();
        if again.coverage.waiting == 0 {
            assert_eq!(again.hits.len(), 2);
            break;
        }
        assert!(Instant::now() < deadline, "the palette was not read");
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[test]
fn ranking_refuses_bad_requests_and_superseded_ones() {
    let f = Fixture::new();
    let photo = f.solid("a.jpg", RED);
    f.read(&photo);
    assert!(matches!(
        f.search
            .rank(1, std::slice::from_ref(&photo), &[] as &[[u8; 3]]),
        Err(CoreError::InvalidQuery(_))
    ));
    let many = vec![photo.clone(); super::search::MAX_RANKED + 1];
    assert!(matches!(
        f.search.rank(1, &many, &[RED]),
        Err(CoreError::InvalidQuery(_))
    ));
    assert!(
        f.search
            .rank(5, std::slice::from_ref(&photo), &[RED])
            .is_ok()
    );
    assert!(matches!(
        f.search.rank(4, &[photo], &[RED]),
        Err(CoreError::Cancelled)
    ));
}

#[test]
fn a_color_name_finds_every_shade_of_it_and_nothing_else() {
    let f = Fixture::new();
    for (name, rgb) in [
        ("navy.jpg", [0x1f, 0x2f, 0x5a]),
        ("sky.jpg", [0x87, 0xce, 0xeb]),
        ("gray.jpg", [0x80, 0x80, 0x80]),
        ("red.jpg", RED),
    ] {
        let path = f.solid(name, rgb);
        f.read(&path);
    }
    let blue = super::QueryColor::parse("blue").unwrap();
    let found = f.search.search(1, &f.root, &[blue], 10).unwrap();
    let mut names = Fixture::names(&found);
    names.sort();
    assert_eq!(names, ["navy.jpg", "sky.jpg"]);
    assert_eq!(found.colors, ["blue"]);
}
