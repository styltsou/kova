//! T2 index feasibility spike: catalog schema, exact scoped search, storage and maintenance costs.
//!
//! Commands:
//!   bench <photos> <f32|i8> <db>         synthetic catalog: write, load, search, maintain
//!   quant <t1-index.json> <queries.json> f32 vs 8-bit rankings on real T1 SigLIP 2 vectors
//!   hash <file>                          BLAKE3 vs MD5 throughput on one real file
//!
//! Synthetic vectors are clustered (like real photo embeddings), deterministic per row, so the
//! f32 oracle can be regenerated instead of held in memory.

mod schema;
mod search;

use std::collections::HashMap;
use std::time::Instant;

use anyhow::{Context, Result, bail};
use rusqlite::{Connection, params};

use search::{Encoding, Matrix, top_k};

pub const DIM: usize = 768;
const ROOT: &str = "/home/user/Pictures/";

struct Rng(u64);

impl Rng {
    fn new(seed: u64) -> Self {
        Self(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1)
    }
    fn next(&mut self) -> u64 {
        // xorshift64*
        self.0 ^= self.0 >> 12;
        self.0 ^= self.0 << 25;
        self.0 ^= self.0 >> 27;
        self.0.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }
    fn unit(&mut self) -> f32 {
        ((self.next() >> 40) as f32 + 0.5) / (1u64 << 24) as f32
    }
    fn gauss(&mut self) -> f32 {
        let (u, v) = (self.unit(), self.unit());
        (-2.0 * u.ln()).sqrt() * (std::f32::consts::TAU * v).cos()
    }
}

fn normalize(v: &mut [f32]) {
    let n = v.iter().map(|x| x * x).sum::<f32>().sqrt();
    v.iter_mut().for_each(|x| *x /= n);
}

struct Synth {
    centers: Vec<Vec<f32>>,
}

impl Synth {
    fn new() -> Self {
        let mut rng = Rng::new(7);
        let common: Vec<f32> = (0..DIM).map(|_| rng.gauss()).collect();
        let centers = (0..64)
            .map(|_| {
                // Every photo embedding shares a common direction, as real ones do.
                let mut c: Vec<f32> = common.iter().map(|&x| 0.6 * x + rng.gauss()).collect();
                normalize(&mut c);
                c
            })
            .collect();
        Self { centers }
    }

    fn vector(&self, row: u64, noise: f32) -> Vec<f32> {
        let mut rng = Rng::new(row + 1);
        let center = &self.centers[(rng.next() % self.centers.len() as u64) as usize];
        let scale = noise / (DIM as f32).sqrt();
        let mut v: Vec<f32> = center.iter().map(|&c| c + scale * rng.gauss()).collect();
        normalize(&mut v);
        v
    }
}

/// Realistic tree: years, then events of ~40 photos, then files.
fn synth_path(i: usize, photos: usize) -> Vec<u8> {
    let year = 2010 + i * 15 / photos;
    let event = i / 40;
    format!("{ROOT}{year}/event-{event:05}/IMG_{i:07}.jpg").into_bytes()
}

fn ms(t: Instant) -> f64 {
    t.elapsed().as_secs_f64() * 1e3
}

fn rss_mb() -> (f64, f64) {
    let status = std::fs::read_to_string("/proc/self/status").unwrap_or_default();
    let field = |key: &str| {
        status
            .lines()
            .find(|l| l.starts_with(key))
            .and_then(|l| l.split_whitespace().nth(1))
            .and_then(|kb| kb.parse::<f64>().ok())
            .map_or(0.0, |kb| kb / 1024.0)
    };
    (field("VmHWM:"), field("VmRSS:"))
}

fn percentile(values: &mut [f64], p: f64) -> f64 {
    values.sort_by(f64::total_cmp);
    values[((values.len() - 1) as f64 * p).round() as usize]
}

/// Exclusive upper bound for "everything under this folder": the prefix with its trailing `/`
/// replaced by `0`, the next byte value.
pub fn subtree_end(prefix: &[u8]) -> Vec<u8> {
    assert_eq!(prefix.last(), Some(&b'/'));
    let mut end = prefix.to_vec();
    *end.last_mut().unwrap() = b'0';
    end
}

fn main() -> Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        Some("bench") => bench(args[1].parse()?, args[2].parse()?, &args[3]),
        Some("quant") => quant(&args[1], &args[2]),
        Some("hash") => hash(&args[1]),
        _ => bail!("usage: see src/main.rs"),
    }
}

