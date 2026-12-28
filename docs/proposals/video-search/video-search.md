# Proposal: video search

Status: **V1 approved** (2026-12-23); the rest is proposed. V1 (quality and cost test) is a gate: no
index, search or UI work for searching by meaning until the human has reviewed its results.

Builds on [local photo search](../local-retrieval/local-retrieval.md), which left videos out of its
first release, and on [video support](../video.md).

## 1. Summary

AI Search finds photos by name and by meaning, but skips videos. This proposal adds both for videos:

- **By name:** "IMG_2034" finds `IMG_2034.mp4`. It needs no model and can ship first.
- **By meaning:** "dog running on the beach" finds the video that shows one, and **opens it at that
  moment**.

Kova takes frames across the whole video, more for longer ones, and gives each its own vector, using
the model already installed. A video appears once in the results, ranked by its best frame. No new
model, download or dependency is needed.

Speech, sound, text transcripts and color search are not part of it (section 8).

## 2. What the user sees

These are proposals. They go into `docs/interaction.md` only once approved (V5).

- Videos appear among the photos in folder search and in the command palette's Search tab, in the
  same ranked list. Each video appears once, however many of its frames match.
- A video found by meaning shows **the frame that matched**, not its usual thumbnail, and its pill
  shows the time of that frame. Otherwise a search for "dog" could show a tile with no dog in it.
- Opening it starts playback **at that moment**. The viewer already supports this: hover to play
  hands over its position through `videoResume { path, timeMs }`.
- A video found by name keeps its usual thumbnail and duration, and opens at the start.
- Coverage notes and the title bar's activity text count videos too ("Preparing photos and videos").
- **Settings → Show videos** off keeps videos out of the results, as it does now.
- With colors in the field, videos drop out: they have no palettes (`docs/decisions.md`,
  2026-12-23).

## 3. One vector per video, or one per frame?

