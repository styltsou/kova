export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 8;
export const ZOOM_STEP = 1.25;

export interface Size {
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

/**
 * Viewer transform. `scale` is relative to the image's natural size (1 = 100%) and `offset`
 * is the translation of the image centre from the container centre, in container pixels.
 */
export interface ViewTransform {
  scale: number;
  offset: Point;
}

export function clampZoom(scale: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, scale));
}

/** Scale at which the whole image fits the container. Small images are never upscaled. */
export function fitScale(container: Size, image: Size): number {
  if (image.width <= 0 || image.height <= 0 || container.width <= 0 || container.height <= 0) {
    return 1;
  }
  return Math.min(1, container.width / image.width, container.height / image.height);
}

export function fitTransform(): ViewTransform {
  return { scale: 1, offset: { x: 0, y: 0 } };
}

/** Keep the image covering the container: centred when smaller, edge-bound when larger. */
export function clampOffset(
  offset: Point,
  scale: number,
  container: Size,
  image: Size,
  overflow: { top: number; bottom: number } = { top: 0, bottom: 0 },
): Point {
  const limit = (imageSide: number, containerSide: number) =>
    Math.max(0, (imageSide * scale - containerSide) / 2);

  const maxX = limit(image.width, container.width);
  const extraY = (image.height * scale - container.height) / 2;
  return {
    x: Math.min(maxX, Math.max(-maxX, offset.x)),
    y: Math.min(
      Math.max(0, extraY - overflow.top),
      Math.max(Math.min(0, -extraY + overflow.bottom), offset.y),
    ),
  };
}

/**
 * Zoom to `nextScale` keeping the image point under `anchor` fixed. `anchor` is the pointer
 * position relative to the container centre.
 */
export function zoomAt(
  current: ViewTransform,
  nextScale: number,
  anchor: Point,
  container: Size,
  image: Size,
  overflow?: { top: number; bottom: number },
): ViewTransform {
  const scale = clampZoom(nextScale);
  const ratio = scale / current.scale;
  const offset = clampOffset(
    {
      x: anchor.x - (anchor.x - current.offset.x) * ratio,
      y: anchor.y - (anchor.y - current.offset.y) * ratio,
    },
    scale,
    container,
    image,
    overflow,
  );
  return { scale, offset };
}

export function formatZoom(scale: number): string {
  return `${Math.round(scale * 100)}%`;
}