fn bench(photos: usize, encoding: Encoding, db_path: &str) -> Result<()> {
    let _ = std::fs::remove_file(db_path);
    let _ = std::fs::remove_file(format!("{db_path}-wal"));
    let _ = std::fs::remove_file(format!("{db_path}-shm"));
    let synth = Synth::new();
    let mut conn = Connection::open(db_path)?;
    schema::create(&conn)?;
    conn.execute(
        "INSERT INTO profile (id, key, dims, encoding) VALUES (1, 'synthetic', ?1, ?2)",
        params![DIM as i64, encoding.name()],
    )?;
    conn.execute(
        "INSERT INTO root (id, path, scan_generation) VALUES (1, ?1, 1)",
        params![ROOT.as_bytes()],
    )?;
    println!("== {photos} photos, vectors stored as {}", encoding.name());

    // 1. Bulk first index: 500 photos per transaction (file + content + embedding rows).
    let t = Instant::now();
    for chunk_start in (0..photos).step_by(500) {
        let tx = conn.transaction()?;
        {
            let mut content =
                tx.prepare_cached("INSERT INTO content (id, hash, size) VALUES (?1, ?2, ?3)")?;
            let mut file = tx.prepare_cached(
                "INSERT INTO file (id, path, dev, ino, size, mtime_ns, content_id, state, seen_generation)
                 VALUES (?1, ?2, 2049, ?3, ?4, ?5, ?1, 2, 1)",
            )?;
            let mut embedding = tx.prepare_cached(
                "INSERT INTO embedding (content_id, profile_id, vector) VALUES (?1, 1, ?2)",
            )?;
            for i in chunk_start..(chunk_start + 500).min(photos) {
                let id = i as i64 + 1;
                let hash = blake3::hash(&id.to_le_bytes());
                content.execute(params![
                    id,
                    hash.as_bytes().as_slice(),
                    3_000_000 + i as i64
                ])?;
                file.execute(params![
                    id,
                    synth_path(i, photos),
                    1_000_000 + id,
                    3_000_000 + i as i64,
                    1_700_000_000_000_000_000i64 + id
                ])?;
                embedding.execute(params![id, encoding.encode(&synth.vector(i as u64, 0.9))])?;
            }
        }
        tx.commit()?;
    }
    let write_ms = ms(t);
    conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);")?;
    let db_bytes = std::fs::metadata(db_path)?.len();
    println!(
        "write: {:.0} ms total, {:.0} photos/s; database {:.1} MB ({:.0} bytes/photo)",
        write_ms,
        photos as f64 / (write_ms / 1e3),
        db_bytes as f64 / 1e6,
        db_bytes as f64 / photos as f64
    );

    // 2. Steady-state indexing: one photo per transaction, as a background indexer commits.
    let mut commits = Vec::new();
    for n in 0..300 {
        let id = (n * 7 % photos) as i64 + 1;
        let t = Instant::now();
        let tx = conn.transaction()?;
        tx.execute(
            "UPDATE file SET state = 2, mtime_ns = mtime_ns + 1 WHERE id = ?1",
            params![id],
        )?;
        tx.execute(
            "INSERT OR REPLACE INTO embedding (content_id, profile_id, vector) VALUES (?1, 1, ?2)",
            params![id, encoding.encode(&synth.vector(id as u64 - 1, 0.9))],
        )?;
        tx.commit()?;
        commits.push(ms(t));
    }
    println!(
        "single-photo commit: p50 {:.2} ms, p95 {:.2} ms",
        percentile(&mut commits, 0.5),
        percentile(&mut commits, 0.95)
    );
    drop(conn);

    // 3. Load all ready vectors for the active profile into memory, sorted by path.
    let conn = Connection::open(db_path)?;
    let (_, rss_before) = rss_mb();
    let t = Instant::now();
    let matrix = Matrix::load(&conn, 1, encoding)?;
    let load_ms = ms(t);
    let (_, rss_after) = rss_mb();
    println!(
        "load: {:.0} ms for {} vectors (warm page cache); memory +{:.0} MB",
        load_ms,
        matrix.len(),
        rss_after - rss_before
    );

    // 4. Exact search, whole library and two scopes, top 100.
    let year_prefix = format!("{ROOT}2017/").into_bytes();
    let event_prefix = synth_path(photos / 2, photos);
    let event_prefix =
        event_prefix[..event_prefix.iter().rposition(|&b| b == b'/').unwrap() + 1].to_vec();
    let scopes: [(&str, Vec<u8>); 3] = [
        ("all", ROOT.as_bytes().to_vec()),
        ("one year", year_prefix),
        ("one event", event_prefix),
    ];
    for (label, prefix) in &scopes {
        let range = matrix.range(prefix);
        let mut times = Vec::new();
        let mut recall = 0.0;
        let mut top1_same = 0;
        let queries = 20;
        for q in 0..queries {
            let query = synth.vector(10_000_000 + q, 1.4);
            let t = Instant::now();
            let found = top_k(&matrix, &query, range.clone(), 100);
            times.push(ms(t));
            // f32 oracle over the same scope, regenerated from the seeds.
            let mut oracle: Vec<(f32, usize)> = range
                .clone()
                .map(|row| {
                    let v = synth.vector(matrix.row_id(row) as u64 - 1, 0.9);
                    (search::dot(&query, &v), row)
                })
                .collect();
            oracle.sort_by(|a, b| b.0.total_cmp(&a.0).then(a.1.cmp(&b.1)));
            let k = 100.min(oracle.len());
            let truth: std::collections::HashSet<usize> = oracle[..k].iter().map(|x| x.1).collect();
            recall += found.iter().filter(|x| truth.contains(&x.1)).count() as f64 / k as f64;
            top1_same += (found.first().map(|x| x.1) == oracle.first().map(|x| x.1)) as usize;
        }
        println!(
            "search {label:>9} ({:>6} photos): p50 {:.2} ms, p95 {:.2} ms; top-100 recall vs f32 {:.3}, top-1 same {}/{}",
            range.len(),
            percentile(&mut times, 0.5),
            percentile(&mut times, 0.95),
            recall / queries as f64,
            top1_same,
            queries
        );
    }
    drop(matrix);

    // 5. Launch catch-up: read the stored observations of a root and compare a full walk's stats.
    let t = Instant::now();
    let mut stmt =
        conn.prepare("SELECT path, size, mtime_ns FROM file WHERE path >= ?1 AND path < ?2")?;
    let observed: HashMap<Vec<u8>, (i64, i64)> = stmt
        .query_map(
            params![ROOT.as_bytes(), subtree_end(ROOT.as_bytes())],
            |r| Ok((r.get::<_, Vec<u8>>(0)?, (r.get(1)?, r.get(2)?))),
        )?
        .collect::<Result<_, _>>()?;
    let read_ms = ms(t);
    let t = Instant::now();
    let mut unchanged = 0;
    for i in 0..photos {
        let id = i as i64 + 1;
        if observed.get(&synth_path(i, photos))
            == Some(&(3_000_000 + i as i64, 1_700_000_000_000_000_000i64 + id))
        {
            unchanged += 1;
        }
    }
    println!(
        "catch-up compare: read {:.0} ms + compare {:.0} ms ({unchanged} unchanged of {photos})",
        read_ms,
        ms(t)
    );

    // 6. Offline move detection: look up 1,000 (device, inode) pairs.
    let t = Instant::now();
    let mut by_inode =
        conn.prepare("SELECT id, size, mtime_ns FROM file WHERE dev = ?1 AND ino = ?2")?;
    for n in 0..1000i64 {
        let _ = by_inode.query_row(
            params![2049, 1_000_000 + (n * 37 % photos as i64) + 1],
            |r| r.get::<_, i64>(0),
        )?;
    }
    println!("inode lookups: {:.1} µs each", ms(t));
    drop(by_inode);
    drop(stmt);

    // 7. Folder rename seen by the watcher: rewrite every path under one year.
    let mut conn = conn;
    let old = format!("{ROOT}2018/").into_bytes();
    let new = format!("{ROOT}2018 (renamed)/").into_bytes();
    let t = Instant::now();
    let tx = conn.transaction()?;
    let rows: Vec<(i64, Vec<u8>)> = tx
        .prepare("SELECT id, path FROM file WHERE path >= ?1 AND path < ?2")?
        .query_map(params![old, subtree_end(&old)], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })?
        .collect::<Result<_, _>>()?;
    {
        let mut update = tx.prepare("UPDATE file SET path = ?2 WHERE id = ?1")?;
        for (id, path) in &rows {
            let mut renamed = new.clone();
            renamed.extend_from_slice(&path[old.len()..]);
            update.execute(params![id, renamed])?;
        }
    }
    tx.commit()?;
    println!("folder rename: {} photos in {:.0} ms", rows.len(), ms(t));

    // 8. Stop indexing a subtree, then collect content and vectors no file uses any more.
    let gone = format!("{ROOT}2012/").into_bytes();
    let t = Instant::now();
    let tx = conn.transaction()?;
    let removed = tx.execute(
        "DELETE FROM file WHERE path >= ?1 AND path < ?2",
        params![gone, subtree_end(&gone)],
    )?;
    let delete_ms = ms(t);
    let t2 = Instant::now();
    tx.execute_batch(
        "DELETE FROM embedding WHERE content_id IN
             (SELECT id FROM content WHERE NOT EXISTS (SELECT 1 FROM file WHERE file.content_id = content.id));
         DELETE FROM content WHERE NOT EXISTS (SELECT 1 FROM file WHERE file.content_id = content.id);",
    )?;
    tx.commit()?;
    println!(
        "remove subtree: {removed} photos in {:.0} ms, garbage collection {:.0} ms",
        delete_ms,
        ms(t2)
    );
    let (peak, _) = rss_mb();
    println!("peak RSS {peak:.0} MB");
    Ok(())
}

