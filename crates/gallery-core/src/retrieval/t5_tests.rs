//! T5 tests: the search contract (ranking, scope, coverage, latest-request handling) and Kova's
//! own file actions taking effect, with the T4 fake model. Temporary folders only.

use std::fs;
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use image::{Rgb, RgbImage};

use super::search::{CoverageKind, FolderState, MAX_QUERY_CHARS, MAX_RESULTS, Snapshot};
use super::service::SearchService;
use super::t4_tests::{World, wait_for, world};
use crate::error::{CoreError, CoreResult};

/// Photos `p{i}.png` have the colour (i*10, 50, 90); "rgb 30 50 90" finds p3 exactly.
fn indexed(photos: usize) -> (World, SearchService) {
    let w = world(photos, Duration::from_secs(60));
    let service = w.start();
    service.request_pass();
    wait_for(&service, "the first pass", |s| s.last_pass.is_some());
    (w, service)
}

fn names(snapshot: &Snapshot) -> Vec<String> {
    snapshot
        .hits
        .iter()
        .map(|h| h.path.file_name().unwrap().to_string_lossy().into_owned())
        .collect()
}

fn search(service: &SearchService, request: u64, text: &str) -> CoreResult<Snapshot> {
    service.search(request, text, None, MAX_RESULTS)
}

fn photo(dir: &Path, name: &str, colour: [u8; 3], side: u32) {
    RgbImage::from_pixel(side, side, Rgb(colour))
        .save(dir.join(name))
        .unwrap();
}

#[test]
fn the_closest_photo_comes_first_and_coverage_is_full() {
    let (_w, service) = indexed(5);
    let result = service.search(1, "  rgb 30 50 90 ", None, 3).unwrap();
    assert_eq!(result.request, 1);
    assert_eq!(result.query, "rgb 30 50 90", "the query is trimmed");
    assert_eq!(names(&result)[0], "p3.png");
    assert_eq!(result.hits.len(), 3);
    assert!(
        (result.hits[0].score - 1.0).abs() < 1e-3,
        "{:?}",
        result.hits
    );
    assert!(result.hits.windows(2).all(|p| p[0].score >= p[1].score));
    assert_eq!(result.coverage.kind, CoverageKind::Full);
    assert_eq!(
        (
            result.coverage.searched,
            result.coverage.waiting,
            result.coverage.unusable
        ),
        (5, 0, 0)
    );
    assert_eq!(result.coverage.folders.len(), 1);
    assert_eq!(result.coverage.folders[0].state, FolderState::Ready);
    assert!(result.coverage.folders[0].last_complete_check_ms.is_some());
    assert_eq!(
        (result.stale_skipped, result.validation_exhausted),
        (0, false)
    );

    // Nothing changed: the same index answers again, in the same order.
    let again = service.search(2, "rgb 30 50 90", None, 3).unwrap();
    assert_eq!(again.generation, result.generation);
    assert_eq!(names(&again), names(&result));
    service.shutdown();
}

#[test]
fn a_scope_limits_results_to_its_subtree_and_reports_partial_coverage() {
    let w = world(3, Duration::from_secs(60));
    let trips = w.photos.join("Trips");
    fs::create_dir(&trips).unwrap();
    photo(&trips, "t0.png", [200, 10, 10], 20);
    photo(&trips, "t1.png", [210, 10, 10], 20);
    let elsewhere = w.home.path().join("Elsewhere");
    fs::create_dir(&elsewhere).unwrap();
    photo(&elsewhere, "x.png", [200, 10, 10], 20);
    let service = w.start();
    service.request_pass();
    wait_for(&service, "the pass", |s| s.last_pass.is_some());

    let all = search(&service, 1, "rgb 200 10 10").unwrap();
    assert_eq!(all.hits.len(), 5, "the unlisted folder is never read");
    assert_eq!(names(&all)[0], "t0.png");

    let inside = service
        .search(2, "rgb 0 50 90", Some(&trips), MAX_RESULTS)
        .unwrap();
    assert_eq!(names(&inside).len(), 2);
    assert!(names(&inside).iter().all(|n| n.starts_with('t')));
    assert_eq!(inside.coverage.kind, CoverageKind::Full);
    assert_eq!(inside.coverage.searched, 2);

    // Searching a parent of the listed folder covers only the listed part of it.
    let parent = service
        .search(3, "rgb 0 50 90", Some(w.home.path()), MAX_RESULTS)
        .unwrap();
    assert_eq!(parent.hits.len(), 5);
    assert_eq!(parent.coverage.kind, CoverageKind::Partial);

    let outside = service
        .search(4, "rgb 200 10 10", Some(&elsewhere), MAX_RESULTS)
        .unwrap();
    assert!(outside.hits.is_empty());
    assert_eq!(outside.coverage.kind, CoverageKind::None);
    service.shutdown();
}

