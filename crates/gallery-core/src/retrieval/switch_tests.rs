//! Model switching (model-switching-plan.md §2), with the T4 fake model and server. Temporary
//! folders only; photos are only read.

use std::fs;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use super::catalog::Catalog;
use super::choice::ModelChoice;
use super::install::InstallState;
use super::models::ModelSpec;
use super::search::MAX_RESULTS;
use super::service::{SearchService, ServiceConfig, UseOutcome};
use super::t4_tests::{
    FakeLoader, FakeServer, World, files, install_with, spec_with, wait_for, world,
};
use crate::error::CoreError;

/// A second fake model: its own id, folder and profile.
fn model_b() -> &'static ModelSpec {
    let base = spec_with(&files(), "dddddddddddddddddddddddddddddddddddddddd");
    Box::leak(Box::new(ModelSpec {
        id: "fake-model-b",
        profile_key: "fake-b@1/pre1",
        ..*base
    }))
}

struct Switch {
    w: World,
    a: &'static ModelSpec,
    b: &'static ModelSpec,
}

/// `photos` photos, model A installed and in use, model B offered.
fn switch_world(photos: usize) -> Switch {
    let mut w = world(photos, Duration::from_secs(60));
    let a = w.config.model;
    let b = model_b();
    w.config.offered = vec![a, b];
    Switch { w, a, b }
}

impl Switch {
    fn start(&self) -> SearchService {
        self.start_with(self.w.config.clone())
    }

    fn start_with(&self, config: ServiceConfig) -> SearchService {
        SearchService::start(
            config,
            Arc::new(FakeLoader(Arc::clone(&self.w.counters))),
            |_| {},
        )
        .unwrap()
    }

    fn install(&self, spec: &'static ModelSpec) {
        install_with(
            &self.w.config.models,
            spec,
            &FakeServer::new(spec, &files()),
            &mut Vec::new(),
        )
        .unwrap();
    }

    fn installed(&self, spec: &ModelSpec) -> bool {
        matches!(
            super::install::state(&self.w.config.models, spec),
            InstallState::Installed { .. }
        )
    }

    fn vectors(&self, spec: &ModelSpec) -> u64 {
        Catalog::open(&self.w.config.catalog)
            .unwrap()
            .vector_count(spec.profile_key)
            .unwrap()
    }

    fn has_profile(&self, spec: &ModelSpec) -> bool {
        Catalog::open(&self.w.config.catalog)
            .unwrap()
            .find_profile(spec.profile_key)
            .unwrap()
            .is_some()
    }

    fn choice_text(&self) -> String {
        fs::read_to_string(ModelChoice::file_beside(&self.w.config.folders)).unwrap_or_default()
    }

    fn indexed(&self) -> SearchService {
        let service = self.start();
        service.request_pass();
        wait_for(&service, "the first pass", |s| s.last_pass.is_some());
        service
    }
}

fn hits(service: &SearchService, request: u64) -> usize {
    service
        .search(request, "rgb 20 50 90", None, MAX_RESULTS)
        .unwrap()
        .hits
        .len()
}

#[test]
fn the_old_index_answers_until_the_new_one_is_complete_then_it_is_deleted() {
    let s = switch_world(3);
    let service = s.indexed();
    assert_eq!(s.vectors(s.a), 3);

    // B is not downloaded yet: choosing it starts a switch, and A keeps answering.
    assert_eq!(service.use_model(s.b.id).unwrap(), UseOutcome::Switching);
    assert_eq!(service.active_model().unwrap().id, s.a.id);
    assert_eq!(service.status().incoming_model, Some(s.b.id));
    assert!(s.choice_text().contains("incoming fake-model-b"));
    assert_eq!(hits(&service, 1), 3);

    // Download B and slow it down, to search while it is being prepared.
    s.w.counters.delay_ms.store(60, Ordering::Relaxed);
    service
        .install(
            s.b,
            Arc::new(FakeServer::new(s.b, &files())),
            Arc::new(AtomicBool::new(false)),
            |_| {},
        )
        .unwrap()
        .join()
        .unwrap()
        .unwrap();
    wait_for(&service, "B being prepared", |st| {
        st.progress.is_some_and(|p| p.model == s.b.id)
    });
    assert_eq!(hits(&service, 2), 3, "A still answers mid-switch");
    assert_eq!(service.active_model().unwrap().id, s.a.id);

    let status = wait_for(&service, "the switch", |st| st.switches == 1);
    assert_eq!(status.active_model, s.b.id);
    assert_eq!(status.incoming_model, None);
    assert_eq!(s.vectors(s.b), 3);
    // The old model and its vectors are gone; the photos and folders are not.
    wait_for(&service, "A deleted", |_| {
        !s.installed(s.a) && s.choice_text() == "kova-search-model 1\nactive fake-model-b\n"
    });
    assert!(!s.has_profile(s.a));
    assert_eq!(fs::read_dir(&s.w.photos).unwrap().count(), 3);
    assert_eq!(hits(&service, 3), 3, "B answers now");
    service.shutdown();

    // After a restart B is still the model in use.
    let service = s.start();
    assert_eq!(service.active_model().unwrap().id, s.b.id);
    service.shutdown();
}