EmbeddingGemma 2 accepts a full video. It does not watch it, though: it takes sampled frames, runs
each through the same vision encoder as a photo, and pools everything into **one** vector. The
defaults are 1 frame per second, at most 32 frames (longer videos are sampled evenly) and 140 tokens
per frame, which is also Kova's setting for photos. The context window holds about 58 such frames.
Sources: [model card](https://ai.google.dev/gemma/docs/embeddinggemma/model_card_2),
[Transformers docs](https://huggingface.co/docs/transformers/model_doc/embedding_gemma2),
[ONNX export](https://huggingface.co/onnx-community/embeddinggemma-2-ONNX).

| Option | Finds the moment | Brief moments in a long video | Motion | Works with SigLIP 2 |
|---|---|---|---|---|
| A. One frame | No | Missed | No | Yes |
| **B. Many frames, one vector each** | **Yes** | **Found, if a frame was taken there** | No | **Yes** |
| C. Whole video, one vector (EmbeddingGemma 2) | No | Likely diluted | Possibly | No |
| D. Short segments, one vector each (EmbeddingGemma 2) | Yes, to the segment | Better than C | Possibly | No |

**Recommendation: B for both models, and test D in V1.**

- C is not cheaper than B. Most of EmbeddingGemma 2's time per image is the vision encoder (about 90%
  in T1), and C runs it for every frame too.
- SigLIP 2, the default model, has no video input, so C and D would leave most users without video
  search.
- D is the interesting one: a few frames at a time might tell "jumping into a pool" from "standing by
  a pool", which single frames cannot. The export already has the input (`video_features`, which
  Kova sends empty). It is worth building only if V1 shows a clear gain.

## 4. How many frames

A fixed count is wrong: 10 frames is plenty for a 10-second clip and one per minute for a 10-minute
video. The count grows with the length, up to a cap. Starting values for V1 to test:

| | SigLIP 2 Base | EmbeddingGemma 2 |
|---|---|---|
| Spacing | one every 2 s | one every 4 s |
| Most per video | 128 | 32 |

Past the cap, frames are spread evenly over the whole video. That gives:

| Video | SigLIP 2: frames, time | EmbeddingGemma 2: frames, time |
|---|---|---|
| 10 s | 5, about 1 s | 3, about 13 s |
| 30 s | 15, about 3.5 s | 8, about 35 s |
| 10 min | 128 (every 5 s), about 30 s | 32 (every 19 s), about 2.5 min |
| 1 h | 128 (every 28 s), about 30 s | 32 (every 2 min), about 2.5 min |
| **1,000 clips of 30 s** | **15,000, about 1 h** | **8,000, about 10 h** |

These are estimates: up to 0.1 s to decode a frame (measured, below) plus T1's mean of 0.13 s
(SigLIP 2) or 4.3 s (EmbeddingGemma 2 at 140 tokens) to embed it.

- **Skip repeats.** A frame almost identical to the last one kept (a tripod shot, a slide, a paused
  screen recording) is dropped before the model sees it. The table assumes none are dropped, so it is
  the upper bound for these settings.
- **Skip nearly black frames**, with the check thumbnails already use (`is_nearly_black`). If every
  frame is black, one is kept.
- **Very long videos stay coarse.** One frame every 28 s will miss short moments in an hour-long
  video. V1 also tries a higher cap. Picking frames at scene changes is better in principle, but needs
  a pass over the whole video; try it only if even spacing falls short.

### Decoding cost, measured 2026-12-23

Kova's own decoder (`video-frames`, one pipeline per frame), 20 frames per clip at the sizes the two
models need (796 and 1,878 px long edge), two runs. Generated clips on the development machine, files
in memory, so disk speed is not included.

| Clip | Median per frame |
|---|---|
| 1080p H.264, 60 s, noisy (58 Mbit/s) | 92–101 ms |
| 1080p H.264, 10 min, clean | 19–24 ms |
| 4K HEVC, 20 s | 70–79 ms |

Seeking far into the 10-minute file costs no more than near its start, so the existing decoder is good
enough. Real phone clips still need measuring (V1).

Asking for 30 frames from the 20-second clip gave only 20 different ones: the decoder returns
keyframes, and that clip has one per second. Closer spacing than the keyframes gains nothing, and the
time asked for is not the time received. The decoder must therefore **report the time of the frame it
returns**, which it does not do today. On macOS that frame may also lie after the time asked for.

## 5. The index

### Storage

The catalog holds one vector per file content and model: `embedding` is keyed by `(content_id,
profile_id)`. Video frames get their own table instead of a wider key:

| New | Holds |
|---|---|
| `video_frame` | content, model profile, time in ms, vector (16-bit floats, as for photos) |
| `video_done` | content, model profile, sampling version, number of frames |
| `file.kind` | photo or video, so each goes to the right step |

- **Add to the catalog; do not bump its version.** Today a new `SCHEMA_VERSION` drops the whole catalog
  and starts over, which would re-index every photo: hours with EmbeddingGemma 2. These changes only
  add things, so an existing catalog can take them in place. That is a deliberate exception to the
  "never migrated" rule in `catalog.rs`.
- A video's frames are stored in one transaction with its `video_done` row, so a video is either fully
  searchable or not at all.
- The sampling version lets a later change to section 4 redo the videos without touching the photos.
- Clean-up, model removal and progress counts must cover the new tables.

### Reading videos

- **Identity:** a video is hashed in full, like a photo, so copies and moves reuse its vectors. The
  hash already streams the file in 64 KB pieces, so size is not a memory problem. It does cost one
  full read: about 11 minutes for 100 GB on a 150 MB/s hard disk.
- **Embedding:** photos are read whole into memory and checked against their hash, up to 512 MB. Videos
  cannot be. The decoder opens the file itself, so Kova compares the file's identity, size and
  modification time before the first frame and after the last, and throws the work away if they
  differ.
- **Give way inside a file.** The indexer answers searches and yields to browsing only *between*
  files, and renews its 60-second lease there too. A large hash or a 2.5-minute video would block
  searches and could lose the lease. Both loops must do this between pieces and between frames.
- A video that cannot be decoded, or that exceeds a time limit, is recorded as unusable and not
  retried until it changes, as for photos.

### Order of work

Photos first, then videos, so adding videos never delays photo search. While switching models, the old
index keeps answering until the new one has both; that keeps today's rule, at the cost of a longer
switch.

## 6. Searching

- A video's score is its **best frame's** score, and the result carries that frame's time. The index
  stays exact and in memory, and folder scope still applies before ranking.
- **Size is not a concern at first.** 15,000 frames add about 23 MB while search is loaded. T2 measured
  27 ms to search 200,000 vectors.
- **The match floor needs its own measurement.** Photos below a fixed score never show (0.08 for
  SigLIP 2). A video with 128 frames gets 128 chances to pass by luck, so long videos could crowd in
  with false matches. V1 measures this and picks a remedy: a higher floor for videos, or requiring two
  neighbouring frames to agree. This is the biggest quality risk in the proposal.

## 7. Decisions for the human

| | Question | Recommendation |
|---|---|---|
| D1 | One vector per frame, or per video? | Per frame (B), with segments (D) tested in V1 |
| D2 | Ship search by name first? | Yes: small, no model work, closes a known gap |
| D3 | Show the matching frame in results? | Yes, with its time on the pill |
| D4 | Index videos for people who already use AI Search? | Ask: a **Search inside videos** setting, off for existing setups, on in new ones |
| D5 | Same setting for EmbeddingGemma 2, at hours of work? | Yes, with the estimate shown next to it |

D4 matters because people agreed to have their *photos* indexed. Search by name reads nothing from
inside the file, so it needs no setting.

## 8. Not included

- **Speech and sound.** Finding what someone says needs a speech model and a transcript index: a
  separate proposal. EmbeddingGemma 2 also takes audio, but Kova does not download its audio encoder.
- **Color search for videos**, as decided on 2026-12-23.
- **Several moments per video** in the results, or marks on the seek bar. The index would hold what
  they need, so they can come later.
- **Finding videos similar to a photo or video.**

## 9. Tasks

| Task | What | Gate |
|---|---|---|
| V1 | Quality and cost test, in `spikes/`: real videos the human chooses (read only), labelled queries, both models. Compares spacing, caps, repeat skipping, best frame against two neighbours, the floor, and segments (D). Report in `v1-results.md` | **Yes:** the human reviews the results and settles section 4 and D1 |
| V2 | Videos by name: `file.kind`, videos in the folder walk and the name index, kept out of hashing and the photo model | Interaction approval |
| V3 | Frame times from the decoder, frame picking, the new tables, the video step in the indexer, yielding inside a file | After V1 |
| V4 | Search: best frame per video, its time, the video floor | No |
| V5 | UI: matching frame and time in results, opening at the moment, the setting, coverage texts; `docs/interaction.md` | **Yes:** interaction approval before, native Linux check after |

V2 does not depend on V1 and can be done before or beside it.

V1 passes if, for queries about things visible in the videos, the right video is usually in the first
five results, and adding videos does not push right photos out of a mixed search. The numbers were
fixed on 2026-12-23, before any search was run: the right video in the first five for at least 85% of
queries, the right moment for at least 75% of those that have one, and at most 5 points lost on
photos when videos are added.

## 10. Platforms

Linux first. Frame decoding exists for all three systems, but the Windows and macOS backends must
report frame times too, and AI Search has its own open porting gaps (`docs/review-queue.md`).

## 11. Not known yet

- Search quality on real videos, with either model. Everything about quality above is a hypothesis.
- Decoding speed on real phone clips and from slow or network disks.
- Whether single frames are good enough for actions.
- Memory while decoding 4K and embedding at the same time.
