import { describe, expect, it } from "vitest";

import type { GalleryItem } from "@/features/grid/items";
import {
  MAX_ASPECT,
  MIN_ASPECT,
  computeMasonry,
  masonryMoveVertical,
  visibleHeaders,
  visibleItems,
  type MasonryInput,
} from "@/features/grid/layout/masonry";

function image(name: string, folder?: string): GalleryItem {
  const entry = { path: `/p/${name}`, name, size: 1, modifiedAtMs: 0, kind: "jpeg" as const };
  return folder === undefined ? { kind: "image", entry } : { kind: "image", entry, folder };
}

function folder(name: string): GalleryItem {
  return { kind: "folder", entry: { path: `/p/${name}`, name, imageCount: null } };
}

function layoutOf(
  items: GalleryItem[],
  aspects: (number | undefined)[],
  overrides: Partial<MasonryInput> = {},
) {
  return computeMasonry({
    items,
    aspectOf: (_item, index) => aspects[index],
    columns: 3,
    columnWidth: 100,
    gap: 10,
    grouped: false,
    headerHeight: 30,
    ...overrides,
  });
}

describe("computeMasonry", () => {
  it("lays equal aspects out as a round-robin grid", () => {
    const items = Array.from({ length: 7 }, (_, i) => image(`${i}.jpg`));
    const layout = layoutOf(
      items,
      items.map(() => 1),
    );
    expect(Array.from(layout.column)).toEqual([0, 1, 2, 0, 1, 2, 0]);
    expect(Array.from(layout.left)).toEqual([0, 110, 220, 0, 110, 220, 0]);
    expect(Array.from(layout.top)).toEqual([0, 0, 0, 110, 110, 110, 220]);
    expect(Array.from(layout.height)).toEqual(items.map(() => 100));
    expect(layout.totalHeight).toBe(320);
    expect(layout.headers).toEqual([]);
    expect(layout.columnItems.map((c) => Array.from(c))).toEqual([
      [0, 3, 6],
      [1, 4],
      [2, 5],
    ]);
  });

  it("puts each item in the shortest column, leftmost on ties", () => {
    // Heights: 200 (aspect .5), 100, 50 (aspect 2), then shortest is column 2 (50).
    const items = Array.from({ length: 5 }, (_, i) => image(`${i}.jpg`));
    const layout = layoutOf(items, [0.5, 1, 2, 1, 1]);
    expect(Array.from(layout.column)).toEqual([0, 1, 2, 2, 1]);
    expect(layout.top[3]).toBe(60);
    // Column 1 and 2 tie at 170 after item 3 -> leftmost (1) takes item 4.
    expect(layout.top[4]).toBe(110);
    expect(layout.totalHeight).toBe(Math.max(200, 110 + 100, 60 + 100));
  });

  it("clamps extreme aspects and treats unknown or invalid ones as squares", () => {
    const items = Array.from({ length: 6 }, (_, i) => image(`${i}.jpg`));
    const layout = layoutOf(items, [0.01, 100, undefined, Number.NaN, -2, 0], { columns: 6 });
    expect(layout.height[0]).toBeCloseTo(100 / MIN_ASPECT);
    expect(layout.height[1]).toBeCloseTo(100 / MAX_ASPECT);
    for (let i = 2; i < 6; i += 1) expect(layout.height[i]).toBe(100);
  });

  it("handles no items and a single column", () => {
    const empty = layoutOf([], []);
    expect(empty.totalHeight).toBe(0);
    expect(empty.columnItems).toHaveLength(3);

    const items = [image("a.jpg"), image("b.jpg")];
    const one = layoutOf(items, [1, 1], { columns: 1 });
    expect(Array.from(one.top)).toEqual([0, 110]);
    expect(one.totalHeight).toBe(210);
  });

  it("resets every column to the tallest at a band start and adds headers when grouped", () => {
    const items = [
      image("a1", ""),
      image("a2", ""),
      image("a3", ""),
      image("b1", "sub"),
      image("b2", "sub"),
      image("c1", "sub/deep"),
    ];
    const layout = layoutOf(items, [0.5, 1, 1, 1, 1, 1], { grouped: true });

    expect(layout.headers).toEqual([
      { folder: "", count: 3, firstIndex: 0, top: 0 },
      { folder: "sub", count: 2, firstIndex: 3, top: 250 },
      { folder: "sub/deep", count: 1, firstIndex: 5, top: 400 },
    ]);
    // First band tiles start after the header (30 + gap 10).
    expect(layout.top[0]).toBe(40);
    // Band one's tallest column ends at 40 + 200 + gap 10 -> the next header.
    expect(layout.top[3]).toBe(290);
  });

  it("does not add headers or resets when ungrouped", () => {
    const items = [image("a", ""), image("b", "sub"), image("c", "sub")];
    const layout = layoutOf(items, [0.5, 1, 1]);
    expect(layout.headers).toEqual([]);
    expect(Array.from(layout.top)).toEqual([0, 0, 0]);
  });

  it("starts images on a straight line after folders, without a header", () => {
    const items = [folder("x"), folder("y"), image("a.jpg", ""), image("b.jpg", "")];
    const layout = layoutOf(items, [1, 1, 0.5, 1], { grouped: true, columns: 3 });
    // Folders occupy 100px in columns 0 and 1; the header sits at 110, tiles after it at 150.
    expect(layout.top[2]).toBe(150);
    expect(layout.column[2]).toBe(0);
    expect(layout.top[3]).toBe(150);
    expect(layout.column[3]).toBe(1);
    // The image band is grouped, so it gets a header; the folder band does not.
    expect(layout.headers).toHaveLength(1);
    expect(layout.headers[0]).toMatchObject({ firstIndex: 2, count: 2, top: 110 });
  });

  it("puts folders then images on one straight line when not grouped", () => {
    const items = [folder("x"), image("a.jpg"), image("b.jpg")];
    const layout = layoutOf(items, [1, 0.5, 1]);
    expect(layout.top[0]).toBe(0);
    expect(layout.top[1]).toBe(110);
    expect(layout.top[2]).toBe(110);
    expect(layout.headers).toEqual([]);
  });

  it("computes 200,000 items quickly enough", () => {
    const count = 200_000;
    const items: GalleryItem[] = Array.from({ length: count }, (_, i) =>
      image(`${i}.jpg`, `f${Math.floor(i / 500)}`),
    );
    const start = performance.now();
    const layout = computeMasonry({
      items,
      aspectOf: (_item, index) => 0.5 + (index % 7) * 0.3,
      columns: 6,
      columnWidth: 200,
      gap: 10,
      grouped: true,
      headerHeight: 40,
    });
    visibleItems(layout, 1_000_000, 1_002_000);
    const elapsed = performance.now() - start;
    expect(layout.headers).toHaveLength(400);
    expect(elapsed).toBeLessThan(2_000);
  });
});

