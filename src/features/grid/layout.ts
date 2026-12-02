export const GRID_GAP = 8;
/**
 * Space between the grid and the title bar, sidebar and window edge. Matches the sidebar's inner
 * gutter (10px), so a tile column lines up with the sidebar rows.
 */
export const GRID_PADDING = 10;
/**
 * The scroll container's reserved scrollbar gutter (see `.folio-scrollbar`) is the grid's right
 * inset, so the tiles end 10px from the window edge exactly like they start 10px from the sidebar.
 */
export const GRID_RIGHT_PADDING = 0;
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
 * paint never collapses into a single column. `padding` is the left inset; the gallery leaves
 * the right edge to the scrollbar gutter (`rightPadding` 0) so both insets are 10px.
 */
export function computeGridLayout(
  measuredWidth: number,
  thumbnailSize: number,
  gap = GRID_GAP,
  padding = GRID_PADDING,
  rightPadding = GRID_RIGHT_PADDING,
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
