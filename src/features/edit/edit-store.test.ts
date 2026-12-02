import { beforeEach, describe, expect, it } from "vitest";
import {
  effectiveCrop,
  isDirty,
  outputPixels,
  snapshotOf,
  toPayload,
  useEditStore,
  visualDimensions,
} from "@/features/edit/edit-store";
import { toPixels } from "@/features/edit/crop";

const begin = () =>
  useEditStore.getState().begin({ path: "/p/a.jpg", modifiedAtMs: 42, width: 400, height: 200 });
const session = () => {
  const current = useEditStore.getState().session;
  if (!current) throw new Error("no session");
  return current;
};
const store = () => useEditStore.getState();

describe("edit session", () => {
  beforeEach(() => {
    store().cancel();
    begin();
  });

  it("starts untouched", () => {
    expect(isDirty(session())).toBe(false);
    expect(toPayload(session())).toEqual({ quarterTurns: 0, mirrored: false, crop: null });
    expect(outputPixels(session())).toEqual({ width: 400, height: 200 });
  });

  it("rotation swaps the visual size and produces the payload Rust expects", () => {
    store().apply("rotateCw");
    expect(visualDimensions(session())).toEqual({ width: 200, height: 400 });
    expect(toPayload(session())).toEqual({ quarterTurns: 1, mirrored: false, crop: null });
    expect(isDirty(session())).toBe(true);
  });

  it("flips are mirror-then-rotate in the payload", () => {
    store().apply("flipH");
    expect(toPayload(session())).toEqual({ quarterTurns: 0, mirrored: true, crop: null });
    store().apply("flipV");
    // flipH then flipV is a half turn.
    expect(toPayload(session())).toEqual({ quarterTurns: 2, mirrored: false, crop: null });
  });

  it("undo and redo walk the history, and a new action discards the redo branch", () => {
    store().apply("rotateCw");
    store().apply("flipH");
    store().undo();
    expect(toPayload(session()).mirrored).toBe(false);
    expect(toPayload(session()).quarterTurns).toBe(1);

    store().redo();
    expect(toPayload(session()).mirrored).toBe(true);

    store().undo();
    store().apply("rotateCcw");
    expect(session().future).toHaveLength(0);
    expect(toPayload(session())).toEqual({ quarterTurns: 0, mirrored: false, crop: null });

    store().undo();
    store().undo();
    expect(isDirty(session())).toBe(false);
    store().undo(); // nothing left: harmless
    expect(isDirty(session())).toBe(false);
  });

  it("a crop rides along when the image is rotated", () => {
    const before = snapshotOf(session());
    store().setCrop({ x: 0, y: 0, w: 0.5, h: 0.5 });
    store().commitCrop(before);

    store().apply("rotateCw");

    // Top-left of the old image is top-right after a clockwise turn.
    const crop = session().crop;
    expect(crop?.x).toBeCloseTo(0.5);
    expect(crop?.y).toBeCloseTo(0);
    expect(crop?.w).toBeCloseTo(0.5);
  });

  it("a crop gesture is one undo step", () => {
    const before = snapshotOf(session());
    store().setCrop({ x: 0.1, y: 0.1, w: 0.8, h: 0.8 });
    store().setCrop({ x: 0.2, y: 0.2, w: 0.6, h: 0.6 });
    store().commitCrop(before);

    expect(session().past).toHaveLength(1);
    store().undo();
    expect(session().crop).toBeNull();
    store().redo();
    expect(session().crop?.x).toBeCloseTo(0.2);
  });

  it("choosing an aspect ratio draws a crop with that pixel ratio, and Free keeps it", () => {
    store().setAspect("1:1");
    const size = visualDimensions(session());
    const pixels = toPixels(session().crop ?? { x: 0, y: 0, w: 1, h: 1 }, size.width, size.height);
    expect(pixels?.width).toBe(200);
    expect(pixels?.height).toBe(200);
    expect(toPayload(session()).crop).not.toBeNull();

    store().setAspect("free");
    expect(session().crop).not.toBeNull();
  });

  it("Original on an uncropped image leaves no crop and no changes to save", () => {
    store().setAspect("original");
    expect(session().crop).toBeNull();
    expect(isDirty(session())).toBe(false);
  });

  it("a locked aspect follows a rotation into the other orientation", () => {
    store().setAspect("3:2");
    store().apply("rotateCw");
    const size = visualDimensions(session());
    expect(size).toEqual({ width: 200, height: 400 });
    const pixels = toPixels(session().crop ?? { x: 0, y: 0, w: 1, h: 1 }, size.width, size.height);
    // The rotated landscape 3:2 crop is now portrait 2:3.
    expect(pixels && pixels.width < pixels.height).toBe(true);
    expect(pixels && Math.abs(pixels.height / pixels.width - 1.5) < 0.05).toBe(true);
  });

  it("a crop covering the whole image is not sent", () => {
    store().setCrop({ x: 0, y: 0, w: 1, h: 1 });
    expect(effectiveCrop(session())).toBeNull();
    expect(isDirty(session())).toBe(false);
  });

  it("reset returns to the source and can itself be undone", () => {
    store().apply("rotateCw");
    store().setAspect("1:1");
    store().reset();
    expect(isDirty(session())).toBe(false);
    expect(session().aspect).toBe("free");

    store().undo();
    expect(isDirty(session())).toBe(true);
  });

  it("remembers the modification time it started from", () => {
    expect(session().modifiedAtMs).toBe(42);
  });
});
