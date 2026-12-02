import type { GalleryItem } from "@/features/grid/items";

export type GridRow =
  /** Starts a folder section; `firstIndex` is the item index of its first photo. */
  | { kind: "header"; folder: string; count: number; firstIndex: number }
  /** One row of tiles: items `start` up to, but not including, `end`. */
  | { kind: "tiles"; start: number; end: number };

export interface GridRows {
  rows: GridRow[];
  /** Item index to the index of the tile row that holds it. */
  rowOfIndex: Int32Array;
}

function folderOf(item: GalleryItem | undefined): string {
  return item?.kind === "image" ? (item.folder ?? "") : "";
}

/**
 * Lay items out as rows. Grouped, each run of photos from one folder is a section: a header, then
 * tile rows of its own. Items must already be ordered by folder.
 */
export function buildRows(items: GalleryItem[], columns: number, grouped: boolean): GridRows {
  const rows: GridRow[] = [];
  const rowOfIndex = new Int32Array(items.length);
  const width = Math.max(1, columns);

  let sectionStart = 0;
  while (sectionStart < items.length) {
    let sectionEnd = items.length;
    if (grouped) {
      const folder = folderOf(items[sectionStart]);
      sectionEnd = sectionStart + 1;
      while (sectionEnd < items.length && folderOf(items[sectionEnd]) === folder) sectionEnd += 1;
      rows.push({
        kind: "header",
        folder,
        count: sectionEnd - sectionStart,
        firstIndex: sectionStart,
      });
    }
    for (let start = sectionStart; start < sectionEnd; start += width) {
      const end = Math.min(sectionEnd, start + width);
      rowOfIndex.fill(rows.length, start, end);
      rows.push({ kind: "tiles", start, end });
    }
    sectionStart = sectionEnd;
  }

  return { rows, rowOfIndex };
}

/**
 * The item `delta` tile rows below (negative: above) `index`, keeping its column or taking the
 * last tile of a shorter row. Headers are skipped; past either end the move stops.
 */
export function moveVertical(
  rows: GridRow[],
  rowOfIndex: Int32Array,
  index: number,
  delta: number,
): number {
  const from = rowOfIndex[index];
  const origin = from === undefined ? undefined : rows[from];
  if (from === undefined || origin?.kind !== "tiles") return index;

  const column = index - origin.start;
  const step = Math.sign(delta);
  let remaining = Math.abs(delta);
  let target = origin;
  for (let at = from + step; remaining > 0 && at >= 0 && at < rows.length; at += step) {
    const row = rows[at];
    if (row?.kind !== "tiles") continue;
    target = row;
    remaining -= 1;
  }

  return Math.min(target.start + column, target.end - 1);
}
