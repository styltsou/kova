import { describe, expect, it } from "vitest";
import type { GalleryItem } from "@/features/grid/items";
import { GRID_GAP, GRID_PADDING, SECTION_HEADER_HEIGHT } from "@/features/grid/layout/layout";
import { buildRows } from "@/features/grid/layout/rows";
import {
  findAnchor,
  isReorder,
  tileTop,
  type GridSnapshot,
} from "@/features/grid/layout/scroll-anchor";

function snapshot(grouped = false): GridSnapshot {
  const items: GalleryItem[] = Array.from({ length: 6 }, (_, index) => ({
    kind: "image",
    folder: index < 3 ? "a" : "b",
    entry: {
      path: `/photos/${index}.jpg`,
      name: `${index}.jpg`,
      size: 1,
      modifiedAtMs: 1,
      kind: "jpeg",
    },
  }));
  return {
    key: "/photos",
    items,
    ...buildRows(items, 2, grouped),
    rowStride: 100 + GRID_GAP,
  };
}

describe("scroll anchor geometry", () => {
  it("counts padding, tile rows and section headers", () => {
    const plain = snapshot();
    expect(tileTop(plain, 0)).toBe(GRID_PADDING);
    expect(tileTop(plain, 1)).toBe(GRID_PADDING);
    expect(tileTop(plain, 4)).toBe(GRID_PADDING + 2 * plain.rowStride);

    const grouped = snapshot(true);
    expect(tileTop(grouped, 0)).toBe(GRID_PADDING + SECTION_HEADER_HEIGHT);
    expect(tileTop(grouped, 3)).toBe(
      GRID_PADDING + 2 * SECTION_HEADER_HEIGHT + 2 * grouped.rowStride,
    );
  });

  it("prefers an on-screen focused photo, preserving its viewport offset", () => {
    const grid = snapshot();
    expect(findAnchor(grid, "/photos/3.jpg", 40, 200)).toEqual({
      path: "/photos/3.jpg",
      offset: tileTop(grid, 3) - 40,
    });
  });

  it.each(["/photos/missing.jpg", "/photos/5.jpg", null])(
    "falls back to the first visible tile when focus is %s",
    (focused) => {
      const grid = snapshot();
      expect(findAnchor(grid, focused, 0, 100)).toEqual({
        path: "/photos/0.jpg",
        offset: GRID_PADDING,
      });
    },
  );

  it("ignores focus in a row entirely above the viewport", () => {
    const grid = snapshot();
    const scrollTop = GRID_PADDING + grid.rowStride;
    expect(findAnchor(grid, "/photos/0.jpg", scrollTop, 100)).toEqual({
      path: "/photos/2.jpg",
      offset: 0,
    });
  });

  it("skips a row showing only its trailing gap", () => {
    const grid = snapshot();
    const scrollTop = GRID_PADDING + grid.rowStride - GRID_GAP;
    expect(findAnchor(grid, null, scrollTop, 100)).toEqual({
      path: "/photos/2.jpg",
      offset: GRID_GAP,
    });
  });

  it("skips section headers when choosing the fallback anchor", () => {
    const grid = snapshot(true);
    const scrollTop = tileTop(grid, 3) - SECTION_HEADER_HEIGHT;
    expect(findAnchor(grid, null, scrollTop, 100)).toEqual({
      path: "/photos/3.jpg",
      offset: SECTION_HEADER_HEIGHT,
    });
  });

  it("has no anchor for an empty grid or beyond the last row", () => {
    const grid = snapshot();
    expect(findAnchor(grid, null, 10_000, 100)).toBeNull();
    expect(findAnchor({ ...grid, items: [], ...buildRows([], 2, false) }, null, 0, 100)).toBeNull();
  });
});

describe("reorder detection", () => {
  it("ignores identical order and item count changes", () => {
    const { items } = snapshot();
    expect(isReorder(items, items)).toBe(false);
    expect(isReorder(items, [...items])).toBe(false);
    expect(isReorder(items, items.slice(1))).toBe(false);
    expect(isReorder([], [])).toBe(false);
  });

  it("detects changed path order at the same item count", () => {
    const { items } = snapshot();
    expect(isReorder(items, [...items].reverse())).toBe(true);
  });
});
