# T3 — Catalog, searchable folders and reconciliation

Status: **complete and approved** (2026-12-07). T4 built on it; T4 added an `embedding_failure`
table (schema version 2) and paging by content for the model queue.

Code: [`crates/gallery-core/src/retrieval/`](../../../crates/gallery-core/src/retrieval/). Nothing
outside `gallery-core` uses it yet. There are no Tauri commands, no UI and no model work.

## 1. What exists

| Module         | Does                                                                                                     |
| -------------- | -------------------------------------------------------------------------------------------------------- |
| `folders.rs`   | The searchable-folder list: consent, kept in `<config>/kova/search-folders`, outside the disposable catalog |
| `catalog.rs`   | The SQLite catalog at `<cache>/kova/search.sqlite3`: profiles, files, content, vectors, writer lease      |
| `walk.rs`      | Lists the photos under one folder with the gallery's skip rules; reports what it could not read          |
| `reconcile.rs` | Brings the catalog in line with the disk: additions, edits, moves, removals                             |
| `identify.rs`  | Hashes pending files (BLAKE3), read-only and safely, and links them to content                          |
| `pathkey.rs`   | Paths as native bytes; a folder is a byte range                                                         |
| `vector.rs`    | 16-bit float encoding (T2 decision)                                                                     |

The flow a later background job runs is `check_folders` → `identify_pending` → `needing_embedding`
→ model → `put_embedding`. Each step only reads the photos; nothing in `retrieval` writes,
renames or deletes a user file.

## 2. Rules the tests hold

Fixture tests are in `retrieval/tests.rs`, with unit tests beside each module: 41 tests, all
temporary folders.

**Searchable folders**

- Folders may nest. Adding a folder inside an enabled one records it and reports “already
  covered by …”. Removing the outer folder keeps the inner one searchable, and its rows and
  vectors stay. Overlapping folders are walked once.
- A paused folder is not walked or hashed, and keeps everything it had.
- The list file is never silently replaced when damaged. Writes are atomic (temp file + rename).
- A catalog row that no listed folder covers is deleted on the next check. A leftover row can never
  keep a removed folder searchable.

**Reconciliation**

- An unchanged recheck writes nothing and hashes nothing.
- Change is detected by size + full-precision mtime + inode. A same-size, same-time replacement is
  still noticed (new inode).
- A rename or move keeps the row, its content and its vector with no rehash. This covers folder
  renames and moves between two searchable folders, whichever folder is checked first:
  removals wait until every folder has been reconciled.
- A hard link is a second file, not a move. It shares the content, so it needs no model work.
- Rows are removed only when the walk proves them gone. Nothing is removed under an unreadable
  folder. A walk stopped by the 200,000-photo or 50,000-folder limit removes nothing. An
  unavailable folder (unplugged or deleted) keeps everything.
- Removed photos take their content and vectors with them, unless another copy still uses them.

**Reading photos safely**

- Before hashing, the file must still be a regular file. It is opened without following a final
  link (Linux) and must have the inode the scan saw. Its real path (`/proc/self/fd`) must be
  exactly the scanned path, so a folder swapped for a link is refused. The path must also lie inside
  its searchable folder.
- If size or time changed while reading, the hash is discarded and the file is requeued.
- Work taken before a newer check is ignored (“superseded”) and writes nothing.
- Content ids are never reused (AUTOINCREMENT). A vector computed for content that has since gone
  is refused, so model work in flight can never land on another photo.
- Vectors with the wrong length, or with values that are not finite or are all zero, are refused.

## 3. Changes from the T2 design

- **No scan generation column.** Reconciliation compares the walk with the folder's rows in memory,
  so an unchanged recheck writes nothing (T2 would have updated every row). `root` keeps only
  the last check times.
- **`content.id` is AUTOINCREMENT**, for the reuse hazard in §2. The cost is one small
  `sqlite_sequence` row.
- **File states** are pending, failed and identified. Whether identified content still needs a
  vector depends on the model, so it is a query (`needing_embedding`), not a state.

## 4. Cost

Measured with the ignored `retrieval::tests::scale` test (release build, same laptop as T1/T2,
small files on NVMe):

| Photos  | First check | Hash + link | Unchanged recheck | Recheck, half the folders renamed | Catalog file |
| ------- | ----------- | ----------- | ----------------- | --------------------------------- | ------------ |
| 20,000  | 0.16 s      | 0.97 s      | 0.06 s            | 0.10 s                            | 5 MB         |
| 100,000 | 0.86 s      | 5.3 s       | 0.28 s            | 0.41 s                            | 28 MB        |

Hash + link is about 50 µs per file plus read time (real photos: ~1 ms per 3 MB at T2's
3.1 GB/s). Most of that 50 µs is one transaction per file. Batching commits is an easy later
gain if T4 shows it matters. Vectors add T2's ~1.5 KB per photo.

## 5. Not done here (later tasks)

- Scheduling, the writer lease in use, cancellation from the UI, and pausing during foreground
  work: T4. The lease and cancel flags exist and are tested.
- Watcher hints between checks, and rewriting a renamed folder's rows in one step: later. Today a
  folder rename is caught by the next check, as per-file moves.
- Model inference and the search query itself: T5 onwards.
- **Porting gaps** (also listed in `docs/progress.md`):
  - Windows has no inode-based move detection yet (file IDs needed).
  - Path keys accept only UTF-8 outside Unix (WTF-8 needed).
  - The real-path check falls back to `canonicalize` without `/proc`.
  - `O_NOFOLLOW`/`O_NONBLOCK` are set on Linux glibc only.

  The inode comparison after opening protects every platform.