#[test]
fn new_photos_stay_searchable_with_the_old_model_during_a_switch() {
    let s = switch_world(2);
    let service = s.indexed();
    assert_eq!(service.use_model(s.b.id).unwrap(), UseOutcome::Switching);
    // B is never installed, so the switch cannot finish; A keeps up with new photos meanwhile.
    image::RgbImage::from_pixel(24, 20, image::Rgb([200, 50, 90]))
        .save(s.w.photos.join("new.png"))
        .unwrap();
    service.request_pass();
    wait_for(&service, "A catching up", |_| s.vectors(s.a) == 3);
    assert_eq!(service.status().switches, 0);
    assert_eq!(service.active_model().unwrap().id, s.a.id);
    service.shutdown();
}

#[test]
fn a_model_with_nothing_to_keep_is_replaced_at_once() {
    let s = switch_world(2);
    // A is installed but has prepared nothing yet.
    let service = s.start();
    assert_eq!(service.use_model(s.b.id).unwrap(), UseOutcome::Switched);
    assert_eq!(service.active_model().unwrap().id, s.b.id);
    // A's files go first, then the line recording that they are to be deleted.
    wait_for(&service, "A deleted", |_| {
        !s.installed(s.a) && s.choice_text() == "kova-search-model 1\nactive fake-model-b\n"
    });
    // Choosing the model in use changes nothing.
    assert_eq!(service.use_model(s.b.id).unwrap(), UseOutcome::Unchanged);
    service.shutdown();
}

#[test]
fn cancelling_a_switch_deletes_only_the_incoming_model() {
    let s = switch_world(3);
    let service = s.indexed();
    s.install(s.b);
    s.w.counters.delay_ms.store(80, Ordering::Relaxed);
    assert_eq!(service.use_model(s.b.id).unwrap(), UseOutcome::Switching);
    wait_for(&service, "B started", |_| s.vectors(s.b) >= 1);

    assert!(service.cancel_switch().unwrap());
    wait_for(&service, "B deleted", |_| !s.installed(s.b));
    wait_for(&service, "B's vectors deleted", |_| {
        !s.has_profile(s.b) && s.choice_text() == "kova-search-model 1\nactive fake-model\n"
    });
    assert!(s.installed(s.a));
    assert_eq!(s.vectors(s.a), 3);
    assert_eq!(service.active_model().unwrap().id, s.a.id);
    assert_eq!(service.status().switches, 0);
    assert!(!service.cancel_switch().unwrap(), "nothing left to cancel");
    service.shutdown();
}

#[test]
fn a_cleanup_interrupted_by_a_crash_finishes_at_the_next_start() {
    let s = switch_world(2);
    let service = s.indexed();
    service.shutdown();
    s.install(s.b);
    // The state a crash right after the commit leaves: B in use, A recorded for deletion.
    ModelChoice {
        active: s.b,
        incoming: None,
        remove: vec![s.a],
    }
    .save(&ModelChoice::file_beside(&s.w.config.folders))
    .unwrap();

    let service = s.start();
    assert_eq!(service.active_model().unwrap().id, s.b.id);
    wait_for(&service, "A deleted", |_| {
        !s.installed(s.a) && !s.has_profile(s.a)
    });
    wait_for(&service, "the journal emptied", |_| {
        s.choice_text() == "kova-search-model 1\nactive fake-model-b\n"
    });
    assert!(s.installed(s.b));
    service.shutdown();
}

#[test]
fn a_crash_before_the_commit_leaves_the_switch_pending() {
    let s = switch_world(2);
    let service = s.indexed();
    assert_eq!(service.use_model(s.b.id).unwrap(), UseOutcome::Switching);
    service.shutdown();

    let service = s.start();
    let choice = service.choice().unwrap();
    assert_eq!(choice.active.id, s.a.id);
    assert_eq!(choice.incoming.map(|i| i.id), Some(s.b.id));
    assert!(s.installed(s.a));
    assert_eq!(s.vectors(s.a), 2);
    service.shutdown();
}

