import { describe, expect, it } from "vitest";
import {
  computeGridLayout,
  gridRightPadding,
  steppedThumbnailSize,
} from "@/features/grid/layout/layout";

describe("computeGridLayout", () => {
  it("fits the requested number of tiles across a desktop viewport", () => {
    // 1280 window minus the sidebar, measured without the scrollbar gutter.
    const layout = computeGridLayout(1048, 180);
    expect(layout.contentWidth).toBe(1038);
    expect(layout.columns).toBe(5);
    expect(layout.tileSize).toBe(201);
    expect(layout.tileSize).toBeGreaterThanOrEqual(180);
  });

  it("falls back to a desktop width before the first measurement", () => {
    const layout = computeGridLayout(0, 180);
    expect(layout.columns).toBe(5);
    expect(layout.tileSize).toBe(183);
  });

  it("keeps one column in a narrow window instead of overflowing", () => {
    const layout = computeGridLayout(300, 400);
    expect(layout.columns).toBe(1);
    expect(layout.tileSize).toBe(400);
  });

  it("shows fewer, larger columns as the thumbnail size grows", () => {
    const small = computeGridLayout(1200, 140);
    const large = computeGridLayout(1200, 360);
    expect(small.columns).toBeGreaterThan(large.columns);
    expect(large.tileSize).toBeGreaterThan(small.tileSize);
  });

  it("never returns a tile smaller than the minimum", () => {
    const layout = computeGridLayout(70, 96);
    expect(layout.tileSize).toBe(96);
    expect(layout.columns).toBe(1);
  });
});

describe("steppedThumbnailSize", () => {
  const MIN = 96;
  const MAX = 400;
  const columnsAt = (width: number, size: number) => computeGridLayout(width, size).columns;

  it("changes the grid by exactly one column on every step, both ways, at any width", () => {
    for (const width of [640, 1048, 1366, 1918, 2550]) {
      for (const direction of [1, -1] as const) {
        let size = 180;
        let columns = columnsAt(width, size);
        let steps = 0;
        for (;;) {
          const next = steppedThumbnailSize(width, size, direction, MIN, MAX);
          if (next === null) break;
          expect(next).toBeGreaterThanOrEqual(MIN);
          expect(next).toBeLessThanOrEqual(MAX);
          expect(columnsAt(width, next)).toBe(columns - direction);
          size = next;
          columns -= direction;
          steps += 1;
          expect(steps).toBeLessThan(100);
        }
        // It stops only where no further column count fits the size range.
        const beyond = columns - direction;
        const reachable = Array.from({ length: MAX - MIN + 1 }, (_, i) => MIN + i).some(
          (candidate) => beyond >= 1 && columnsAt(width, candidate) === beyond,
        );
        expect(reachable).toBe(false);
      }
    }
  });

  it("lands in the middle of a column count's sizes, so a small resize keeps the count", () => {
    const width = 1366;
    const size = steppedThumbnailSize(width, 180, 1, MIN, MAX);
    expect(size).not.toBeNull();
    const columns = columnsAt(width, size as number);
    expect(columnsAt(width - 20, size as number)).toBe(columns);
    expect(columnsAt(width + 20, size as number)).toBe(columns);
  });

  it("has no step before the grid is measured", () => {
    expect(steppedThumbnailSize(0, 180, 1, MIN, MAX)).toBeNull();
  });
});

describe("gridRightPadding", () => {
  it("makes the right inset 10px with or without a scrollbar", () => {
    // No scrollbar (a folder that fits; WebKitGTK reserves no gutter): all padding.
    expect(gridRightPadding(0)).toBe(10);
    // The 10px classic scrollbar is the whole inset.
    expect(gridRightPadding(10)).toBe(0);
    // A thinner one leaves the rest to padding; a wider one never makes it negative.
    expect(gridRightPadding(6)).toBe(4);
    expect(gridRightPadding(15)).toBe(0);
  });
});