#[test]
fn bad_requests_are_refused_before_any_work() {
    let (w, service) = indexed(1);
    let invalid = |r: CoreResult<Snapshot>| matches!(r, Err(CoreError::InvalidQuery(_)));
    assert!(invalid(search(&service, 1, "   ")));
    let long = "a".repeat(MAX_QUERY_CHARS + 1);
    assert!(invalid(search(&service, 2, &long)));
    assert!(search(&service, 3, &"é".repeat(MAX_QUERY_CHARS)).is_ok());
    assert!(invalid(service.search(4, "cat", None, 0)));
    assert!(invalid(service.search(5, "cat", None, MAX_RESULTS + 1)));
    let missing = w.home.path().join("gone");
    assert!(matches!(
        service.search(6, "cat", Some(&missing), 10),
        Err(CoreError::NotFound(_))
    ));
    assert_eq!(
        w.counters.queries.load(Ordering::SeqCst),
        1,
        "only the valid one reached the model"
    );
    service.shutdown();
}

#[test]
fn search_needs_a_folder_and_a_model() {
    let (w, service) = indexed(2);
    assert!(service.remove_folder(&w.photos).unwrap());
    assert!(matches!(
        search(&service, 1, "cat"),
        Err(CoreError::SearchUnavailable(_))
    ));
    service.add_folder(&w.photos).unwrap();
    service.remove_model().unwrap();
    assert!(matches!(
        search(&service, 2, "cat"),
        Err(CoreError::SearchUnavailable(_))
    ));
    service.shutdown();
}

#[test]
fn a_newer_search_wins_and_an_older_one_is_cancelled() {
    let (w, service) = indexed(3);
    let service = Arc::new(service);
    w.counters.query_delay_ms.store(300, Ordering::Relaxed);
    let older = {
        let service = Arc::clone(&service);
        std::thread::spawn(move || search(&service, 10, "rgb 0 50 90"))
    };
    std::thread::sleep(Duration::from_millis(80));
    let newer = search(&service, 11, "rgb 20 50 90").unwrap();
    assert_eq!(names(&newer)[0], "p2.png");
    assert!(matches!(older.join().unwrap(), Err(CoreError::Cancelled)));

    // A request older than one already answered is refused at once.
    assert!(matches!(
        search(&service, 9, "rgb 0 50 90"),
        Err(CoreError::Cancelled)
    ));

    // Cancelling a request that is being embedded ends it without results.
    let cancelled = {
        let service = Arc::clone(&service);
        std::thread::spawn(move || search(&service, 12, "rgb 0 50 90"))
    };
    std::thread::sleep(Duration::from_millis(80));
    service.cancel_search(12);
    assert!(matches!(
        cancelled.join().unwrap(),
        Err(CoreError::Cancelled)
    ));
    // The next request goes through.
    w.counters.query_delay_ms.store(0, Ordering::Relaxed);
    assert!(search(&service, 13, "rgb 0 50 90").is_ok());
    Arc::try_unwrap(service).ok().unwrap().shutdown();
}

#[test]
fn queries_are_answered_while_paused_or_while_a_pass_runs() {
    let w = world(30, Duration::from_secs(60));
    w.counters.delay_ms.store(40, Ordering::Relaxed);
    let service = w.start();
    service.pause();
    service.request_pass();

    let started = Instant::now();
    let early = search(&service, 1, "rgb 0 50 90").unwrap();
    assert!(
        started.elapsed() < Duration::from_secs(2),
        "pausing does not hold the query"
    );
    assert!(early.hits.is_empty());
    assert_eq!(w.counters.images.load(Ordering::SeqCst), 0);

    service.resume();
    wait_for(&service, "some photos", |_| {
        w.counters.images.load(Ordering::SeqCst) >= 5
    });
    let started = Instant::now();
    let midway = search(&service, 2, "rgb 0 50 90").unwrap();
    assert!(started.elapsed() < Duration::from_secs(2));
    assert!(!midway.hits.is_empty());
    assert!(midway.coverage.searched < 30, "{:?}", midway.coverage);
    assert!(midway.coverage.waiting > 0);
    assert!(midway.generation > early.generation);

    wait_for(&service, "the pass", |s| s.last_pass.is_some());
    let done = search(&service, 3, "rgb 0 50 90").unwrap();
    assert_eq!(done.hits.len(), 30);
    assert_eq!((done.coverage.searched, done.coverage.waiting), (30, 0));
    service.shutdown();
}

#[test]
fn kovas_own_trash_and_replace_take_effect_before_the_next_pass() {
    let (w, service) = indexed(4);
    let before = search(&service, 1, "rgb 10 50 90").unwrap();
    assert_eq!(before.hits.len(), 4);

    // Held: the pass these changes ask for cannot run until resumed.
    service.pause();
    fs::remove_file(w.photos.join("p3.png")).unwrap();
    photo(&w.photos, "p1.png", [250, 0, 0], 33);
    service.files_changed(vec![w.photos.join("p3.png"), w.photos.join("p1.png")]);

    let after = search(&service, 2, "rgb 10 50 90").unwrap();
    assert_eq!(names(&after), ["p2.png", "p0.png"]);
    assert_eq!(
        after.stale_skipped, 0,
        "the rows were updated, not caught by the disk check"
    );
    assert_eq!(
        (after.coverage.searched, after.coverage.waiting),
        (2, 1),
        "the replaced photo waits; the trashed one is gone"
    );
    assert!(after.generation > before.generation);

    service.resume();
    wait_for(&service, "the follow-up pass", |s| {
        s.progress.is_none() && w.counters.images.load(Ordering::SeqCst) == 5
    });
    let found = search(&service, 3, "rgb 250 0 0").unwrap();
    assert_eq!(names(&found)[0], "p1.png");
    assert_eq!(found.coverage.searched, 3);
    service.shutdown();
}