#[test]
fn a_damaged_choice_deletes_nothing_until_a_model_is_chosen() {
    let s = switch_world(2);
    let service = s.indexed();
    service.shutdown();
    s.install(s.b);
    let file = ModelChoice::file_beside(&s.w.config.folders);
    fs::write(
        &file,
        "kova-search-model 1\nactive fake-model\nremove fake-model\n",
    )
    .unwrap();

    let service = s.start();
    assert!(service.status().last_error.is_some());
    assert!(matches!(
        service.search(1, "rgb 20 50 90", None, 10),
        Err(CoreError::SearchUnavailable(_))
    ));
    service.request_pass();
    std::thread::sleep(Duration::from_millis(150));
    assert!(s.installed(s.a) && s.installed(s.b));
    assert_eq!(s.vectors(s.a), 2);

    // Choosing a model repairs the setting, still without deleting anything.
    assert_eq!(service.use_model(s.a.id).unwrap(), UseOutcome::Switched);
    assert_eq!(s.choice_text(), "kova-search-model 1\nactive fake-model\n");
    assert_eq!(hits(&service, 2), 2);
    assert!(s.installed(s.b));
    service.shutdown();
}

#[test]
fn an_unavailable_folder_does_not_hold_a_switch_up() {
    let s = switch_world(2);
    let elsewhere = s.w.home.path().join("Drive");
    fs::create_dir(&elsewhere).unwrap();
    image::RgbImage::from_pixel(24, 20, image::Rgb([90, 50, 90]))
        .save(elsewhere.join("far.png"))
        .unwrap();
    let service = s.start();
    service.add_folder(&elsewhere).unwrap();
    wait_for(&service, "both folders", |_| s.vectors(s.a) == 3);
    // The drive goes away.
    fs::rename(&elsewhere, s.w.home.path().join("Unplugged")).unwrap();

    s.install(s.b);
    assert_eq!(service.use_model(s.b.id).unwrap(), UseOutcome::Switching);
    wait_for(&service, "the switch", |st| st.switches == 1);
    assert_eq!(s.vectors(s.b), 2, "the photos that could be read");
    service.shutdown();
}

#[test]
fn a_paused_switch_waits_and_resumes() {
    let s = switch_world(2);
    let service = s.indexed();
    s.install(s.b);
    service.pause();
    assert_eq!(service.use_model(s.b.id).unwrap(), UseOutcome::Switching);
    service.request_pass();
    std::thread::sleep(Duration::from_millis(150));
    assert_eq!(s.vectors(s.b), 0);
    assert_eq!(service.status().switches, 0);

    service.resume();
    wait_for(&service, "the switch", |st| st.switches == 1);
    assert_eq!(service.active_model().unwrap().id, s.b.id);
    service.shutdown();
}

#[test]
fn searches_racing_a_commit_never_fail_or_revive_the_old_profile() {
    let s = switch_world(4);
    let service = Arc::new(s.indexed());
    s.install(s.b);
    s.w.counters.delay_ms.store(15, Ordering::Relaxed);
    let searching = Arc::new(AtomicBool::new(true));
    let searcher = {
        let service = Arc::clone(&service);
        let searching = Arc::clone(&searching);
        std::thread::spawn(move || {
            let mut request = 0;
            while searching.load(Ordering::Relaxed) {
                request += 1;
                let result = service.search(request, "rgb 20 50 90", None, 10);
                assert!(result.is_ok(), "search {request}: {result:?}");
            }
            request
        })
    };
    assert_eq!(service.use_model(s.b.id).unwrap(), UseOutcome::Switching);
    wait_for(&service, "the switch", |st| st.switches == 1);
    wait_for(&service, "A deleted", |_| !s.installed(s.a));
    std::thread::sleep(Duration::from_millis(50));
    searching.store(false, Ordering::Relaxed);
    assert!(searcher.join().unwrap() > 0);
    assert!(!s.has_profile(s.a), "a reader brought the old profile back");
    Arc::try_unwrap(service).ok().unwrap().shutdown();
}

#[test]
fn models_are_downloaded_and_removed_only_when_it_is_safe() {
    let s = switch_world(2);
    let service = s.indexed();
    // B is not chosen: it may not be downloaded.
    assert!(matches!(
        service.install(
            s.b,
            Arc::new(FakeServer::new(s.b, &files())),
            Arc::new(AtomicBool::new(false)),
            |_| {}
        ),
        Err(CoreError::SearchUnavailable(_))
    ));
    assert_eq!(service.use_model(s.b.id).unwrap(), UseOutcome::Switching);
    // Neither model can be removed while switching.
    assert!(service.remove_model(s.b).is_err());
    assert!(service.remove_model(s.a).is_err());
    assert!(s.installed(s.a));
    assert!(matches!(
        service.use_model("no-such-model"),
        Err(CoreError::InvalidQuery(_))
    ));
    service.shutdown();
}
