export type ThemeMode = "light" | "dark" | "system";

export type SortKey = "name" | "dateTaken" | "modified" | "size";

export type SortDirection = "asc" | "desc";

export interface SortOptions {
  key: SortKey;
  direction: SortDirection;
}

export type ImageKind = "jpeg" | "png" | "webp" | "gif" | "bmp" | "tiff";
export type VideoKind = "mp4" | "mov" | "webm" | "mkv";
export type MediaKind = ImageKind | VideoKind;

export function isVideoKind(kind: MediaKind): kind is VideoKind {
  return kind === "mp4" || kind === "mov" || kind === "webm" || kind === "mkv";
}

export interface FolderEntry {
  path: string;
  name: string;
  imageCount: number | null;
}

/** Most files a folder card previews; matches `FOLDER_PREVIEW_LIMIT` in gallery-core. */
export const FOLDER_PREVIEW_LIMIT = 3;

export interface FolderSummary {
  folderCount: number;
  /** Supported photos of the folder's own; videos are counted separately. */
  photoCount: number;
  videoCount: number;
  /**
   * Up to `FOLDER_PREVIEW_LIMIT` files: the folder's own photos (else its own videos), newest
   * added first; for a folder with no media of its own, the first photos (else videos) below it
   * in All photos' default order. The counts above stay direct.
   */
  previews: FileEntry[];
}

export interface FileEntry {
  path: string;
  name: string;
  size: number;
  modifiedAtMs: number;
  kind: MediaKind;
}

export interface FolderListing {
  path: string;
  folders: FolderEntry[];
  images: FileEntry[];
}

export interface ImageMeta {
  path: string;
  width: number;
  height: number;
  orientation: number;
  dateTakenMs: number | null;
  /** Video only. */
  durationMs?: number;
  /** Video only: "h264", "hevc", "vp8", "vp9", "av1", or the raw tag. */
  codec?: string;
}

export interface SpecialDirs {
  pictures: string | null;
  screenshots: string | null;
  home: string | null;
  desktop: string | null;
  downloads: string | null;
  documents: string | null;
}

export interface ApiError {
  code: string;
  message: string;
}

export interface FolderErrorEvent {
  path: string;
  error: ApiError;
}

export interface MetadataProgress {
  completed: number;
  total: number;
}

export interface ThumbProgress {
  pending: number;
}

/** A file that was changed, with the opaque token that undoes it. Issued and checked by Rust. */
export interface Undoable {
  path: string;
  token: string;
}

export interface FileFailure {
  path: string;
  error: ApiError;
}

export interface MoveOutcome {
  moved: { path: string; newPath: string; token: string }[];
  failed: FileFailure[];
}

export interface CopyOutcome {
  copied: { path: string; newPath: string; token: string }[];
  failed: FileFailure[];
  /** Clipboard entries that are not photos or videos Kova supports (paste only). */
  skipped: number;
}

export interface TrashOutcome {
  trashed: Undoable[];
  failed: FileFailure[];
}

export interface UndoFailure {
  token: string;
  error: ApiError;
}

export interface UndoOutcome {
  restored: Undoable[];
  failed: UndoFailure[];
  pathChanges?: PathChange[];
}

export interface PathChange {
  from: string;
  to: string;
}

export interface FolderActionResult {
  path: string;
  token: string | null;
  warning: string | null;
  pathChanges: PathChange[];
}

export interface FlattenPlan {
  items: number;
  conflicts: number;
  parent: string;
}

/** An edit as it crosses to Rust: mirror horizontally first, then rotate clockwise, then crop. */
export interface EditPayload {
  quarterTurns: number;
  mirrored: boolean;
  crop: { x: number; y: number; w: number; h: number } | null;
}

export type SaveMode = "copy" | "replace";

export interface SaveResult {
  path: string;
  /** Present for a replace: undoes it. */
  token: string | null;
  warnings: string[];
  width: number;
  height: number;
}

export interface RotateOutcome {
  rotated: SaveResult[];
  failed: FileFailure[];
}

export interface EditProgress {
  completed: number;
  total: number;
}

export interface ExifDetails {
  make: string | null;
  model: string | null;
  lens: string | null;
  focalLengthMm: number | null;
  aperture: number | null;
  /** `[numerator, denominator]` seconds. */
  exposureTime: [number, number] | null;
  iso: number | null;
}

/** One color of a photo's or video's palette. Palettes come most salient first. */
export interface PaletteColor {
  /** `#rrggbb`, lowercase. */
  hex: string;
  /** Share of the image nearest to this color, 0 to 1. */
  coverage: number;
  /** How much the color stands out, 0 to 1; the palette is ordered by it. */
  salience: number;
  /** A small vivid detail rather than a broad area. */
  accent: boolean;
}

/** What Kova was asked to open ("Open with", `kova photo.jpg`), resolved and validated in Rust. */
export interface LaunchTarget {
  folder: string;
  /** The photo to show, when a photo rather than a folder was opened. */
  file: string | null;
}

/** `[dir id, file name, size in bytes, modified ms, kind]` */
export type TreeRow = [number, string, number, number, MediaKind];

export type TreeLiveOffReason = "tooManyFolders" | "watchLimit" | "error";

export type TreeMessage =
  | { type: "progress"; session: number; dirs: number; images: number }
  // Starts (or restarts) a listing. Clears the dir table and rows.
  | { type: "begin"; session: number; generation: number; root: string; total: number }
  // `dirs` are appended to the dir table; rows are appended in display order.
  | { type: "chunk"; session: number; generation: number; dirs: string[]; rows: TreeRow[] }
  | { type: "done"; session: number; generation: number; truncated: boolean; skippedDirs: number }
  // order[i] = current index of the row that moves to position i. Same length as the listing.
  | { type: "reorder"; session: number; generation: number; order: number[] }
  // Live update. Apply `removed` (absolute paths) first, then each insert after `after`
  // (absolute path, or null for the start), in array order.
  | {
      type: "changed";
      session: number;
      generation: number;
      dirs: string[];
      removed: string[];
      inserted: { after: string | null; rows: TreeRow[] }[];
    }
  | { type: "liveOff"; session: number; reason: TreeLiveOffReason }
  | { type: "error"; session: number; error: ApiError };

export interface OpenTreeResult {
  root: string;
  session: number;
}