describe("visibleItems and visibleHeaders", () => {
  const items = Array.from({ length: 7 }, (_, i) => image(`${i}.jpg`, i < 3 ? "a" : "b"));
  const layout = layoutOf(
    items,
    items.map(() => 1),
    { grouped: true },
  );
  // Header a: 0-30; tiles 40-140. Header b: 150-180; tiles 190-290 and 300-400.

  it("returns items overlapping the range in ascending index order", () => {
    expect(visibleItems(layout, 0, 41)).toEqual([0, 1, 2]);
    expect(visibleItems(layout, 100, 200)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(visibleItems(layout, 0, 400)).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it("treats the range as half open", () => {
    expect(visibleItems(layout, 140, 190)).toEqual([]);
    expect(visibleItems(layout, 139, 190)).toEqual([0, 1, 2]);
    expect(visibleItems(layout, 0, 40)).toEqual([]);
    expect(visibleItems(layout, 290, 400)).toEqual([6]);
    expect(visibleItems(layout, 400, 500)).toEqual([]);
    expect(visibleItems(layout, 50, 50)).toEqual([]);
  });

  it("returns the headers overlapping the range", () => {
    expect(visibleHeaders(layout, 0, 1)).toEqual([0]);
    expect(visibleHeaders(layout, 30, 150)).toEqual([]);
    expect(visibleHeaders(layout, 29, 151)).toEqual([0, 1]);
    expect(visibleHeaders(layout, 179, 1000)).toEqual([1]);
    expect(visibleHeaders(layout, 180, 1000)).toEqual([]);
  });
});

describe("masonryMoveVertical", () => {
  it("moves within a column and stops at its ends", () => {
    const items = Array.from({ length: 7 }, (_, i) => image(`${i}.jpg`));
    const layout = layoutOf(
      items,
      items.map(() => 1),
    );
    expect(masonryMoveVertical(layout, 0, 1)).toBe(3);
    expect(masonryMoveVertical(layout, 3, 1)).toBe(6);
    expect(masonryMoveVertical(layout, 6, 1)).toBe(6);
    expect(masonryMoveVertical(layout, 6, -1)).toBe(3);
    expect(masonryMoveVertical(layout, 0, -1)).toBe(0);
    expect(masonryMoveVertical(layout, 5, 1)).toBe(5);
  });

  it("crosses bands inside the same column", () => {
    const items = [folder("x"), folder("y"), folder("z"), image("a.jpg"), image("b.jpg")];
    const layout = layoutOf(items, [1, 1, 1, 1, 1], { columns: 3 });
    // Folders in columns 0-2, then images restart at column 0 and 1.
    expect(masonryMoveVertical(layout, 0, 1)).toBe(3);
    expect(masonryMoveVertical(layout, 3, -1)).toBe(0);
    expect(masonryMoveVertical(layout, 1, 1)).toBe(4);
    expect(masonryMoveVertical(layout, 2, 1)).toBe(2);
  });
});

describe("masonry with videos", () => {
  it("gives a video the height of its metadata display size", () => {
    const video: GalleryItem = {
      kind: "image",
      entry: { path: "/p/clip.mp4", name: "clip.mp4", size: 1, modifiedAtMs: 0, kind: "mp4" },
    };
    const metadata = new Map([["/p/clip.mp4", { width: 1080, height: 1920 }]]);
    // The same rule GalleryView uses: width / height from the metadata, kind does not matter.
    const layout = computeMasonry({
      items: [video, image("a.jpg")],
      aspectOf: (item) => {
        if (item.kind !== "image") return undefined;
        const meta = metadata.get(item.entry.path);
        return meta ? meta.width / meta.height : undefined;
      },
      columns: 2,
      columnWidth: 108,
      gap: 10,
      grouped: false,
      headerHeight: 30,
    });
    expect(layout.height[0]).toBeCloseTo(192);
    expect(layout.height[1]).toBe(108);
  });
});
