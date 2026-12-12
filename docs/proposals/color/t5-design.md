# Color search — T5 design (approved and built, 2026-12-12)

Status: **approved by the human on 2026-12-12 with the three recommendations in section 7, and
built** (`t5-results.md`). The rules now live in `docs/interaction.md` (AI Search section).

Revised after the human's review of the first draft:

- **No search action on the info panel's swatches.** A swatch stays what T3 made it: hover shows
  the hex, a click copies it. (The first draft and `color.md` section 2 proposed **Find photos
  with this color**; dropped.)
- **Search stays pure typing.** A color is written in the search field as a hex code among the
  other words, and turns into a pill by itself. No chips menu, no picker, no add button.
- **Words and colors combine** (the human asked whether they should; recommended below), because
  in one typed line it would be odd for half of what was typed to be ignored.

## 1. Typing a color

```
[lens]  beach  [● #3a74d4]  [● #e8c39e]                         12 matches · Reading colors of 40 photos   [×]
```

- **A color is `#` and six hex digits** (`#3a74d4`; case ignored), or the short form `#fa0`.
  Without the `#` it stays a word, because `facade`, `beaded` and `c0ffee` are words or names too.
- **It becomes a pill when it is finished:** when a space or Enter follows it, when the field loses
  focus, or at once when it is pasted. While it is being typed it is ordinary text, so `#fa0`
  does not turn into a pill on the way to `#fa0c3e`.
- **The pill** is a rounded capsule in the text's line: a 12 px dot of the color, then the hex in
  the field's font at a smaller size. Hover shows nothing extra; the pill is the color.
- **Pills gather at the start of the field**, in the order they were typed, and the words follow.
  The order means nothing to the search, and keeping words together keeps the field an ordinary
  text input (an input with pills in front of it, as mail apps do with recipients).
- **Backspace** at the very start of the words turns the last pill back into editable text
  (`#3a74d4` with the cursor after it). **Left** from the start of the words selects the last pill;
  Backspace or Delete then removes it. A click on a pill selects it the same way.
- **Up to five colors.** A sixth hex code stays plain text, and the row says "Up to 5 colors".
- **Clear** removes the words and the pills.
- **Where a hex code comes from:** clicking a swatch in the info panel copies it (T3), so a color
  from one photo is a paste away. Anything that gives a hex code works the same: a design tool,
  a web page.

## 2. What the search does

**Each works on its own.** Color search never needs AI Search: no model, no searchable folders,
no setup. Words need AI Search, as today. When both are in the field and AI Search is ready, they
combine; when it is not, the colors search on their own.

| The field holds | AI Search ready | AI Search not set up |
|---|---|---|
| Words only | As today: names as you type, meaning after a pause | "Set up AI Search to search by words" + button; the folder's grid stays |
| Colors only | Color search in the folder and its subfolders (T4): photos with every color, best first | **The same** |
| Words and colors | **Words find, colors choose**: the words' results (names and meaning), keeping only the photos that have every color, in color order | **Colors only**, as the row above, with "Set up AI Search to search by words" beside the field |

- Words and colors is section 7 of `color.md`, filter then re-order, with no score mixing to
  calibrate. Folder cards found by name drop out: folders have no colors. Results are capped at
  100 as now, so the colors choose among the words' top 100; a photo just past the words' 100 is
  not considered. That is the honest limit of the plain version, and the coverage note says when
  colors are still being read.
- **Colors search at once** (no pause): there is no model to wait for. Words keep their timing. A
  newer search replaces an older one; an older answer never overwrites a newer one.
- Results replace the grid exactly as text results do: own selection, the folder's selection and
  scroll kept aside, the **Relevance** label instead of Sort, Delete / R / E / Ctrl+Z as in the
  grid, the viewer steps through results, Escape restores the folder's grid.

## 3. Opening the field without AI Search

Today Ctrl+F and the title bar button open the setup dialog until AI Search is ready
(`docs/interaction.md`, AI Search, Entry). Colors need no model, so:

- **Proposed:** Ctrl+F and the button **always open the field.** The placeholder says
  "Search <folder>" as now. If words are typed while AI Search is not set up, the row says
  "Set up AI Search to search by words", with a **Set up AI Search** button that opens the same
  setup dialog; colors in the field still search. The dialog is reached at the moment words need
  it, rather than on the first Ctrl+F.
- This changes the entry rule decided on 2026-12-08, so it needs the human's yes (decision 2).

## 4. What the row says

| Situation | Text beside the field |
|---|---|
| Palettes still being read | "Reading colors of 1,200 photos" |
| Words typed, AI Search not set up | "Set up AI Search to search by words" + button (colors in the field still search) |
| A sixth color | "Up to 5 colors" |
| The folder has more than 200,000 photos | "Only the first 200,000 photos were searched" |
| No metadata cache | "Color search isn't available" |
| Anything failed | "Search didn't work: …", as now |

**Refreshing while palettes are read.** Results never reshuffle by themselves. While "Reading
colors" shows, the row asks Rust every 3 seconds how many photos are still waiting (one small new
command over the T4 counter); once fewer are waiting than when the results were made, **Refresh
results** appears, as it does after indexing. F5 refreshes too. Closing the field or clearing the
colors cancels the reading; what was read stays cached.

**Empty state:** the existing one ("No results available" and its still). Its line becomes, with
colors in the field, "No photo here has these colors." or, while colors are still being read,
"Kova is still reading the colors of 1,200 photos. A later search may find more."

## 5. What does not change

The swatches in the info panel; text search's ranking; the command palette (its Search tab does
not take colors in this task); the grid, tiles and selection; Escape and Ctrl+F closing the field.

## 6. Build, once approved

- **Rust:** `color_rank(request, paths, colors)`: the color relevance of given photos (the words'
  results), dropping those without every color and reading missing palettes in the background,
  over the same ranking as T4; `color_search_waiting` over the T4 counter.
- **Frontend:** a small parser (`#` + 3 or 6 hex digits, finished by space, Enter, blur or paste);
  the field becomes pills plus the existing input; the search store's query becomes words plus
  colors and picks the search from the table in section 2; typed wrappers for the three color
  commands; the coverage and refresh notes; the empty-state lines.
- **Docs and tests together:** the parser (forms, unfinished codes, words made of hex letters,
  paste, sixth color), the field's keys (Backspace and Left into pills, Clear, Escape), the three
  kinds of search and their order, coverage and refresh, and Ctrl+F without AI Search.
- No new dependencies. Nothing platform-specific.

## 7. Decisions for the human

1. **Combine words and colors now** (recommended), or colors only for now: then a field with both
   would search the colors and say "Words and colors together come later", which is the case the
   typing model makes feel broken.
2. **Ctrl+F always opens the field**, with the setup dialog offered when words need it. This is
   what makes color search work standalone: today Ctrl+F opens the setup dialog until AI Search
   is ready, which would leave colors without a way in.
3. **Pills gather at the start of the field** (recommended: a plain input stays a plain input).
   Alternative: pills stay where they were typed, which needs an editable rich text field and a
   good deal more care for the cursor, selection and screen readers.
