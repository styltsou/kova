import { errorMessage, trashFolder, trashImages } from "@/lib/bindings";
import { formatCount, toastName } from "@/lib/format";
import { applyPathChanges } from "@/features/folders/path-changes";
import { failureFor, firstFailure, refreshListings } from "@/features/trash/actions/shared";
import { undoLastAction } from "@/features/trash/actions/undo";
import { useToastStore } from "@/features/trash/toast-store";
import {
  TRASH_CONFIRM_THRESHOLD,
  useTrashConfirmStore,
} from "@/features/trash/trash-confirm-store";
import { useUndoStore } from "@/features/trash/undo-store";
import { useSearchStore } from "@/features/search/search-store";
import { itemPath, type GalleryItem } from "@/features/grid/items";
import { useUIStore } from "@/stores/ui-store";
import type { TrashOutcome } from "@/types/gallery";

/** What one Trash action covers: the selected photos (and videos) and folders. */
export interface TrashRequest {
  photos: string[];
  folders: { path: string; name: string }[];
}

/** The selected photos and folders, in grid order. */
export function trashRequestFor(items: GalleryItem[], selectedPaths: string[]): TrashRequest {
  const request: TrashRequest = { photos: [], folders: [] };
  if (selectedPaths.length === 0) return request;
  const selected = new Set(selectedPaths);
  for (const item of items) {
    if (!selected.has(itemPath(item))) continue;
    if (item.kind === "image") request.photos.push(item.entry.path);
    else request.folders.push({ path: item.entry.path, name: item.entry.name });
  }
  return request;
}

/** "3 photos and 2 folders", or just the kind there is. */
export function describeTrashRequest({ photos, folders }: TrashRequest): string {
  const parts: string[] = [];
  if (photos.length > 0) parts.push(formatCount(photos.length, "photo"));
  if (folders.length > 0) parts.push(formatCount(folders.length, "folder"));
  return parts.join(" and ");
}

/**
 * Move a selection to the Trash. Any folder, or {@link TRASH_CONFIRM_THRESHOLD} photos or more,
 * asks first (decided 2026-12-08); fewer photos go straight away with the usual Undo.
 */
export function requestTrash(request: TrashRequest): void {
  if (request.photos.length === 0 && request.folders.length === 0) return;
  if (request.folders.length > 0 || request.photos.length >= TRASH_CONFIRM_THRESHOLD) {
    useTrashConfirmStore.getState().open(request);
  } else void trashPhotos(request.photos);
}

/**
 * Move photos and folders to the Trash as one action: one toast, and one Undo (or Ctrl+Z) that
 * brings all of them back. Rust records both kinds in the same undo ledger.
 */
export async function trashSelection(request: TrashRequest): Promise<void> {
  if (request.folders.length === 0) {
    await trashPhotos(request.photos);
    return;
  }
  const toasts = useToastStore.getState();
  const tokens: string[] = [];
  const failures: string[] = [];
  let photosMoved = 0;
  let foldersMoved = 0;

  if (request.photos.length > 0) {
    try {
      const outcome = await trashImages(request.photos);
      photosMoved = outcome.trashed.length;
      tokens.push(...outcome.trashed.map((entry) => entry.token));
      const gone = outcome.trashed.map((entry) => entry.path);
      useSearchStore.getState().removePaths(gone);
      useUIStore.getState().forgetPhotos(gone);
      failures.push(...outcome.failed.map((failure) => failure.error.message));
    } catch (error) {
      failures.push(errorMessage(error));
    }
  }
  for (const folder of request.folders) {
    try {
      const result = await trashFolder(folder.path);
      if (result.token) tokens.push(result.token);
      applyPathChanges(result.pathChanges);
      foldersMoved += 1;
    } catch (error) {
      failures.push(`“${toastName(folder.name)}”: ${errorMessage(error)}`);
    }
  }

  const moved = describeTrashRequest({
    photos: request.photos.slice(0, photosMoved),
    folders: request.folders.slice(0, foldersMoved),
  });
  if (tokens.length > 0) useUndoStore.getState().push(tokens, `Restored ${moved}`);
  if (foldersMoved > 0) {
    useSearchStore.getState().markOutdated();
    if (useUIStore.getState().viewMode === "allPhotos") useUIStore.getState().refreshTree();
  }
  void refreshListings();

  const undo =
    tokens.length > 0 ? { actionLabel: "Undo", action: () => void undoLastAction() } : {};
  if (failures.length > 0) {
    const done = moved ? `Moved ${moved} to Trash. ` : "";
    const failedCount = request.photos.length + request.folders.length - photosMoved - foldersMoved;
    toasts.show({
      kind: "error",
      message: `${done}${formatCount(failedCount, "item")} couldn't be moved to Trash. ${failures[0]}`,
      ...undo,
    });
  } else {
    toasts.show({ kind: "info", message: `Moved ${moved} to Trash`, ...undo });
  }
}

/** Move photos to the Trash and offer Undo. Resolves with the outcome so callers can react. */
export async function trashPhotos(paths: string[]): Promise<TrashOutcome> {
  const toasts = useToastStore.getState();

  let outcome: TrashOutcome;
  try {
    outcome = await trashImages(paths);
  } catch (error) {
    toasts.show({ kind: "error", message: `Couldn't move to Trash. ${errorMessage(error)}` });
    return { trashed: [], failed: failureFor(paths, error) };
  }

  if (outcome.trashed.length > 0) {
    useUndoStore.getState().push(outcome.trashed.map((entry) => entry.token));
    void refreshListings();
    useSearchStore.getState().removePaths(outcome.trashed.map((entry) => entry.path));
    useUIStore.getState().forgetPhotos(outcome.trashed.map((entry) => entry.path));
  }

  if (outcome.failed.length > 0) {
    const moved =
      outcome.trashed.length > 0 ? `${formatCount(outcome.trashed.length, "photo")} moved. ` : "";
    toasts.show({
      kind: "error",
      message: `${moved}${formatCount(outcome.failed.length, "photo")} couldn't be moved to Trash. ${firstFailure(outcome.failed)}`,
      ...(outcome.trashed.length > 0
        ? { actionLabel: "Undo", action: () => void undoLastAction() }
        : {}),
    });
  } else if (outcome.trashed.length > 0) {
    toasts.show({
      kind: "info",
      message: `Moved ${formatCount(outcome.trashed.length, "photo")} to Trash`,
      actionLabel: "Undo",
      action: () => void undoLastAction(),
    });
  }

  return outcome;
}
