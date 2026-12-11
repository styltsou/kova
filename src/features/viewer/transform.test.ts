import { describe, expect, it } from "vitest";
import {
  MAX_ZOOM,
  MIN_ZOOM,
  clampOffset,
  clampZoom,
  fitScale,
  formatZoom,
  zoomAt,
} from "@/features/viewer/transform";

const container = { width: 1000, height: 600 };
const image = { width: 4000, height: 3000 };

describe("viewer transform", () => {
  it("keeps rail fit geometry stable while allowing a large photo to reach the full viewport edges", () => {
    const box = { width: 1000, height: 600 };
    const photo = { width: 1000, height: 1000 };
    const overflow = { top: 40, bottom: 84 };
    const fitted = { scale: fitScale(box, photo), offset: { x: 0, y: 0 } };
    expect(zoomAt(fitted, 0.6001, { x: 0, y: 0 }, box, photo, overflow).offset.y).toBe(0);
    const top = clampOffset({ x: 0, y: 9999 }, 1, box, photo, overflow).y;
    const bottom = clampOffset({ x: 0, y: -9999 }, 1, box, photo, overflow).y;
    expect(box.height / 2 + top - photo.height / 2).toBe(-40);
    expect(box.height / 2 + bottom + photo.height / 2).toBe(box.height + 84);
    expect(fitScale(box, photo)).toBe(fitted.scale);
  });
  it("fits large images and never upscales small ones", () => {
    expect(fitScale(container, image)).toBeCloseTo(0.2);
    expect(fitScale(container, { width: 100, height: 80 })).toBe(1);
    expect(fitScale({ width: 0, height: 0 }, image)).toBe(1);
  });

  it("clamps zoom to the 10%–800% range", () => {
    expect(clampZoom(0.01)).toBe(MIN_ZOOM);
    expect(clampZoom(99)).toBe(MAX_ZOOM);
    expect(clampZoom(1.5)).toBe(1.5);
  });

  it("centres an image that is smaller than the container", () => {
    const offset = clampOffset({ x: 300, y: -200 }, 0.1, container, image);
    expect(offset.x).toBeCloseTo(0);
    expect(offset.y).toBeCloseTo(0);
  });

  it("keeps a zoomed image covering the container", () => {
    // 4000px * 1 = 4000 wide: may pan (4000 - 1000) / 2 = 1500 either way.
    expect(clampOffset({ x: 9000, y: -9000 }, 1, container, image)).toEqual({ x: 1500, y: -1200 });
  });

  it("keeps the point under the pointer fixed while zooming", () => {
    const start = { scale: 0.2, offset: { x: 0, y: 0 } };
    const anchor = { x: 200, y: 100 };
    const next = zoomAt(start, 1, anchor, container, image);

    const before = {
      x: (anchor.x - start.offset.x) / start.scale,
      y: (anchor.y - start.offset.y) / start.scale,
    };
    const after = {
      x: (anchor.x - next.offset.x) / next.scale,
      y: (anchor.y - next.offset.y) / next.scale,
    };
    expect(after.x).toBeCloseTo(before.x);
    expect(after.y).toBeCloseTo(before.y);
  });

  it("clamps zoom requests beyond the limits", () => {
    const start = { scale: 1, offset: { x: 0, y: 0 } };
    expect(zoomAt(start, 100, { x: 0, y: 0 }, container, image).scale).toBe(MAX_ZOOM);
    expect(zoomAt(start, 0.001, { x: 0, y: 0 }, container, image).scale).toBe(MIN_ZOOM);
  });

  it("formats zoom as a percentage", () => {
    expect(formatZoom(0.2)).toBe("20%");
    expect(formatZoom(1)).toBe("100%");
  });
});
