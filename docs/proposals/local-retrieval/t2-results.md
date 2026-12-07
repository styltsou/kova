# T2 — Index feasibility results

Status: **complete and approved** (2026-12-07). T3 built on it; see `t3-results.md` §3 for what
changed in the catalog.

Spike code: [`spikes/index-t2/`](../../../spikes/index-t2/), outside the Cargo workspace, not
shipped. Same machine as T1 (i7-1260P, 14 GB RAM, NVMe SSD, busy desktop session).

## 1. Questions T2 answers

1. Can one SQLite database hold the catalog (files, content, vectors) for 10k–200k photos?
2. Is exact search fast enough, including “this folder and subfolders”, or does Kova need a
   vector-index library such as `sqlite-vec`?
3. How should vectors be stored: 32-bit floats, 16-bit floats or 8-bit integers?
4. What do launch catch-up, move detection, folder renames and cleanup cost?
5. Which content hash?

## 2. Proposed design

The schema is in [`spikes/index-t2/src/schema.rs`](../../../spikes/index-t2/src/schema.rs). In short:

| Table       | Holds                                                                                 |
| ----------- | ------------------------------------------------------------------------------------- |
| `profile`   | One row per model profile (model, revision, preprocessing version, dims, encoding)    |
| `root`      | Mirror of the user's searchable folders (the preference file stays authoritative)     |
| `content`   | One row per distinct file content: BLAKE3 hash and size                               |
| `file`      | Path, device, inode, size, mtime (ns), content, state (pending/failed/ready), scan generation |
| `embedding` | One vector per (content, profile)                                                     |
| `lease`     | Single-writer lease, so a later headless indexer and the app never write together     |

Design choices that simplify the draft technical plan:

- **Paths are stored as the platform's native bytes** (Linux: the raw `OsStr` bytes), so file names
  that are not valid UTF-8 are kept exactly. BLOBs compare byte by byte, so “everything under
  `/a/b/`” is the range `["/a/b/", "/a/b0")` on the unique path index (`0` is the byte after `/`).
  This handles `/a/b-old` correctly (tested) and needs no folder table.
- **No root-membership table.** A file belongs to every searchable folder whose path range contains
  it. Overlapping roots are handled by scanning only the outermost ones.
- **No job table.** Files whose state is not `ready` are the work queue, through a partial index.
- **Freshness** compares size and nanosecond mtime. Not ctime: a rename changes ctime on Linux,
  which would make every moved photo look edited.
- **Move detection** matches device + inode + size + mtime, through an index.
- **Folder renames** are rewritten in Rust (read the rows in the range, write new paths), because
  SQLite's `||` turns BLOBs into text and would break non-UTF-8 paths.
- **Search is exact, in memory.** On first search, Kova loads the active profile's vectors ordered
  by path. A folder scope is then one contiguous slice found by binary search, so scoped search
  only reads the photos in scope and never filters a global top-k (the draft's top-k pitfall).

## 3. Results

Synthetic catalogs: realistic paths (15 years, events of 40 photos), 768-dimension vectors
clustered around shared directions like real photo embeddings, generated from a seed so the f32
answer can be recomputed exactly. Warm page cache. Search is single-threaded, top 100.

### 3.1 Storage format on real vectors (deciding)

The 69 real SigLIP 2 image vectors and 30 real query vectors from T1, ranked with each format:

| Format          | Bytes/vector | Same top result | Top-5 overlap | Largest score change |
| --------------- | ------------ | --------------- | ------------- | -------------------- |
| 32-bit float    | 3,072        | (reference)     | (reference)   | 0                    |
| **16-bit float** | **1,536**   | **30/30**       | **1.000**     | **0.00003**          |
| 8-bit integer   | 772          | 28/30           | 0.947         | 0.0044               |

SigLIP 2's scores for one query sit close together, so 8-bit rounding reorders real results; on
the synthetic data it looked harmless (top-100 recall 0.986–0.995), which is why the real check
matters. 16-bit floats only reorder near-ties far down the list.

### 3.2 Scale (16-bit storage, the recommended format)

| Measure                                  | 10k             | 50k              | 200k               |
| ---------------------------------------- | --------------- | ---------------- | ------------------ |
| Database size                            | 23 MB           | 117 MB           | 470 MB             |
| Bytes per photo (vector 1,536 + rest)    | 2,345           | 2,345            | 2,348              |
| First-index writes (500 per transaction) | 40k photos/s    | 41k photos/s     | 29k photos/s       |
| One photo per transaction                | 0.03 ms         | 0.03 ms          | 0.04 ms            |
| Load all vectors into memory             | 15 ms, +16 MB   | 70 ms, +78 MB    | 421 ms, +311 MB    |
| Search whole library (p50 / p95)         | 1.3 / 5.6 ms    | 6.1 / 12.6 ms    | 27 / 45 ms         |
| Search one year (p50)                    | 0.09 ms (667)   | 0.49 ms (3,333)  | 1.9 ms (13,333)    |
| Search one event of 40 photos            | < 0.01 ms       | 0.01 ms          | < 0.01 ms          |
| Top-100 agreement with 32-bit            | 0.999–1.000     | 0.999–1.000      | 0.998–1.000        |
| Launch catch-up compare (read + compare) | 3 + 2 ms        | 18 + 15 ms       | 92 + 64 ms         |
| Inode lookup (move detection)            | 1.8 µs          | 4.4 µs           | 3.5 µs             |
| Folder rename (one year of photos)       | 666 in 1 ms     | 3,333 in 7 ms    | 13,333 in 33 ms    |
| Remove a subtree + clean up vectors      | 0 + 7 ms        | 3 + 44 ms        | 14 + 441 ms        |

For comparison at 50k: 32-bit storage takes 220 MB (4,398 bytes per photo), loads in 126 ms into
+153 MB and searches the whole library in 12.4 ms; 8-bit takes 55 MB and 10.3 ms but changes real
rankings (§3.1). At 200k, 32-bit search took 54 ms (p95 111 ms) with +603 MB of memory.

16-bit search is faster than 32-bit because the scan is limited by memory bandwidth. It uses the
CPU's half-float conversion instructions when present (x86 F16C, checked at run time; on ARM the
equivalent is part of the base instruction set) and a 256 KB lookup table otherwise.

