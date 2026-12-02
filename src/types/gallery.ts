export type ThemeMode = "light" | "dark" | "system";

export type SortKey = "name" | "dateTaken" | "modified" | "size";

export type SortDirection = "asc" | "desc";

export interface SortOptions {
  key: SortKey;
  direction: SortDirection;
}

export type ImageKind = "jpeg" | "png" | "webp" | "gif" | "bmp" | "tiff";

export interface FolderEntry {
  path: string;
  name: string;
  imageCount: number | null;
}

export interface FolderSummary {
  folderCount: number;
  imageCount: number;
}

export interface FileEntry {
  path: string;
  name: string;
  size: number;
  modifiedAtMs: number;
  kind: ImageKind;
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
}

export interface SpecialDirs {
  pictures: string | null;
  screenshots: string | null;
  home: string | null;
  desktop: string | null;
  downloads: string | null;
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

/** What Folio was asked to open ("Open with", `folio photo.jpg`), resolved and validated in Rust. */
export interface LaunchTarget {
  folder: string;
  /** The photo to show, when a photo rather than a folder was opened. */
  file: string | null;
}
