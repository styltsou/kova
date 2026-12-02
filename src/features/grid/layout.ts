export const GRID_GAP = 8;
/** Space between the grid and the title bar, sidebar and window edge, the same on every side. */
export const GRID_PADDING = 16;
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
 * `measuredWidth` is the scroll viewport width including horizontal padding. A zero
 * measurement (first render, jsdom) falls back to a sensible desktop width so the first
 * paint never collapses into a single column.
 */
export function computeGridLayout(
  measuredWidth: number,
  thumbnailSize: number,
  gap = GRID_GAP,
  padding = GRID_PADDING,
): GridLayout {
  const available = Math.max(measuredWidth || FALLBACK_WIDTH, thumbnailSize + padding * 2);
  const contentWidth = available - padding * 2;
  const columns = Math.max(1, Math.floor((contentWidth + gap) / (thumbnailSize + gap)));
  const tileSize = Math.max(
    MIN_TILE_SIZE,
    Math.floor((contentWidth - gap * (columns - 1)) / columns),
  );

  return { columns, tileSize, contentWidth };
}
