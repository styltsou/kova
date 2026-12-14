use super::*;

use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;

use gallery_core::meta::{MetadataCache, load_metadata_parallel};
use gallery_core::{SortDirection, SortKey, SortOptions, TreeSort};
use serde_json::Value;
use tauri::ipc::{Channel, InvokeResponseBody};

use crate::dto::TreeMessageDto;
use crate::tree_session::live::MAX_DELTA_ROWS;

fn by_name(direction: SortDirection) -> TreeSort {
    TreeSort {
        sort: SortOptions {
            key: SortKey::Name,
            direction,
        },
        group_by_folder: false,
    }
}

fn recording_channel() -> (Channel<TreeMessageDto>, Arc<Mutex<Vec<Value>>>) {
    let messages = Arc::new(Mutex::new(Vec::new()));
    let sink = Arc::clone(&messages);
    let channel = Channel::new(move |body| {
        if let InvokeResponseBody::Json(json) = body {
            let value = serde_json::from_str(&json).expect("json");
            sink.lock().expect("sink").push(value);
        }
        Ok(())
    });
    (channel, messages)
}

struct TempTree(PathBuf);

impl TempTree {
    fn new(label: &str) -> Self {
        let path = std::env::temp_dir().join(format!("kova-tree-{label}-{}", std::process::id()));
        fs::create_dir_all(path.join("sub")).expect("dirs");
        Self(path.canonicalize().expect("canonical"))
    }
}

