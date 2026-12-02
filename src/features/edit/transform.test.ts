import { describe, expect, it } from "vitest";
import {
  IDENTITY,
  cssTransform,
  decompose,
  equals,
  flippedHorizontally,
  flippedVertically,
  fromParts,
  isIdentity,
  rotatedCcw,
  rotatedCw,
  swapsAxes,
  compose,
  visualSize,
  type Transform,
} from "@/features/edit/transform";

function allElements(): Transform[] {
  const seen: Transform[] = [IDENTITY];
  const frontier: Transform[] = [IDENTITY];
  while (frontier.length > 0) {
    const current = frontier.pop() as Transform;
    for (const next of [
      rotatedCw(current),
      rotatedCcw(current),
      flippedHorizontally(current),
      flippedVertically(current),
    ]) {
      if (!seen.some((known) => equals(known, next))) {
        seen.push(next);
        frontier.push(next);
      }
    }
  }
  return seen;
}

describe("edit transform algebra (mirrors gallery-core)", () => {
  it("the four operations generate exactly eight transforms", () => {
    expect(allElements()).toHaveLength(8);
  });

  it("four rotations are the identity, and opposite rotations cancel", () => {
    let t = IDENTITY;
    for (let i = 0; i < 4; i += 1) t = rotatedCw(t);
    expect(isIdentity(t)).toBe(true);
    for (const element of allElements()) {
      expect(equals(rotatedCcw(rotatedCw(element)), element)).toBe(true);
    }
  });

  it("flipping twice is the identity, and both flips are a half turn", () => {
    for (const element of allElements()) {
      expect(equals(flippedHorizontally(flippedHorizontally(element)), element)).toBe(true);
      expect(equals(flippedVertically(flippedVertically(element)), element)).toBe(true);
    }
    expect(
      equals(flippedVertically(flippedHorizontally(IDENTITY)), rotatedCw(rotatedCw(IDENTITY))),
    ).toBe(true);
  });

  it("a flip reverses the direction of later rotations", () => {
    expect(
      equals(rotatedCw(flippedHorizontally(IDENTITY)), flippedHorizontally(rotatedCcw(IDENTITY))),
    ).toBe(true);
    expect(
      equals(rotatedCw(flippedHorizontally(IDENTITY)), flippedHorizontally(rotatedCw(IDENTITY))),
    ).toBe(false);
  });

  it("composition is associative", () => {
    const elements = allElements();
    for (const a of elements) {
      for (const b of elements) {
        for (const c of elements) {
          expect(equals(compose(compose(a, b), c), compose(a, compose(b, c)))).toBe(true);
        }
      }
    }
  });

  it("decompose and fromParts round-trip for every element", () => {
    for (const element of allElements()) {
      const { quarterTurns, mirrored } = decompose(element);
      expect(quarterTurns).toBeGreaterThanOrEqual(0);
      expect(quarterTurns).toBeLessThan(4);
      expect(equals(fromParts(quarterTurns, mirrored), element)).toBe(true);
    }
  });

  it("uses the same matrices as the Rust side for the parts that cross the IPC boundary", () => {
    // Pinned values from `Transform::from_parts` in gallery-core::edit.
    expect(fromParts(0, false)).toEqual({ a: 1, b: 0, c: 0, d: 1 });
    expect(fromParts(1, false)).toEqual({ a: 0, b: -1, c: 1, d: 0 });
    expect(fromParts(2, false)).toEqual({ a: -1, b: 0, c: 0, d: -1 });
    expect(fromParts(0, true)).toEqual({ a: -1, b: 0, c: 0, d: 1 });
    expect(fromParts(1, true)).toEqual({ a: 0, b: -1, c: -1, d: 0 });
  });

  it("swaps width and height only for odd quarter turns", () => {
    expect(visualSize(IDENTITY, 30, 20)).toEqual({ width: 30, height: 20 });
    expect(visualSize(rotatedCw(IDENTITY), 30, 20)).toEqual({ width: 20, height: 30 });
    expect(swapsAxes(rotatedCw(rotatedCw(IDENTITY)))).toBe(false);
    expect(visualSize(flippedVertically(IDENTITY), 30, 20)).toEqual({ width: 30, height: 20 });
  });

  it("the CSS used for preview describes the same matrix as the algebra", () => {
    // Evaluate `rotate(θ) scaleX(±1)` as a matrix and compare with the transform itself.
    const asMatrix = (css: string) => {
      const rotate = /rotate\((\d+)deg\)/.exec(css);
      const mirrored = css.includes("scaleX(-1)");
      const angle = ((rotate ? Number(rotate[1]) : 0) * Math.PI) / 180;
      const cos = Math.round(Math.cos(angle));
      const sin = Math.round(Math.sin(angle));
      // CSS rotate(θ) in a y-down space is [[cos, -sin], [sin, cos]]; scaleX(-1) acts first.
      const scale = mirrored ? -1 : 1;
      return { a: cos * scale || 0, b: -sin || 0, c: sin * scale || 0, d: cos || 0 };
    };
    for (const element of allElements()) {
      expect(asMatrix(cssTransform(element))).toEqual(element);
    }
    expect(cssTransform(IDENTITY)).toBe("none");
  });
});
