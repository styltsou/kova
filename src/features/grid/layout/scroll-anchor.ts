import { itemPath, type GalleryItem } from "@/features/grid/items";
import { GRID_GAP, GRID_PADDING, SECTION_HEADER_HEIGHT } from "@/features/grid/layout/layout";
import type { GridRow } from "@/features/grid/layout/rows";

/** What is needed to find where a photo was drawn. */
export interface GridSnapshot {
  key: string;
  items: GalleryItem[];
  rows: GridRow[];
  rowOfIndex: Int32Array;
  rowStride: number;
}

/** The same number of items in a different order. */
export function isReorder(before: GalleryItem[], after: GalleryItem[]): boolean {
  if (before === after || before.length !== after.length) return false;
  return before.some((item, index) => item.entry.path !== after[index]?.entry.path);
}

function indexByPathOf(items: GalleryItem[], path: string): number {
  return items.findIndex((item) => itemPath(item) === path);
}

/** Distance from the top of the scrolled content to the row holding item `index`. */
export function tileTop(grid: GridSnapshot, index: number): number {
  let top = GRID_PADDING;
  const target = grid.rowOfIndex[index] ?? 0;
  for (let row = 0; row < target; row += 1) {
    top += grid.rows[row]?.kind === "header" ? SECTION_HEADER_HEIGHT : grid.rowStride;
  }
  return top;
}

/** The photo to hold still, and how far below the top of the view it is. */
export function findAnchor(
  grid: GridSnapshot,
  focusedPath: string | null,
  scrollTop: number,
  height: number,
): { path: string; offset: number } | null {
  const at = (index: number) => {
    const item = grid.items[index];
    return item ? { path: itemPath(item), offset: tileTop(grid, index) - scrollTop } : null;
  };

  if (focusedPath) {
    const focused = at(indexByPathOf(grid.items, focusedPath));
    if (focused && focused.offset + grid.rowStride > 0 && focused.offset < height) return focused;
  }

  let top = GRID_PADDING;
  for (const row of grid.rows) {
    const rowHeight = row.kind === "header" ? SECTION_HEADER_HEIGHT : grid.rowStride;
    // The first tile row that still shows more than its trailing gap.
    if (row.kind === "tiles" && top + rowHeight - GRID_GAP > scrollTop) return at(row.start);
    top += rowHeight;
  }
  return null;
}
