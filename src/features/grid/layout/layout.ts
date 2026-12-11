export const GRID_GAP = 8;
export const SECTION_HEADER_HEIGHT = 32;
/**
 * Space between the grid and the title bar, sidebar and window edge. Matches the sidebar's inner
 * gutter (10px), so a tile column lines up with the sidebar rows.
 */
export const GRID_PADDING = 10;
/**
 * The grid's right inset beside a scrollbar `scrollbar` px wide: together they make the same 10px
 * as the left inset. WebKitGTK does not reserve a gutter when nothing scrolls (it ignores
 * `scrollbar-gutter`), so a folder that fits gets the whole 10px as padding.
 */
export function gridRightPadding(scrollbar: number): number {
  return Math.max(0, GRID_PADDING - scrollbar);
}
const FALLBACK_WIDTH = 960;
const MIN_TILE_SIZE = 64;

export interface GridLayout {
  /** Number of tiles per row. Always at least one. */
  columns: number;
  /** Square tile edge length in CSS pixels. */
  tileSize: number;
  /** Width available to tiles, excluding the outer padding. */
  contentWidth: number;
}

/**
 * Fit as many tiles as possible next to each other, then stretch them to fill the row.
 *
 * `measuredWidth` is the scroll viewport's client width, so it excludes the scrollbar gutter.
 * A zero measurement (first render, jsdom) falls back to a sensible desktop width so the first
 * paint never collapses into a single column. `padding` is the left inset; `rightPadding` is
 * whatever the scrollbar leaves of the same inset on the right (see `gridRightPadding`).
 */
export function computeGridLayout(
  measuredWidth: number,
  thumbnailSize: number,
  gap = GRID_GAP,
  padding = GRID_PADDING,
  rightPadding = 0,
): GridLayout {
  const available = Math.max(
    measuredWidth || FALLBACK_WIDTH,
    thumbnailSize + padding + rightPadding,
  );
  const contentWidth = available - padding - rightPadding;
  const columns = Math.max(1, Math.floor((contentWidth + gap) / (thumbnailSize + gap)));
  const tileSize = Math.max(
    MIN_TILE_SIZE,
    Math.floor((contentWidth - gap * (columns - 1)) / columns),
  );

  return { columns, tileSize, contentWidth };
}

/**
 * The thumbnail size one grid zoom step away: exactly one column fewer (`direction` 1, larger
 * tiles) or one more (-1) than `thumbnailSize` gives at this width. A fixed size step would often
 * land inside the same column count and visibly do nothing. Returns null when there is no such
 * step within `[min, max]`, or when the grid is not measured yet.
 *
 * Of the sizes that give the target column count, the middle one is chosen, so a small window
 * resize afterwards does not immediately tip the grid into the next count.
 */
export function steppedThumbnailSize(
  measuredWidth: number,
  thumbnailSize: number,
  direction: 1 | -1,
  min: number,
  max: number,
  gap = GRID_GAP,
): number | null {
  if (measuredWidth <= 0) return null;
  const { columns, contentWidth } = computeGridLayout(measuredWidth, thumbnailSize, gap);
  const target = columns - direction;
  if (target < 1) return null;

  // Sizes in (lower, upper] give `target` columns.
  const upper = (contentWidth + gap) / target - gap;
  const lower = (contentWidth + gap) / (target + 1) - gap;
  const low = Math.max(Math.floor(lower) + 1, min);
  const high = Math.min(Math.floor(upper), max);
  if (low > high) return null;

  const size = Math.min(high, Math.max(low, Math.round((lower + upper) / 2)));
  return computeGridLayout(measuredWidth, size, gap).columns === target ? size : null;
}
