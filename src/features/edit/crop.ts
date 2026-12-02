/**
 * Crop geometry in the *visual* space (the image after rotation and flips), as fractions of the
 * image: `x`, `y` is the top-left corner and `w`, `h` the size, all within `[0, 1]`. The pixel
 * rounding rule matches `gallery-core::edit::CropRect::to_pixels` exactly, and the shared cases
 * are tested on both sides.
 */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PixelRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type Handle = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";
export type AspectPreset = "free" | "original" | "1:1" | "4:3" | "3:2" | "16:9";

export const ASPECT_PRESETS: { value: AspectPreset; label: string }[] = [
  { value: "free", label: "Free" },
  { value: "original", label: "Original" },
  { value: "1:1", label: "1:1" },
  { value: "4:3", label: "4:3" },
  { value: "3:2", label: "3:2" },
  { value: "16:9", label: "16:9" },
];

/** No crop may be smaller than this many pixels on a side. */
export const MIN_CROP_PIXELS = 8;

export const FULL: Rect = { x: 0, y: 0, w: 1, h: 1 };

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

export function isFull(rect: Rect, width: number, height: number): boolean {
  const pixels = toPixels(rect, width, height);
  return (
    pixels !== null &&
    pixels.x === 0 &&
    pixels.y === 0 &&
    pixels.width === width &&
    pixels.height === height
  );
}

/**
 * Integer pixel bounds. Each *edge* is rounded to the nearest pixel (halves away from zero) and
 * the size is the difference of the rounded edges, so adjacent crops tile exactly. Returns `null`
 * for a crop containing no pixels; it is never silently widened.
 */
