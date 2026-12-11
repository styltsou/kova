import type { GalleryItem } from "@/features/grid/items";

/** Width/height limits: a taller or wider photo is cropped to this shape. */
export const MIN_ASPECT = 0.4;
export const MAX_ASPECT = 2.5;

export interface MasonryInput {
  items: GalleryItem[];
  /** Width / height of the item, or undefined if not known yet (laid out as a square). */
  aspectOf: (item: GalleryItem, index: number) => number | undefined;
  columns: number;
  columnWidth: number;
  gap: number;
  grouped: boolean;
  headerHeight: number;
}

export interface MasonryHeader {
  folder: string;
  count: number;
  firstIndex: number;
  top: number;
}

export interface MasonryLayout {
  /** Per item, in px relative to the grid's content box. Every item is columnWidth wide. */
  left: Float64Array;
  top: Float64Array;
  height: Float64Array;
  column: Int32Array;
  /** In top order. */
  headers: MasonryHeader[];
  /** Item indices of each column, in top order. */
  columnItems: Int32Array[];
  /** No trailing gap. */
  totalHeight: number;
  /** Height of every header; lets visibleHeaders know where a header ends. */
  headerHeight: number;
}

function folderOf(item: GalleryItem): string {
  return item.kind === "image" ? (item.folder ?? "") : "";
}

function clampedAspect(aspect: number | undefined): number {
  if (aspect === undefined || !Number.isFinite(aspect) || aspect <= 0) return 1;
  return Math.min(MAX_ASPECT, Math.max(MIN_ASPECT, aspect));
}

export function computeMasonry(input: MasonryInput): MasonryLayout {
  const { items, aspectOf, grouped, columnWidth, gap, headerHeight } = input;
  const columns = Math.max(1, Math.floor(input.columns));
  const count = items.length;

  const left = new Float64Array(count);
  const top = new Float64Array(count);
  const height = new Float64Array(count);
  const column = new Int32Array(count);
  const headers: MasonryHeader[] = [];

  // Where the next item of each column goes (the bottom of its last item plus the gap).
  const next = new Float64Array(columns);
  const perColumn = new Int32Array(columns);

  let bandItems = 0;
  let bandHeader: MasonryHeader | undefined;

  for (let i = 0; i < count; i += 1) {
    const item = items[i] as GalleryItem;
    const previous = i > 0 ? (items[i - 1] as GalleryItem) : undefined;
    const startsBand =
      previous === undefined ||
      previous.kind !== item.kind ||
      (grouped && item.kind === "image" && folderOf(item) !== folderOf(previous));

    if (startsBand) {
      if (bandHeader) bandHeader.count = bandItems;
      bandHeader = undefined;
      bandItems = 0;

      let line = 0;
      for (let c = 0; c < columns; c += 1) line = Math.max(line, next[c] as number);
      if (grouped && item.kind === "image") {
        bandHeader = { folder: folderOf(item), count: 0, firstIndex: i, top: line };
        headers.push(bandHeader);
        line += headerHeight + gap;
      }
      next.fill(line);
    }

    let target = 0;
    let best = next[0] as number;
    for (let c = 1; c < columns; c += 1) {
      const value = next[c] as number;
      if (value < best) {
        best = value;
        target = c;
      }
    }

    const h = columnWidth / clampedAspect(aspectOf(item, i));
    left[i] = target * (columnWidth + gap);
    top[i] = best;
    height[i] = h;
    column[i] = target;
    next[target] = best + h + gap;
    perColumn[target] = (perColumn[target] as number) + 1;
    bandItems += 1;
  }
  if (bandHeader) bandHeader.count = bandItems;

  const columnItems: Int32Array[] = [];
  for (let c = 0; c < columns; c += 1) columnItems.push(new Int32Array(perColumn[c] as number));
  perColumn.fill(0);
  for (let i = 0; i < count; i += 1) {
    const c = column[i] as number;
    (columnItems[c] as Int32Array)[perColumn[c] as number] = i;
    perColumn[c] = (perColumn[c] as number) + 1;
  }

  let totalHeight = 0;
  if (count > 0) {
    for (let c = 0; c < columns; c += 1) totalHeight = Math.max(totalHeight, next[c] as number);
    totalHeight -= gap;
  }

  return { left, top, height, column, headers, columnItems, totalHeight, headerHeight };
}

/** Item indices overlapping [from, to) px, ascending by index. */
export function visibleItems(layout: MasonryLayout, from: number, to: number): number[] {
  const result: number[] = [];
  if (!(to > from)) return result;

  for (const indices of layout.columnItems) {
    // First item whose bottom is below `from`; bottoms ascend within a column.
    let lo = 0;
    let hi = indices.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const index = indices[mid] as number;
      if ((layout.top[index] as number) + (layout.height[index] as number) > from) hi = mid;
      else lo = mid + 1;
    }
    for (let at = lo; at < indices.length; at += 1) {
      const index = indices[at] as number;
      if ((layout.top[index] as number) >= to) break;
      result.push(index);
    }
  }

  return result.sort((a, b) => a - b);
}

/** Indices into layout.headers overlapping [from, to). */
export function visibleHeaders(layout: MasonryLayout, from: number, to: number): number[] {
  const result: number[] = [];
  if (!(to > from)) return result;

  const { headers, headerHeight } = layout;
  let lo = 0;
  let hi = headers.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((headers[mid] as MasonryHeader).top + headerHeight > from) hi = mid;
    else lo = mid + 1;
  }
  for (let at = lo; at < headers.length; at += 1) {
    if ((headers[at] as MasonryHeader).top >= to) break;
    result.push(at);
  }
  return result;
}

/** The next (delta 1) or previous (delta -1) item in the same column; `index` itself at an end. */
export function masonryMoveVertical(layout: MasonryLayout, index: number, delta: 1 | -1): number {
  const c = layout.column[index];
  if (c === undefined) return index;
  const indices = layout.columnItems[c] as Int32Array;
  const y = layout.top[index] as number;

  let lo = 0;
  let hi = indices.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((layout.top[indices[mid] as number] as number) < y) lo = mid + 1;
    else hi = mid;
  }
  const neighbour = indices[lo + delta];
  return neighbour === undefined ? index : neighbour;
}
