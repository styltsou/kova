export const BUCKET_SMALL = 256;
const BUCKET_LARGE = 512;

export type ThumbnailBucket = typeof BUCKET_SMALL | typeof BUCKET_LARGE;

/**
 * Choose a thumbnail bucket from the rendered tile size and device pixel ratio.
 * The protocol only serves 256 and 512 buckets.
 */
export function thumbnailBucket(tileSize: number, dpr?: number): ThumbnailBucket {
  const ratio = dpr ?? (typeof window === "undefined" ? 1 : window.devicePixelRatio || 1);
  return tileSize * ratio > 320 ? BUCKET_LARGE : BUCKET_SMALL;
}

export function encodePathBase64Url(path: string): string {
  const bytes = new TextEncoder().encode(path);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * `thumb://localhost/{bucket}/{key}?v={mtime}` is served by the Rust protocol handler.
 * Image bytes never pass through IPC.
 */
export function thumbnailUrl(path: string, modifiedAtMs: number, bucket: ThumbnailBucket): string {
  return `thumb://localhost/${bucket}/${encodePathBase64Url(path)}?v=${modifiedAtMs}`;
}

/**
 * `media://localhost/{key}?v={mtime}` serves the original file bytes. The version keeps a
 * replaced file from reusing a stale cached response.
 */
export function mediaUrl(path: string, modifiedAtMs: number): string {
  return `media://localhost/${encodePathBase64Url(path)}?v=${modifiedAtMs}`;
}

/**
 * `{base}/{key}?v={mtime}` on the private video server (`base` is `videoBaseUrl()`). Video is
 * not served from `media://`: WebKitGTK cannot play video from a custom scheme.
 */
export function videoUrl(base: string, path: string, modifiedAtMs: number): string {
  return `${base}/${encodePathBase64Url(path)}?v=${modifiedAtMs}`;
}
