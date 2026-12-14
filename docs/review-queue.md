# Review queue

What is built but still needs a human look, a measurement, or a decision before more work
starts. `docs/progress.md` holds the full history and its own `[ ]` checklist; this file is the
short index of open gates. Update it as items are checked.

Last updated: 2026-12-14.

## Waiting on the human

| Area | What to check | Where |
| --- | --- | --- |
| Local search | T6 search/setup/settings UI in the native Linux window (before T7 was even the next task) | `docs/progress.md`, Local photo search |
| Local search | **S4 gate:** switch SigLIP 2 Base → EmbeddingGemma 2 on a small folder, search while it indexes, switch back; record memory and timing | `docs/proposals/local-retrieval/model-switching-plan.md` §5 |
| Local search | Memory with both models loaded during a switch (unmeasured) | `docs/progress.md` |
| Local search | Browsing while an indexing pass runs (left over from T4) | `docs/progress.md` |
| Local search | Settings → Search model row: download, cancel, remove in the native window | `docs/progress.md`, Settings redesign |
| Open with Kova (T7) | Cold and already-running opening of a folder with spaces and non-ASCII names; install and uninstall of the launcher | `docs/progress.md`, T7 |
| Cloud | Dropbox T1 gate: connect, restart and disconnect a real account | `docs/progress.md`, Cloud |
| Video | Compact dock over bright/dark video and in fullscreen | `docs/progress.md`, video checks |
| Pinch zoom | Physical trackpad check in the rebuilt native app | `docs/progress.md` |
| M4 polish | Explicit approval is needed before the polish pass starts | `AGENTS.md` |

## Waiting on a decision

- **Automatic maintenance:** review the plan, then explicitly authorize an AM task. Nothing
  has started (`docs/proposals/local-retrieval/automatic-maintenance-plan.md`).
- **Local search, later tasks:** T7 is done as far as code and registration go; T8 (integration
  and release evidence) follows the native check. T9 (indexing while closed) is optional and
  not in this release.

## Known gaps

- The packaged bundles (deb/rpm/AppImage) do not yet write image or folder `MimeType`s; only
  `scripts/install-local.sh` does. Decide before release.

## Not blocking Linux

- Windows and macOS native checks (pinch, clipboard, drag, video playback, file associations)
  are tracked in `docs/progress.md` and wait for their platforms.