impl Drop for TempTree {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn session(sessions: &TreeSessions) -> TreeSession {
    let (channel, _) = recording_channel();
    TreeSession::new(
        sessions.reserve(),
        PathBuf::from("/unused"),
        by_name(SortDirection::Ascending),
        channel,
    )
}

#[test]
fn installing_a_session_cancels_the_old_one() {
    let sessions = TreeSessions::default();
    let first = session(&sessions);
    let second = session(&sessions);
    assert!(sessions.install(first.clone()));
    assert!(sessions.install(second.clone()));
    assert!(first.cancelled());
    assert!(!second.cancelled());
    assert!(sessions.get(first.id).is_none());

    sessions.close(first.id);
    assert!(!second.cancelled());
    sessions.close(second.id);
    assert!(second.cancelled());
    assert!(sessions.get(second.id).is_none());
}

#[test]
fn a_superseded_open_is_discarded() {
    let sessions = TreeSessions::default();
    let slow = session(&sessions);
    let fast = session(&sessions);
    assert!(sessions.install(fast.clone()));
    assert!(!sessions.install(slow.clone()));
    assert!(slow.cancelled());
    assert!(!fast.cancelled());

    let pending = session(&sessions);
    sessions.close_all();
    assert!(fast.cancelled());
    assert!(!sessions.install(pending.clone()));
    assert!(pending.cancelled());
    assert!(sessions.install(session(&sessions)));
}

#[test]
fn streams_a_listing_then_reorders_it() {
    let tree = TempTree::new("stream");
    fs::write(tree.0.join("a.jpg"), b"x").expect("file");
    fs::write(tree.0.join("sub/b.png"), b"xy").expect("file");
    let (channel, messages) = recording_channel();
    let session = TreeSession::new(
        7,
        tree.0.clone(),
        by_name(SortDirection::Ascending),
        channel,
    );

    session.run();
    session.set_sort(by_name(SortDirection::Descending));

    let messages = messages.lock().expect("messages");
    let types: Vec<&str> = messages
        .iter()
        .filter_map(|message| message["type"].as_str())
        .filter(|kind| *kind != "progress")
        .collect();
    assert_eq!(types, ["begin", "chunk", "done", "reorder"]);
    let chunk = messages
        .iter()
        .find(|m| m["type"] == "chunk")
        .expect("chunk");
    assert_eq!(chunk["dirs"], serde_json::json!(["", "sub"]));
    assert_eq!(chunk["rows"][0][1], "a.jpg");
    assert_eq!(chunk["rows"][1][0], 1);
    assert_eq!(
        messages.last().expect("last")["order"],
        serde_json::json!([1, 0])
    );
}

/// A JPEG header with just enough for its size and EXIF `DateTimeOriginal`.
fn dated_jpeg(date: &str) -> Vec<u8> {
    let mut tiff = b"II*\0\x08\0\0\0".to_vec();
    // IFD0 holds the EXIF IFD pointer; that IFD holds the date.
    for (tag, kind, count, value) in [(0x8769u16, 4u16, 1u32, 26u32), (0x9003, 2, 20, 44)] {
        tiff.extend(1u16.to_le_bytes());
        tiff.extend(tag.to_le_bytes());
        tiff.extend(kind.to_le_bytes());
        tiff.extend(count.to_le_bytes());
        tiff.extend(value.to_le_bytes());
        tiff.extend(0u32.to_le_bytes());
    }
    tiff.extend(date.as_bytes());
    tiff.push(0);
    let mut jpeg = vec![0xff, 0xd8, 0xff, 0xe1];
    jpeg.extend((tiff.len() as u16 + 8).to_be_bytes());
    jpeg.extend(b"Exif\0\0");
    jpeg.extend(tiff);
    jpeg.extend([0xff, 0xc0, 0, 11, 8, 0, 1, 0, 1, 1, 1, 0x11, 0, 0xff, 0xd9]);
    jpeg
}

#[test]
fn date_taken_order_is_exact_after_reading_uncached_dates() {
    let tree = TempTree::new("dates");
    let cache_dir = TempTree::new("dates-cache");
    let cache = Arc::new(MetadataCache::open(&cache_dir.0.join("meta.db")).expect("cache"));
    // Provisionally c (cached), then a and b by modification time; exactly: c, b, a.
    for (name, year) in [("a.jpg", 2003), ("b.jpg", 2002), ("c.jpg", 2001)] {
        fs::write(
            tree.0.join(name),
            dated_jpeg(&format!("{year}:01:01 00:00:00")),
        )
        .expect("file");
    }
    load_metadata_parallel(
        &[tree.0.join("c.jpg")],
        Some(&cache),
        1,
        &AtomicBool::new(false),
        |_, _| {},
    );

    let progress = Arc::new(Mutex::new(Vec::new()));
    let sink = Arc::clone(&progress);
    let (channel, messages) = recording_channel();
    let mut by_taken = by_name(SortDirection::Ascending);
    by_taken.sort.key = SortKey::DateTaken;
    let session = TreeSession::new(4, tree.0.clone(), by_taken, channel).with_details(
        Some(cache),
        Arc::new(move |done, total| sink.lock().expect("progress").push((done, total))),
    );
    session.run();
    for _ in 0..500 {
        if !session.reading_dates.load(Ordering::SeqCst) {
            break;
        }
        thread::sleep(std::time::Duration::from_millis(10));
    }
    session.cancel();

    let messages = messages.lock().expect("messages");
    let chunk = messages
        .iter()
        .find(|m| m["type"] == "chunk")
        .expect("chunk");
    // The cached date is used at once.
    assert_eq!(chunk["rows"][0][1], "c.jpg");
    assert_eq!(chunk["rows"][1][1], "a.jpg");
    let reorders: Vec<&Value> = messages.iter().filter(|m| m["type"] == "reorder").collect();
    assert_eq!(reorders.len(), 1);
    assert_eq!(reorders[0]["order"], serde_json::json!([0, 2, 1]));
    let listing = session.listing.lock().expect("listing");
    let names: Vec<&str> = listing.images.iter().map(|i| i.name.as_str()).collect();
    assert_eq!(names, ["c.jpg", "b.jpg", "a.jpg"]);
    assert!(listing.images.iter().all(|i| i.date_taken_ms.is_some()));
    // Only the two uncached photos were read.
    assert_eq!(progress.lock().expect("progress").last(), Some(&(2, 2)));
}

#[test]
fn a_cancelled_session_sends_nothing() {
    let tree = TempTree::new("cancel");
    let (channel, messages) = recording_channel();
    let session = TreeSession::new(
        1,
        tree.0.clone(),
        by_name(SortDirection::Ascending),
        channel,
    );
    session.cancel();
    session.run();
    assert!(messages.lock().expect("messages").is_empty());
}

#[test]
fn changes_made_before_watching_starts_are_not_missed() {
    let tree = TempTree::new("gap");
    fs::write(tree.0.join("sub/a.jpg"), b"x").expect("file");
    let messages = Arc::new(Mutex::new(Vec::<Value>::new()));
    let sink = Arc::clone(&messages);
    let root = tree.0.clone();
    // "done" is sent after the search and before the watch: change the tree right then.
    let channel = Channel::new(move |body| {
        if let InvokeResponseBody::Json(json) = body {
            let value: Value = serde_json::from_str(&json).expect("json");
            if value["type"] == "done" {
                fs::write(root.join("sub/b.jpg"), b"x").expect("file");
                fs::remove_file(root.join("sub/a.jpg")).expect("remove");
            }
            sink.lock().expect("sink").push(value);
        }
        Ok(())
    });
    let session = TreeSession::new(
        5,
        tree.0.clone(),
        by_name(SortDirection::Ascending),
        channel,
    );

    session.run();
    session.cancel();

    let messages = messages.lock().expect("messages");
    let changed = messages
        .iter()
        .find(|message| message["type"] == "changed")
        .expect("changed");
    let gone = tree.0.join("sub/a.jpg");
    assert_eq!(changed["removed"][0], gone.to_str().expect("utf-8"));
    assert_eq!(changed["inserted"][0]["rows"][0][1], "b.jpg");
}

#[test]
fn live_changes_are_sent_as_a_delta_or_a_new_listing() {
    let tree = TempTree::new("live");
    fs::write(tree.0.join("sub/a.jpg"), b"x").expect("file");
    let (channel, messages) = recording_channel();
    let session = TreeSession::new(
        3,
        tree.0.clone(),
        by_name(SortDirection::Ascending),
        channel,
    );
    session.run();
    // Drive updates by hand.
    session.stop_watching();
    let last = || {
        messages
            .lock()
            .expect("messages")
            .last()
            .cloned()
            .expect("message")
    };

    fs::write(tree.0.join("sub/b.jpg"), b"x").expect("file");
    session.apply_live(&[tree.0.join("sub/b.jpg")]);
    let changed = last();
    assert_eq!(changed["type"], "changed");
    assert_eq!(changed["generation"], 1);
    let anchor = tree.0.join("sub/a.jpg");
    assert_eq!(
        changed["inserted"][0]["after"],
        anchor.to_str().expect("utf-8")
    );
    assert_eq!(changed["inserted"][0]["rows"][0][1], "b.jpg");

    fs::create_dir(tree.0.join("many")).expect("dir");
    for index in 0..=MAX_DELTA_ROWS {
        fs::write(tree.0.join(format!("many/{index}.jpg")), b"x").expect("file");
    }
    session.apply_live(&[tree.0.join("many")]);
    let messages = messages.lock().expect("messages");
    let begin = messages
        .iter()
        .rfind(|message| message["type"] == "begin")
        .expect("begin");
    assert_eq!(begin["generation"], 2);
    assert_eq!(begin["total"], MAX_DELTA_ROWS + 3);
}
