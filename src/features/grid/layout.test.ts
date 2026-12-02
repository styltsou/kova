import { describe, expect, it } from "vitest";
import { computeGridLayout } from "@/features/grid/layout";

describe("computeGridLayout", () => {
  it("fits the requested number of tiles across a desktop viewport", () => {
    // 1280 window minus a 232px sidebar.
    const layout = computeGridLayout(1048, 180);
    expect(layout.columns).toBe(5);
    expect(layout.tileSize).toBe(196);
    expect(layout.tileSize).toBeGreaterThanOrEqual(180);
  });

  it("falls back to a desktop width before the first measurement", () => {
    const layout = computeGridLayout(0, 180);
    expect(layout.columns).toBe(4);
    expect(layout.tileSize).toBe(226);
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
