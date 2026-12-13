export const MIN_SIDEBAR_WIDTH = 200;
export const MAX_SIDEBAR_WIDTH = 400;
export const DEFAULT_SIDEBAR_WIDTH = 224;

export function clampSidebarWidth(width: number): number {
  return Number.isFinite(width)
    ? Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, Math.round(width)))
    : DEFAULT_SIDEBAR_WIDTH;
}

export const MIN_THUMBNAIL_SIZE = 96;
export const MAX_THUMBNAIL_SIZE = 400;
export const THUMBNAIL_STEP = 24;
export const DEFAULT_THUMBNAIL_SIZE = 180;

export function clampThumbnailSize(size: number): number {
  return Math.min(MAX_THUMBNAIL_SIZE, Math.max(MIN_THUMBNAIL_SIZE, size));
}

export type ViewMode = "folders" | "allPhotos";
export type GridLayoutMode = "grid" | "masonry";
/** What fills the viewer around the photo: the app canvas, or a blurred copy of the photo. */
export type ViewerBackdrop = "plain" | "blur";

export function isViewerBackdrop(value: unknown): value is ViewerBackdrop {
  return value === "plain" || value === "blur";
}