export function toPixels(rect: Rect, width: number, height: number): PixelRect | null {
  if (width <= 0 || height <= 0) return null;
  const edge = (fraction: number, extent: number) =>
    clamp(Math.round(fraction * extent), 0, extent);
  const x0 = edge(rect.x, width);
  const y0 = edge(rect.y, height);
  const x1 = edge(rect.x + rect.w, width);
  const y1 = edge(rect.y + rect.h, height);
  if (x1 <= x0 || y1 <= y0) return null;
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/** Keep a rectangle inside the unit square without changing its size (unless it cannot fit). */
export function clampRect(rect: Rect): Rect {
  const w = clamp(rect.w, 0, 1);
  const h = clamp(rect.h, 0, 1);
  return { x: clamp(rect.x, 0, 1 - w), y: clamp(rect.y, 0, 1 - h), w, h };
}

export function moveRect(rect: Rect, dx: number, dy: number): Rect {
  return clampRect({ ...rect, x: rect.x + dx, y: rect.y + dy });
}

/** Move by whole pixels (arrow-key nudging). */
export function nudgeRect(
  rect: Rect,
  dxPixels: number,
  dyPixels: number,
  width: number,
  height: number,
) {
  return moveRect(rect, dxPixels / width, dyPixels / height);
}

// ---- following the image when it is rotated or flipped ----------------------------------------

export type ImageOp = "rotateCw" | "rotateCcw" | "flipH" | "flipV";

/** Where a crop rectangle ends up when the image underneath it is rotated or flipped. */
export function transformRect(rect: Rect, op: ImageOp): Rect {
  switch (op) {
    case "rotateCw":
      return { x: 1 - (rect.y + rect.h), y: rect.x, w: rect.h, h: rect.w };
    case "rotateCcw":
      return { x: rect.y, y: 1 - (rect.x + rect.w), w: rect.h, h: rect.w };
    case "flipH":
      return { ...rect, x: 1 - (rect.x + rect.w) };
    case "flipV":
      return { ...rect, y: 1 - (rect.y + rect.h) };
  }
}

// ---- aspect ratios ---------------------------------------------------------------------------

const PRESET_RATIOS: Partial<Record<AspectPreset, number>> = {
  "1:1": 1,
  "4:3": 4 / 3,
  "3:2": 3 / 2,
  "16:9": 16 / 9,
};

/**
 * The locked pixel aspect ratio (width / height) for a preset, or `null` for Free. Presets are
 * landscape by default and flip to portrait when the visual image is portrait, so choosing 3:2
 * on a tall photo gives a tall crop.
 */
export function presetRatio(preset: AspectPreset, width: number, height: number): number | null {
  if (preset === "free") return null;
  if (preset === "original") return width / height;
  const base = PRESET_RATIOS[preset];
  if (base === undefined) return null;
  return height > width ? 1 / base : base;
}

/** Fit `ratio` (pixel width / height) into the image, centred on `around`'s centre when given. */
export function rectForRatio(
  ratio: number,
  width: number,
  height: number,
  around?: Rect,
  fraction = 1,
): Rect {
  const imageRatio = width / height;
  let w: number;
  let h: number;
  if (ratio >= imageRatio) {
    w = fraction;
    h = (w * imageRatio) / ratio;
  } else {
    h = fraction;
    w = (h * ratio) / imageRatio;
  }
  const cx = around ? around.x + around.w / 2 : 0.5;
  const cy = around ? around.y + around.h / 2 : 0.5;
  return clampRect({ x: cx - w / 2, y: cy - h / 2, w, h });
}

/**
 * Re-shape an existing crop to `ratio`, keeping its centre and as much of its area as fits. This
 * is what choosing an aspect preset with a crop already drawn does.
 */
export function applyRatio(rect: Rect, ratio: number, width: number, height: number): Rect {
  const imageRatio = width / height;
  const area = rect.w * rect.h;
  // w / h in normalised units for the requested pixel ratio.
  const normalisedRatio = ratio / imageRatio;
  let w = Math.sqrt(area * normalisedRatio);
  let h = w / normalisedRatio;
  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2;
  const scale = Math.min(1, (2 * Math.min(cx, 1 - cx)) / w, (2 * Math.min(cy, 1 - cy)) / h);
  w *= scale;
  h *= scale;
  return clampRect({ x: cx - w / 2, y: cy - h / 2, w, h });
}

// ---- dragging a handle -----------------------------------------------------------------------

/**
 * Drag one handle of the crop by `(dx, dy)` (fractions of the image). With a `ratio` the pixel
 * aspect is held; the rectangle never leaves the image and never shrinks below
 * [`MIN_CROP_PIXELS`] on a side.
 */
export function dragHandle(
  rect: Rect,
  handle: Handle,
  dx: number,
  dy: number,
  ratio: number | null,
  width: number,
  height: number,
): Rect {
  const minW = MIN_CROP_PIXELS / width;
  const minH = MIN_CROP_PIXELS / height;
  const moves = {
    left: handle.includes("w"),
    right: handle.includes("e"),
    top: handle.includes("n"),
    bottom: handle.includes("s"),
  };

  let left = rect.x;
  let right = rect.x + rect.w;
  let top = rect.y;
  let bottom = rect.y + rect.h;

  if (moves.left) left = clamp(left + dx, 0, right - minW);
  if (moves.right) right = clamp(right + dx, left + minW, 1);
  if (moves.top) top = clamp(top + dy, 0, bottom - minH);
  if (moves.bottom) bottom = clamp(bottom + dy, top + minH, 1);

  if (ratio === null) return { x: left, y: top, w: right - left, h: bottom - top };

  // Locked aspect: widths and heights in *normalised* units relate by `k`.
  const k = ratio * (height / width); // normalised w / normalised h
  const isCorner = (moves.left || moves.right) && (moves.top || moves.bottom);

  if (isCorner) {
    const anchorX = moves.left ? rect.x + rect.w : rect.x;
    const anchorY = moves.top ? rect.y + rect.h : rect.y;
    const cornerX = moves.left ? left : right;
    const cornerY = moves.top ? top : bottom;
    const towardsLeft = cornerX < anchorX;
    const towardsTop = cornerY < anchorY;

    let w = Math.max(Math.abs(cornerX - anchorX), Math.abs(cornerY - anchorY) * k);
    let h = w / k;
    const maxW = towardsLeft ? anchorX : 1 - anchorX;
    const maxH = towardsTop ? anchorY : 1 - anchorY;
    const scale = Math.min(1, maxW / w, maxH / h);
    w = Math.max(w * scale, minW);
    h = Math.max(w / k, minH);
    w = h * k;
    return {
      x: towardsLeft ? anchorX - w : anchorX,
      y: towardsTop ? anchorY - h : anchorY,
      w,
      h,
    };
  }

  const horizontal = moves.left || moves.right;
  if (horizontal) {
    const cy = rect.y + rect.h / 2;
    let w = right - left;
    let h = w / k;
    const maxH = 2 * Math.min(cy, 1 - cy);
    if (h > maxH) {
      h = maxH;
      w = h * k;
    }
    const x = moves.left ? right - w : left;
    return { x, y: cy - h / 2, w, h };
  }

  const cx = rect.x + rect.w / 2;
  let h = bottom - top;
  let w = h * k;
  const maxW = 2 * Math.min(cx, 1 - cx);
  if (w > maxW) {
    w = maxW;
    h = w / k;
  }
  const y = moves.top ? bottom - h : top;
  return { x: cx - w / 2, y, w, h };
}