Two traps found and fixed during T2, both relevant for T3:

- **`WITHOUT ROWID` wastes space on vectors.** Such tables keep only ~1 KB of a row inline and
  spill the rest to a 4 KB overflow page, so 1.5 KB and 3 KB vectors both cost ~5 KB per photo.
  The `embedding` table is an ordinary rowid table; that halved the database.
- **Converting half floats one at a time is slow** (66 ms instead of 6 ms at 50k). The conversion
  must use the vector instructions or a table.

### 3.3 Content hash

On a 5.1 MB JPEG from the human's Pictures folder, in memory, one thread: **BLAKE3 3,144 MB/s**,
MD5 498 MB/s (MD5 is already a dependency, for thumbnail cache names). BLAKE3 hashes a typical
photo in under 2 ms, far below the time to read it from disk, and is a cryptographic hash, which
MD5 is not. Proposed new dependency: `blake3` 1.8.

## 4. What this means

- **SQLite alone is enough.** The database is never the bottleneck: one photo commits in 0.03 ms,
  while SigLIP 2 needs ~100 ms to embed it.
- **No vector-index library.** Exact search over 50k photos takes ~6 ms and over 200k ~27 ms (p95
  45 ms) on one thread, against the blueprint's 100 ms feedback target. Scoped search is proportional to the
  folder's size. `sqlite-vec` and approximate indexes add a dependency for no measured gain at
  these sizes.
- **Store vectors as 16-bit floats.** Same results as 32-bit on real data, half the size, and
  faster to search. A 50k-photo library is a 117 MB database.
- **Catch-up is cheap.** Comparing 200k stored observations with a fresh walk costs ~120 ms on top
  of the walk itself (~160 ms; the walk took 83 ms for 300k photos when measured for All photos).
- **Memory is the real limit at the top end.** Vectors are loaded only while search is in use and
  released after an idle period: ~78 MB at 50k photos, ~311 MB at 200k.

## 5. Decisions for the human

| Question                     | Recommendation                                                                     |
| ---------------------------- | ---------------------------------------------------------------------------------- |
| Database                     | One SQLite file in the app's cache directory, schema as in §2                     |
| Vector storage               | 16-bit floats (1.5 KB per photo; ~2.3 KB per photo with the rest of the catalog)   |
| Search                       | Exact, in memory, loaded on first search and released when idle; no `sqlite-vec` |
| Content hash                 | BLAKE3 (new dependency `blake3` 1.8)                                               |
| Limit                        | 200,000 indexed photos across all searchable folders, matching All photos; beyond that, index the first 200k and say so |
| Non-UTF-8 file names         | Stored and searched exactly (native bytes); shown with replacement characters in the UI |

## 6. Limits of this evidence

- Synthetic paths and vectors for scale; real vectors only for the storage-format check (69 images,
  30 queries).
- The 8-bit and 32-bit rows at 10k and 200k were measured before the `embedding` table fix; their
  database sizes were inflated by overflow pages. The 50k comparison above was re-run after it.
- Warm page cache only. A cold start reads the vectors from disk once (about 300 MB at 200k as
  16-bit floats), which on an SSD should add well under a second; not measured.
- Single-threaded search; splitting the scan across threads would cut the 200k time further.
- No measurement of a reader and a writer at the same time (WAL allows it; T3 tests it).
- Windows and macOS path encodings are not designed in detail: the byte-range scope works for any
  byte encoding in which the separator is one byte (UTF-8 / WTF-8), which T3's path adapter must
  guarantee.
