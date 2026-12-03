import { Channel, invoke } from "@tauri-apps/api/core";
import type {
  ApiError,
  ExifDetails,
  FolderListing,
  FolderSummary,
  ImageMeta,
  LaunchTarget,
  OpenTreeResult,
  TreeMessage,
  EditPayload,
  RotateOutcome,
  SaveMode,
  SaveResult,
  TrashOutcome,
  UndoOutcome,
  SortKey,
  SortDirection,
  SpecialDirs,
} from "@/types/gallery";

export function specialDirs(): Promise<SpecialDirs> {
  return invoke<SpecialDirs>("special_dirs");
}

/** Show a photo in the system file manager. */
export function reveal(path: string): Promise<void> {
  return invoke("reveal", { path });
}

/** Open a photo or video in the system's default application. */
export function openDefault(path: string): Promise<void> {
  return invoke("open_default", { path });
}

/**
 * The private video server's base URL, `http://127.0.0.1:{port}/{token}`. The server starts on
 * first use and stops when idle, so use `videoBaseUrl()` from `@/lib/video-server`, which caches
 * this and re-asks after a failure.
 */
export function videoBaseUrl(): Promise<string> {
  return invoke<string>("video_base_url");
}

export function launchTarget(): Promise<LaunchTarget | null> {
  return invoke<LaunchTarget | null>("launch_target");
}

export function listFolder(
  path: string,
  sort: { key: SortKey; direction: SortDirection },
): Promise<FolderListing> {
  return invoke<FolderListing>("list_folder", { path, sort });
}

export function folderSummary(path: string): Promise<FolderSummary> {
  return invoke<FolderSummary>("folder_summary", { path });
}

/** With `quiet`, Rust emits no `metadata-progress` (used for on-screen tiles). */
export function loadMetadata(paths: string[], quiet?: boolean): Promise<ImageMeta[]> {
  return invoke<ImageMeta[]>("load_metadata", quiet ? { paths, quiet } : { paths });
}

export function openTree(
  path: string,
  sort: { key: SortKey; direction: SortDirection },
  groupByFolder: boolean,
  onMessage: (message: TreeMessage) => void,
): Promise<OpenTreeResult> {
  const onEvent = new Channel<TreeMessage>();
  onEvent.onmessage = onMessage;
  return invoke<OpenTreeResult>("open_tree", { path, sort, groupByFolder, onEvent });
}

export function setTreeSort(
  session: number,
  sort: { key: SortKey; direction: SortDirection },
  groupByFolder: boolean,
): Promise<void> {
  return invoke("set_tree_sort", { session, sort, groupByFolder });
}

export function closeTree(session: number): Promise<void> {
  return invoke("close_tree", { session });
}

export function imageDetails(path: string): Promise<ExifDetails> {
  return invoke<ExifDetails>("image_details", { path });
}

export function trashImages(paths: string[]): Promise<TrashOutcome> {
  return invoke<TrashOutcome>("trash_images", { paths });
}

export function undoFileActions(tokens: string[]): Promise<UndoOutcome> {
  return invoke<UndoOutcome>("undo_file_actions", { tokens });
}

export function saveEdit(
  path: string,
  edit: EditPayload,
  mode: SaveMode,
  expectedModifiedMs: number | null,
): Promise<SaveResult> {
  return invoke<SaveResult>("save_edit", { path, edit, mode, expectedModifiedMs });
}

export function rotateImages(paths: string[], clockwise: boolean): Promise<RotateOutcome> {
  return invoke<RotateOutcome>("rotate_images", { paths, clockwise });
}

export function setVisible(paths: string[]): Promise<void> {
  return invoke("set_visible", { paths });
}

export function isApiError(error: unknown): error is ApiError {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    "message" in error &&
    typeof (error as ApiError).code === "string" &&
    typeof (error as ApiError).message === "string"
  );
}

export function errorMessage(error: unknown): string {
  if (isApiError(error)) return error.message;
  if (error instanceof Error && error.message) return error.message;
  return "Something went wrong.";
}
