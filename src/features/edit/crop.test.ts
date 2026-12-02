import { describe, expect, it } from "vitest";
import {
  FULL,
  MIN_CROP_PIXELS,
  applyRatio,
  clampRect,
  dragHandle,
  isFull,
  moveRect,
  nudgeRect,
  presetRatio,
  rectForRatio,
  toPixels,
  transformRect,
  type Handle,
  type ImageOp,
  type Rect,
} from "@/features/edit/crop";
import {
  IDENTITY,
  flippedHorizontally,
  flippedVertically,
  rotatedCcw,
  rotatedCw,
} from "@/features/edit/transform";

const close = (left: number, right: number) => expect(left).toBeCloseTo(right, 9);

function expectRect(actual: Rect, expected: Rect) {
  close(actual.x, expected.x);
  close(actual.y, expected.y);
  close(actual.w, expected.w);
  close(actual.h, expected.h);
}

describe("crop pixel bounds (same cases as gallery-core::edit)", () => {
  it("rounds each edge to the nearest pixel, halves away from zero", () => {
    expect(toPixels({ x: 0.25, y: 0.25, w: 0.5, h: 0.5 }, 10, 10)).toEqual({
      x: 3,
      y: 3,
      width: 5,
      height: 5,
    });
  });

  it("covers the same known cases as the Rust tests", () => {
    const cases: Array<
      [Rect, [number, number], { x: number; y: number; width: number; height: number }]
    > = [
      [{ x: 0, y: 0, w: 1, h: 1 }, [4000, 3000], { x: 0, y: 0, width: 4000, height: 3000 }],
      [{ x: 0.5, y: 0, w: 0.5, h: 1 }, [101, 50], { x: 51, y: 0, width: 50, height: 50 }],
      [
        { x: 0.1, y: 0.2, w: 0.3, h: 0.4 },
        [1000, 500],
        { x: 100, y: 100, width: 300, height: 200 },
      ],
      [{ x: 0, y: 0, w: 0.34, h: 0.34 }, [100, 100], { x: 0, y: 0, width: 34, height: 34 }],
      [
        { x: 0.999, y: 0.999, w: 0.001, h: 0.001 },
        [1000, 1000],
        { x: 999, y: 999, width: 1, height: 1 },
      ],
    ];
    for (const [rect, [width, height], expected] of cases) {
      expect(toPixels(rect, width, height)).toEqual(expected);
    }
  });

  it("adjacent crops tile the image exactly", () => {
    for (const width of [7, 100, 101, 4001]) {
      const left = toPixels({ x: 0, y: 0, w: 1 / 3, h: 1 }, width, 10);
      const right = toPixels({ x: 1 / 3, y: 0, w: 2 / 3, h: 1 }, width, 10);
      expect(left && right && left.x + left.width === right.x).toBe(true);
      expect(right && right.x + right.width).toBe(width);
    }
  });

  it("a crop that rounds to zero pixels is refused, not widened", () => {
    expect(toPixels({ x: 0.5, y: 0.5, w: 0.0004, h: 0.0004 }, 1000, 1000)).toBeNull();
    expect(toPixels({ x: 0.5, y: 0.5, w: 0.0004, h: 0.0004 }, 20_000, 20_000)).not.toBeNull();
  });

  it("a crop that selects every pixel counts as no crop", () => {
    expect(isFull(FULL, 640, 480)).toBe(true);
    expect(isFull({ x: 0, y: 0, w: 0.9999, h: 1 }, 640, 480)).toBe(true);
    expect(isFull({ x: 0, y: 0, w: 0.5, h: 1 }, 640, 480)).toBe(false);
  });
});

describe("moving and clamping", () => {
  it("keeps a moved crop inside the image", () => {
    expectRect(moveRect({ x: 0.2, y: 0.2, w: 0.5, h: 0.5 }, 1, 1), {
      x: 0.5,
      y: 0.5,
      w: 0.5,
      h: 0.5,
    });
    expectRect(moveRect({ x: 0.2, y: 0.2, w: 0.5, h: 0.5 }, -1, -1), {
      x: 0,
      y: 0,
      w: 0.5,
      h: 0.5,
    });
  });

  it("nudges by whole pixels", () => {
    const moved = nudgeRect({ x: 0.1, y: 0.1, w: 0.5, h: 0.5 }, 10, -5, 1000, 500);
    close(moved.x, 0.11);
    close(moved.y, 0.09);
  });

  it("clamps a rectangle that sticks out", () => {
    expectRect(clampRect({ x: -0.2, y: 0.8, w: 0.5, h: 0.5 }), { x: 0, y: 0.5, w: 0.5, h: 0.5 });
  });
});

