# Color search — T5 results (2026-12-12)

T5 is built as approved (`t5-design.md`, with its three recommendations): hex codes typed in the
search field become pills, words and colors combine, and Ctrl+F opens the field without AI Search.
The rules are in `docs/interaction.md` (AI Search). **Not yet checked in the native Linux window.**

## What changed

- **Rust** (`gallery-core/src/color/search.rs`): `ColorSearch::rank(request, photos, colors)`
  orders given photos (the word results) by color relevance, keeping only those with every color.
  Equal matches keep the words' order. It applies no cutoff beyond "has every color", since the
  words already chose the photos. Folders, videos and missing files are ignored. Missing palettes
  go to the same background filler as T4 and are counted as waiting. At most 500 photos per call.
  It shares T4's request numbering, so a newer rank or search cancels an older one.
- **Commands** (`src-tauri/src/commands/color.rs`): `color_rank` and `color_search_waiting`
  (the T4 counter), next to `color_search` and `cancel_color_search`.
- **Frontend**:
  - `color-query.ts`: the parser (`#` plus three or six hex digits, finished away from the cursor
    or on paste, Enter or blur; up to five; no repeats).
  - `field-search.ts`: words, colors or both, plus the waiting poll.
  - `ColorPills.tsx`: the pills and their keys.
  - The search store keeps `colors` next to `draft`. The row (`SearchView.tsx`) gains the pills,
    the "Set up AI Search to search by words" note, "Up to 5 colors", color coverage notes and
    the color empty-state lines.
  - `open-search.ts` no longer opens the setup dialog.

## Checks

`bun run typecheck`, `lint`, `test` (641 passed, including 9 new integration tests in
`src/test/integration/color-search.test.tsx` and 8 unit tests in `color-query.test.ts`) and
`build`; `cargo fmt --check`, `clippy -D warnings`, `cargo test --workspace` (4 new tests for
`rank`). All passed. Three existing setup tests now reach the dialog through the field's
**Set up AI Search** button rather than Ctrl+F.

## Limits and open points

- **Removing one pill with the mouse alone is not possible.** A click selects the pill; removing
  it needs Backspace or Delete, or Clear removes everything. The design kept the pill free of
  extras. If the native check finds this awkward, a small × on the selected pill is the obvious fix.
- **Words and colors** choose among the word results (up to 100 names of each strength and 100
  close in meaning), so a photo just past those is not considered (`t5-design.md` section 2).
- **"Reading colors" and the refresh offer** use the filler's whole queue, which only ever holds
  the latest color search's photos, so the count is right for the shown results.
- **The command palette's Search tab** does not take colors (out of scope).
- **To check in the native window**: pill alignment against the 17 px text; the cursor staying in
  place when a code becomes a pill (WebKitGTK); clicking a pill selecting it; the setup note and
  button without AI Search; Refresh results appearing while palettes are read in a large folder.
