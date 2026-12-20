# Color search, round 2 (T6): proposal

Status: **approved 2026-12-20** ("Approve and build"), from the human's review of T5. T6a and T6b are
built (`t6-results.md`); the gate passed on 2026-12-20 with the names cut to nine. Both wait for the
native check.

## 1. What is wrong now

Measured on the 376 palettes Kova has cached for the human's photos, with today's rule (one palette
color within 0.12 of the searched color; score = closeness × prominence; cutoff = max(0.24, 0.4 ×
best)):

| Searched | Shown | Color covers < 2% of the photo | < 5% | < 10% |
|---|---|---|---|---|
| `#3a74d4` (blue) | 42 | 12 | 22 | 24 |
| `#87ceeb` (sky) | 113 | 22 | 36 | 53 |
| `#4aa356` (green) | 19 | 6 | 10 | 10 |
| `#c0392b` (red) | 46 | 10 | 17 | 19 |
| `#e9c43c` (yellow) | 43 | 13 | 23 | 27 |
| `#e8812c` (orange) | 112 | 9 | 29 | 44 |

About half of what a color search shows has the color in less than 5% of the picture. Three causes:

1. **Prominence barely counts.** The score is closeness × (0.7 + 0.15 √coverage + 0.15 salience),
   so a speck covering 1% of the photo still scores about 0.72 of a photo that is all that color.
   The relative cutoff (0.4 × best) then lets it through.
2. **One palette color stands for the whole match.** A sky split into three blues in the palette
   counts as one third of itself, while a single blue speck counts in full.
3. **Hex codes reach too far.** 0.12 in OKLab is a clearly different color (a just-noticeable
   difference is about 0.02), so `#3a74d4` also finds teal-ish and purple-ish blues.

Named colors went the other way: hard regions with a tight 0.05 edge, which makes the ballpark
narrower than intended.

With words and colors together, the colors re-sort the word results by color alone and keep any
photo with the color anywhere, so the order the words found is lost and the filter barely filters.

## 2. Proposed matching

- **How much of the photo is that color** becomes the measure: the sum of the coverage of every
  palette color that belongs to the searched color, each weighted by how well it belongs (1 at the
  center, falling softly to 0 at the edge). A sky made of three blues counts together; a speck
  counts as a speck.
- **A minimum share** to be shown at all: start at **5%** of the photo, calibrated in the gate
  below. No relative cutoff: a photo that is 90% blue no longer hides one that is 30% blue.
- **Several colors:** every color must reach the minimum; the score is the smallest share, so a
  photo is as good as its weakest color.
- **Hex codes: a small area.** Full weight up to about 0.03 from the code, falling to 0 by about
  0.08 (today 0.12). Close shades still count; other hues do not.
- **Names: broad and soft.** Each name is a hue band with soft edges that overlap its neighbors
  (a teal counts partly as `#blue` and partly as `#green`), plus wide lightness and chroma ranges;
  `#gray`, `#black` and `#white` are by chroma and lightness only. No hard box edges.
- **Order (colors alone):** by share, larger first; equal shares newest first.
- **Trade-off, stated:** a small vivid detail (a red umbrella on a gray street, 2% of the photo) is
  no longer found by `#red` alone. That is what "only relevant results" asks for; words are the way
  to find objects.

## 3. Proposed words + colors

**Words find and order, colors filter.** The word search runs as now (names first, then meaning
in its own order); a color pill keeps only the results that have every color by the minimum share,
and does not re-sort them. Typing a pill narrows what the words found; removing it widens it back.

Open point for the human: the same 5% minimum with words, or a lower one (2%), since the words
already chose the photos.

## 4. Proposed keyboard rules for search

Today Left and Right mean different things depending on where focus happens to be, and Down from
the field lands on the grid as a whole rather than on a result. Proposed, one rule set for the
field, its pills and the results (the folder search and the palette's Search tab alike):

- **Three places:** the words, the pills (part of the field, not tab stops), the results.
- **Tab** moves from the field to the results (to the focused result, or the first); **Shift+Tab**
  back to the field. Pills are never a tab stop.
- **In the words**, Left and Right move the text cursor. Left at the start selects the last pill.
  **Down** goes to the results, onto the first result itself.
- **On a pill**, Left and Right move between pills; Right past the last goes back to the words;
  Left on the first stays. **Down** goes to the results. Backspace, Delete and the × work as now.
- **In the results**, arrows only move between results, in the grid's own layout: Left and Right
  never leave the results. **Up from the first row** goes back to the words (cursor at the end).
- **Escape** stays as decided: it closes search from anywhere in it.

Open point for the human: the exact steps where the arrows went wrong for you (focus on a pill or
on a result, how many pills, words or none), so the tests reproduce that case first.

## 5. Plan and gate

1. **T6a, matching (Rust):** share-based matching, the hex area, the broad names, the hybrid filter
   (`color_rank` keeps the given order). Plus a **calibration report** on the human's photos, like
   T1's: for a set of hex codes and names, the photos found with their shares, today's rule beside
   the new one, so the minimum and the areas are chosen by eye. **Gate:** the human picks the
   numbers before anything is wired.
2. **T6b, keyboard rules (frontend):** the rule set above, in the folder search and the palette,
   with tests for each rule; `docs/interaction.md` updated with them.
3. **Native check** of both in the Linux window.

Not in this round: the meaning (word) search itself. The human is not satisfied with search
results in general; concrete queries that went wrong would show whether the problem is the colors,
the words, or how they combine, and the meaning search gets its own round once those are known.