describe("a crop follows the image when it is rotated or flipped", () => {
  const rect: Rect = { x: 0.1, y: 0.2, w: 0.3, h: 0.5 };
  const ops: ImageOp[] = ["rotateCw", "rotateCcw", "flipH", "flipV"];

  it("four rotations and two flips return the original rectangle", () => {
    let current = rect;
    for (let i = 0; i < 4; i += 1) current = transformRect(current, "rotateCw");
    expectRect(current, rect);
    expectRect(transformRect(transformRect(rect, "flipH"), "flipH"), rect);
    expectRect(transformRect(transformRect(rect, "flipV"), "flipV"), rect);
    expectRect(transformRect(transformRect(rect, "rotateCw"), "rotateCcw"), rect);
  });

  it("agrees with the matrices: each corner lands where the transform sends it", () => {
    const matrices = {
      rotateCw: rotatedCw(IDENTITY),
      rotateCcw: rotatedCcw(IDENTITY),
      flipH: flippedHorizontally(IDENTITY),
      flipV: flippedVertically(IDENTITY),
    };
    for (const op of ops) {
      const m = matrices[op];
      // Map a point of the unit square through the matrix about the centre.
      const map = (x: number, y: number) => {
        const cx = x - 0.5;
        const cy = y - 0.5;
        return { x: m.a * cx + m.b * cy + 0.5, y: m.c * cx + m.d * cy + 0.5 };
      };
      const corners = [
        map(rect.x, rect.y),
        map(rect.x + rect.w, rect.y),
        map(rect.x, rect.y + rect.h),
        map(rect.x + rect.w, rect.y + rect.h),
      ];
      const expected: Rect = {
        x: Math.min(...corners.map((c) => c.x)),
        y: Math.min(...corners.map((c) => c.y)),
        w: Math.max(...corners.map((c) => c.x)) - Math.min(...corners.map((c) => c.x)),
        h: Math.max(...corners.map((c) => c.y)) - Math.min(...corners.map((c) => c.y)),
      };
      expectRect(transformRect(rect, op), expected);
    }
  });
});

describe("aspect ratios", () => {
  it("presets are landscape for a wide image and portrait for a tall one", () => {
    expect(presetRatio("free", 100, 50)).toBeNull();
    expect(presetRatio("1:1", 100, 50)).toBe(1);
    expect(presetRatio("3:2", 300, 200)).toBeCloseTo(1.5);
    expect(presetRatio("3:2", 200, 300)).toBeCloseTo(2 / 3);
    expect(presetRatio("original", 400, 300)).toBeCloseTo(4 / 3);
  });

  it("builds the largest centred rectangle with the requested pixel ratio", () => {
    const rect = rectForRatio(1, 400, 200);
    const pixels = toPixels(rect, 400, 200);
    expect(pixels?.width).toBe(pixels?.height);
    expect(pixels?.height).toBe(200);
    close(rect.x + rect.w / 2, 0.5);

    const wide = toPixels(rectForRatio(16 / 9, 300, 600), 300, 600);
    expect(wide && Math.abs(wide.width / wide.height - 16 / 9) < 0.02).toBe(true);
  });

  it("re-shapes an existing crop around its centre", () => {
    const start: Rect = { x: 0.2, y: 0.2, w: 0.4, h: 0.4 };
    const next = applyRatio(start, 2, 1000, 1000);
    const pixels = toPixels(next, 1000, 1000);
    expect(pixels && Math.abs(pixels.width / pixels.height - 2) < 0.02).toBe(true);
    close(next.x + next.w / 2, 0.4);
    close(next.y + next.h / 2, 0.4);
  });
});

describe("dragging handles", () => {
  const start: Rect = { x: 0.25, y: 0.25, w: 0.5, h: 0.5 };
  const [W, H] = [1000, 800];

  it("free resize moves only the dragged edges", () => {
    expectRect(dragHandle(start, "e", 0.1, 0.3, null, W, H), { x: 0.25, y: 0.25, w: 0.6, h: 0.5 });
    expectRect(dragHandle(start, "n", 0.3, -0.1, null, W, H), { x: 0.25, y: 0.15, w: 0.5, h: 0.6 });
    expectRect(dragHandle(start, "se", 0.1, 0.1, null, W, H), { x: 0.25, y: 0.25, w: 0.6, h: 0.6 });
    expectRect(dragHandle(start, "nw", -0.1, -0.1, null, W, H), {
      x: 0.15,
      y: 0.15,
      w: 0.6,
      h: 0.6,
    });
  });

  it("never leaves the image and never shrinks below the minimum", () => {
    const out = dragHandle(start, "se", 5, 5, null, W, H);
    expect(out.x + out.w).toBeLessThanOrEqual(1 + 1e-9);
    expect(out.y + out.h).toBeLessThanOrEqual(1 + 1e-9);

    const tiny = dragHandle(start, "e", -5, 0, null, W, H);
    expect(tiny.w * W).toBeGreaterThanOrEqual(MIN_CROP_PIXELS - 1e-9);
  });

  it("holds the pixel aspect ratio on every handle", () => {
    const handles: Handle[] = ["n", "s", "e", "w", "ne", "nw", "se", "sw"];
    for (const ratio of [1, 4 / 3, 3 / 2, 16 / 9, 2 / 3]) {
      const locked = rectForRatio(ratio, W, H, undefined, 0.5);
      for (const handle of handles) {
        for (const [dx, dy] of [
          [0.07, 0.03],
          [-0.05, 0.09],
          [0.2, -0.2],
          [-0.4, 0.4],
        ] as const) {
          const out = dragHandle(locked, handle, dx, dy, ratio, W, H);
          const pixelRatio = (out.w * W) / (out.h * H);
          expect(Math.abs(pixelRatio - ratio)).toBeLessThan(0.0001);
          expect(out.x).toBeGreaterThanOrEqual(-1e-9);
          expect(out.y).toBeGreaterThanOrEqual(-1e-9);
          expect(out.x + out.w).toBeLessThanOrEqual(1 + 1e-9);
          expect(out.y + out.h).toBeLessThanOrEqual(1 + 1e-9);
        }
      }
    }
  });

  it("a locked corner drag keeps the opposite corner fixed", () => {
    const out = dragHandle(start, "se", 0.1, 0.02, 1, 1000, 1000);
    close(out.x, 0.25);
    close(out.y, 0.25);
    expect(out.w).toBeGreaterThan(0.5);
  });
});
