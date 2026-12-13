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

- **Removing one pill with the mouse** was not possible; on 2026-12-13 a × opens inside the
  selected pill (follow-up below).
- **Words and colors** choose among the word results (up to 100 names of each strength and 100
  close in meaning), so a photo just past those is not considered (`t5-design.md` section 2).
- **"Reading colors" and the refresh offer** use the filler's whole queue, which only ever holds
  the latest color search's photos, so the count is right for the shown results.
- **The command palette's Search tab** took no colors; on 2026-12-13 it does (follow-up below).
- **To check in the native window**: pill alignment against the 17 px text; the cursor staying in
  place when a code becomes a pill (WebKitGTK); clicking a pill selecting it; the setup note and
  button without AI Search; Refresh results appearing while palettes are read in a large folder.

## Follow-up, 2026-12-13

Asked for by the human after T5 was committed (`14f124b`): a × on selected pills, and colors in
the command palette.

- **×:** a small button opens inside the selected pill, which widens to make room (150 ms; none
  with reduced motion). Pressing it removes the pill and gives focus back to the words. Pills now
  stop the keys they handle: a focused button is not a text field, so Delete on a selected pill
  would otherwise also reach the window's Trash shortcut (found while writing this, covered by a
  test).
- **Shared input** (`use-color-input.ts`): the field and the palette type colors through one hook
  (pill formation, Backspace and Left at the start of the text, paste, cursor kept in place).
  `startFieldSearch` takes its scope, limits and meaning as options, with `useFieldSearch` for
  components; the field's settings are `fieldSearchOptions`.
- **Palette:** pills between the icon and the text on the Search tab. Words keep searching every
  searchable folder; **colors alone search the open folder and its subfolders**, because color
  search needs a folder to list (T4) and has no index across folders. With words, the colors
  choose among the words' results, wherever they are. This difference is the one open point: the
  list's heading names the folder ("In Pictures and its subfolders") so it is never a surprise. A
  search across all searchable folders would need `color_search` to take several folders.
- **Hex code being typed:** text that is only `#` and up to six hex digits searches nothing until
  it becomes a pill (`wordsToSearch`), in the field and the palette. Without it, typing a code
  searched for `#`, `#c`, … and showed "No results available" before the pill formed. Enter in the
  field searches the text as it is. In the palette there is no such escape, so a file named `#` plus
  at most six hex digits cannot be found by name there.
- **Checks:** `typecheck`, `lint`, `test` (649 passed; 6 new palette tests, 1 for the ×, unit tests
  for `wordsToSearch`) and `build` pass. No Rust changed.