#[derive(serde::Deserialize)]
struct T1Index {
    images: Vec<T1Image>,
}

#[derive(serde::Deserialize)]
struct T1Image {
    vector: Vec<f32>,
}

#[derive(serde::Deserialize)]
struct T1Query {
    vector: Vec<f32>,
}

/// Do 8-bit stored vectors change the ranking of real images for real queries?
fn quant(index_path: &str, queries_path: &str) -> Result<()> {
    let index: T1Index = serde_json::from_slice(&std::fs::read(index_path)?)?;
    let queries: Vec<T1Query> =
        serde_json::from_slice(&std::fs::read(queries_path)?).context("queries json")?;
    for encoding in [Encoding::F16, Encoding::I8] {
        let decoded: Vec<Vec<f32>> = index
            .images
            .iter()
            .map(|i| encoding.decode(&encoding.encode(&i.vector)))
            .collect();
        let (mut same_order, mut top1, mut top5, mut max_diff) = (0, 0, 0.0, 0f32);
        for q in &queries {
            let rank = |vs: &dyn Fn(usize) -> f32| {
                let mut r: Vec<(f32, usize)> =
                    (0..index.images.len()).map(|i| (vs(i), i)).collect();
                r.sort_by(|a, b| b.0.total_cmp(&a.0).then(a.1.cmp(&b.1)));
                r
            };
            let exact = rank(&|i| search::dot(&q.vector, &index.images[i].vector));
            let approx = rank(&|i| search::dot(&q.vector, &decoded[i]));
            same_order += exact.iter().map(|x| x.1).eq(approx.iter().map(|x| x.1)) as usize;
            top1 += (exact[0].1 == approx[0].1) as usize;
            let e5: Vec<usize> = exact[..5].iter().map(|x| x.1).collect();
            top5 += approx[..5].iter().filter(|x| e5.contains(&x.1)).count() as f64 / 5.0;
            for (i, image) in index.images.iter().enumerate() {
                let d = (search::dot(&q.vector, &image.vector)
                    - search::dot(&q.vector, &decoded[i]))
                .abs();
                max_diff = max_diff.max(d);
            }
        }
        let n = queries.len();
        println!(
            "{}: {} real images, {n} real queries: identical full ranking {same_order}/{n}, same top-1 {top1}/{n}, top-5 overlap {:.3}, max score change {max_diff:.5}",
            encoding.name(),
            index.images.len(),
            top5 / n as f64
        );
    }
    Ok(())
}

fn hash(path: &str) -> Result<()> {
    use md5::Digest;
    let bytes = std::fs::read(path)?;
    let mb = bytes.len() as f64 / 1e6;
    let rounds = 40;
    let t = Instant::now();
    for _ in 0..rounds {
        std::hint::black_box(blake3::hash(&bytes));
    }
    let blake = mb * rounds as f64 / (ms(t) / 1e3);
    let t = Instant::now();
    for _ in 0..rounds {
        std::hint::black_box(md5::Md5::digest(&bytes));
    }
    let md5 = mb * rounds as f64 / (ms(t) / 1e3);
    println!("{mb:.1} MB file in memory: BLAKE3 {blake:.0} MB/s, MD5 {md5:.0} MB/s (one thread)");
    Ok(())
}