#[test]
fn a_change_kova_did_not_report_is_caught_by_the_disk_check() {
    let (w, service) = indexed(3);
    fs::remove_file(w.photos.join("p2.png")).unwrap();
    let result = search(&service, 1, "rgb 20 50 90").unwrap();
    assert_eq!(names(&result), ["p1.png", "p0.png"]);
    assert_eq!(result.stale_skipped, 1);
    service.shutdown();
}

#[test]
fn removing_a_folder_hides_its_photos_at_once() {
    let w = world(2, Duration::from_secs(60));
    let more = w.home.path().join("More");
    fs::create_dir(&more).unwrap();
    photo(&more, "m0.png", [100, 100, 100], 20);
    let service = w.start();
    service.add_folder(&more).unwrap();
    wait_for(&service, "both folders", |s| {
        s.last_pass.as_ref().is_some_and(|r| r.embedded == 3)
    });
    assert_eq!(search(&service, 1, "rgb 0 0 0").unwrap().hits.len(), 3);

    service.pause();
    assert!(
        service
            .remove_folder(&more.canonicalize().unwrap())
            .unwrap()
    );
    let result = search(&service, 2, "rgb 100 100 100").unwrap();
    assert_eq!(names(&result).len(), 2);
    assert!(names(&result).iter().all(|n| n.starts_with('p')));
    assert_eq!(service.coverage().unwrap().searched, 2);
    assert_eq!(service.folders().unwrap().len(), 1);
    service.shutdown();
}

#[test]
fn a_paused_folder_stays_searchable() {
    let (w, service) = indexed(2);
    assert!(service.set_folder_paused(&w.photos, true).unwrap());
    let result = search(&service, 1, "rgb 0 50 90").unwrap();
    assert_eq!(result.hits.len(), 2);
    assert_eq!(result.coverage.folders[0].state, FolderState::Paused);
    assert!(service.folders().unwrap()[0].paused);
    service.shutdown();
}

#[test]
fn names_are_found_across_searchable_folders_best_match_first() {
    let w = super::t4_tests::world(2, Duration::from_secs(60));
    let trips = w.photos.join("Beach trips");
    fs::create_dir(&trips).unwrap();
    for name in [
        "beach.png",
        "2019-beach.png",
        "beachball.png",
        "seabeach.png",
    ] {
        photo(&trips, name, [10, 20, 30], 8);
    }
    let service = w.start();
    service.request_pass();
    wait_for(&service, "the first pass", |s| s.last_pass.is_some());

    let found = service.find_names("Beach", None, 10).unwrap();
    let files: Vec<(String, super::NameMatch)> = found
        .files
        .iter()
        .map(|h| {
            (
                h.path.file_name().unwrap().to_string_lossy().into_owned(),
                h.grade,
            )
        })
        .collect();
    use super::NameMatch::*;
    assert_eq!(
        files,
        vec![
            ("beach.png".into(), Exact),
            ("beachball.png".into(), Prefix),
            ("2019-beach.png".into(), WordStart),
            ("seabeach.png".into(), Contains),
        ]
    );
    assert_eq!(found.folders.len(), 1);
    assert_eq!(found.folders[0].path, trips.canonicalize().unwrap());
    assert_eq!(found.folders[0].grade, Prefix);

    // Scoped to a folder: only what is inside it, and never the folder itself.
    let inside = service.find_names("beach", Some(&trips), 10).unwrap();
    assert_eq!(inside.files.len(), 4);
    assert!(inside.folders.is_empty());
    let elsewhere = w.photos.join("Elsewhere");
    fs::create_dir(&elsewhere).unwrap();
    assert!(
        service
            .find_names("beach", Some(&elsewhere), 10)
            .unwrap()
            .files
            .is_empty()
    );

    // A file that went away is not offered.
    fs::remove_file(trips.join("beach.png")).unwrap();
    let again = service.find_names("beach", None, 10).unwrap();
    assert_eq!(again.files.len(), 3);

    // No match, and an empty query, find nothing.
    assert!(
        service
            .find_names("zebra", None, 10)
            .unwrap()
            .files
            .is_empty()
    );
    assert_eq!(
        service.find_names("  ", None, 10).unwrap(),
        super::NameResults::default()
    );
    service.shutdown();
}

#[test]
fn only_scores_that_reach_the_model_floor_are_close() {
    let (_w, service) = indexed(5);
    let result = service.search(1, "rgb 30 50 90", None, 5).unwrap();
    assert!(result.hits[0].close, "the exact colour is a close match");
    assert!(result.hits.iter().all(|h| h.close == (h.score >= 0.99)));
    assert!(result.hits.iter().any(|h| !h.close), "{:?}", result.hits);
    service.shutdown();
}
