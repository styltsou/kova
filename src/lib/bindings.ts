import { invoke } from "@tauri-apps/api/core";
import type {
  ApiError,
  ExifDetails,
  FolderListing,
  FolderSummary,
  ImageMeta,
  LaunchTarget,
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

export function loadMetadata(paths: string[]): Promise<ImageMeta[]> {
  return invoke<ImageMeta[]>("load_metadata", { paths });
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
