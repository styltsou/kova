//! Proposed retrieval catalog schema (T2). See t2-results.md §2 for the reasoning.
//!
//! - Paths are the platform's native bytes (Linux: the raw `OsStr` bytes), so names that are not
//!   valid UTF-8 survive. BLOBs compare with memcmp, so "everything under `/a/b/`" is the range
//!   `[ "/a/b/", "/a/b0" )` on the unique path index: no folder table, no string prefix tricks.
//! - Overlapping roots need no membership table: a file belongs to every root whose path range
//!   contains it, and the scanner walks only the outermost roots.
//! - Files with `state != ready` are the work queue (partial index), so there is no job table.
//! - Embeddings belong to content + profile; files point at content.

use rusqlite::Connection;

pub const SCHEMA_VERSION: i64 = 1;

/// `file.state` values.
#[allow(dead_code)]
pub mod state {
    pub const PENDING: i64 = 0;
    pub const FAILED: i64 = 1;
    pub const READY: i64 = 2;
}

pub fn create(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(&format!(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         PRAGMA foreign_keys = OFF;
         PRAGMA user_version = {SCHEMA_VERSION};

         -- One row per model profile (model revision, files, preprocessing version, encoding).
         CREATE TABLE profile (
             id INTEGER PRIMARY KEY,
             key TEXT NOT NULL UNIQUE,
             dims INTEGER NOT NULL,
             encoding TEXT NOT NULL
         );

         -- Mirrors the user's searchable folders (the preference file is authoritative).
         CREATE TABLE root (
             id INTEGER PRIMARY KEY,
             path BLOB NOT NULL UNIQUE,
             scan_generation INTEGER NOT NULL DEFAULT 0,
             last_complete_scan_ms INTEGER
         );

         -- Byte-identical inputs share one content row.
         CREATE TABLE content (
             id INTEGER PRIMARY KEY,
             hash BLOB NOT NULL UNIQUE,      -- BLAKE3, 32 bytes
             size INTEGER NOT NULL
         );

         CREATE TABLE file (
             id INTEGER PRIMARY KEY,
             path BLOB NOT NULL UNIQUE,
             dev INTEGER NOT NULL,
             ino INTEGER NOT NULL,
             size INTEGER NOT NULL,
             mtime_ns INTEGER NOT NULL,
             content_id INTEGER,             -- NULL until hashed
             state INTEGER NOT NULL,         -- 0 pending, 1 failed, 2 ready
             seen_generation INTEGER NOT NULL
         );
         CREATE INDEX file_inode ON file (dev, ino);
         CREATE INDEX file_content ON file (content_id);
         CREATE INDEX file_work ON file (state) WHERE state != 2;

         -- A rowid table on purpose: WITHOUT ROWID rows keep only ~1 KB inline and spill the rest
         -- to a 4 KB overflow page, so a 1.5 KB vector would cost as much disk as a 3 KB one.
         CREATE TABLE embedding (
             content_id INTEGER NOT NULL,
             profile_id INTEGER NOT NULL,
             vector BLOB NOT NULL,
             PRIMARY KEY (content_id, profile_id)
         );

         -- Single-writer lease, so a later headless indexer and the app never write together.
         CREATE TABLE lease (
             name TEXT PRIMARY KEY,
             holder TEXT NOT NULL,
             pid INTEGER NOT NULL,
             expires_ms INTEGER NOT NULL
         );"
    ))
}
