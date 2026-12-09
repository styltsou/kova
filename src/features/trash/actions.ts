import {
  errorMessage,
  moveFiles,
  rotateImages,
  saveEdit,
  trashFolder,
  trashImages,
  undoFileActions,
} from "@/lib/bindings";
import { queryClient } from "@/lib/query-client";
import { basename, formatCount, parentFolder, toastName } from "@/lib/format";
import { queryKeys } from "@/lib/query-keys";
import { useEditProgressStore } from "@/features/edit/progress-store";
import { useSearchStore } from "@/features/search/search-store";
import { useToastStore } from "@/features/trash/toast-store";
import {
  TRASH_CONFIRM_THRESHOLD,
  useTrashConfirmStore,
} from "@/features/trash/trash-confirm-store";
import { useUndoStore } from "@/features/trash/undo-store";
import { useUIStore } from "@/stores/ui-store";
import { applyPathChanges } from "@/features/folders/path-changes";
import { itemPath, type GalleryItem } from "@/features/grid/items";
import {
  FOLDER_PREVIEW_LIMIT,
  isVideoKind,
  type EditPayload,
  type FileEntry,
  type FileFailure,
  type FolderSummary,
  type MoveOutcome,
  type SaveMode,
  type SaveResult,
  type TrashOutcome,
} from "@/types/gallery";

/**
 * Everything that changes files on disk goes through here: trash, move, quick rotate, and
 * saving an edit. Each reports clearly and, when it can be undone, pushes the tokens Rust issued onto the
 * undo stack. Nothing here deletes permanently.
 */

/** Shown when R or E reaches a video, in the grid and the viewer. */
export const VIDEOS_LOCKED_MESSAGE = "Videos can't be rotated or edited";

export function refreshListings(): Promise<unknown> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: ["folder"] }),
    queryClient.invalidateQueries({ queryKey: ["folder-summary"] }),
    queryClient.invalidateQueries({ queryKey: ["image-details"] }),
  ]);
}

function firstFailure(failed: FileFailure[]): string {
  return failed[0]?.error.message ?? "Something went wrong.";
}

function failureFor(paths: string[], error: unknown): FileFailure[] {
  return paths.map((path) => ({ path, error: { code: "internal", message: errorMessage(error) } }));
}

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

/**
 * The card of the folder a photo is moving into shows it at once, before the move has run: it is
 * the newest arrival, so it goes to the front of the previews (see `FolderSummary`), and the count
 * goes up.
 * The refresh after the move replaces this with what Rust reads.
 */
function addToFolderCard(folder: string, entry: FileEntry) {
  const key = queryKeys.folderSummary(folder, useUIStore.getState().showHidden);
  void queryClient.cancelQueries({ queryKey: key });
  queryClient.setQueryData<FolderSummary>(key, (summary) => {
    if (!summary) return summary;
    const moved = { ...entry, path: `${folder}/${entry.name}` };
    const own = summary.previews.every((preview) => parentFolder(preview.path) === folder);
    const ownKind = own ? summary.previews[0] : undefined;
    const video = isVideoKind(entry.kind);
    let previews: FileEntry[];
    if (ownKind && isVideoKind(ownKind.kind) === video) {
      previews = [moved, ...summary.previews].slice(0, FOLDER_PREVIEW_LIMIT);
    } else if (ownKind && video) {
      // The folder has photos of its own; a video does not join them.
      previews = summary.previews;
    } else {
      previews = [moved];
    }
    return {
      ...summary,
      photoCount: summary.photoCount + (video ? 0 : 1),
      videoCount: summary.videoCount + (video ? 1 : 0),
      previews,
    };
  });
}

/** Where each move's undo token put its photo, so undoing can follow it back. */
const movedTo = new Map<string, string>();

/**
 * Move photos into another folder and offer Undo for all of them as one action. They move in the
 * order given, so the last is the newest arrival. Resolves with the original paths that moved.
 */
export async function movePhotos(entries: FileEntry[], folder: string): Promise<string[]> {
  const toasts = useToastStore.getState();
  for (const entry of entries) addToFolderCard(folder, entry);
  const paths = entries.map((entry) => entry.path);

  let outcome: MoveOutcome;
  try {
    outcome = await moveFiles(paths, folder);
  } catch (error) {
    outcome = { moved: [], failed: failureFor(paths, error) };
  }

  const moved = outcome.moved.map((entry) => entry.path);
  const undo = moved.length > 0 ? { actionLabel: "Undo", action: () => void undoLastAction() } : {};
  if (moved.length > 0) {
    useUndoStore.getState().push(outcome.moved.map((entry) => entry.token));
    useSearchStore.getState().removePaths(moved);
    useUIStore
      .getState()
      .movePhotoPaths(outcome.moved.map((entry) => ({ from: entry.path, to: entry.newPath })));
    for (const entry of outcome.moved) movedTo.set(entry.token, entry.newPath);
  }

  if (outcome.failed.length > 0) {
    const done = moved.length > 0 ? `${formatCount(moved.length, "photo")} moved. ` : "";
    const lead =
      entries.length === 1
        ? "Couldn't move."
        : `${done}${formatCount(outcome.failed.length, "photo")} couldn't be moved.`;
    toasts.show({ kind: "error", message: `${lead} ${firstFailure(outcome.failed)}`, ...undo });
  } else {
    const what =
      entries.length === 1 ? toastName(entries[0]?.name ?? "") : formatCount(moved.length, "photo");
    toasts.show({
      kind: "info",
      message: `Moved ${what} to ${toastName(basename(folder))}`,
      ...undo,
    });
  }

  await refreshListings();
  return moved;
}

/**
 * Rotate photos a quarter turn (each through the same safe replace as a normal edit). Reports
 * per-file failures, and everything that did rotate stays undoable as one action.
 */
export async function rotatePhotos(
  paths: string[],
  clockwise: boolean,
  skippedVideos = 0,
): Promise<void> {
  const toasts = useToastStore.getState();
  const progress = useEditProgressStore.getState();
  const skipped =
    skippedVideos > 0 ? `. Skipped ${formatCount(skippedVideos, "video")} (can't be rotated)` : "";
  if (paths.length > 1) progress.set({ completed: 0, total: paths.length });

  try {
    const outcome = await rotateImages(paths, clockwise);
    const tokens = outcome.rotated.flatMap((entry) => (entry.token ? [entry.token] : []));
    if (tokens.length > 0) {
      useUndoStore.getState().push(tokens);
      void refreshListings();
    }
    useSearchStore.getState().touchPaths(outcome.rotated.map((entry) => entry.path));
    useUIStore.getState().touchPhotos(outcome.rotated.map((entry) => entry.path));

    if (outcome.failed.length > 0) {
      toasts.show({
        kind: "error",
        message: `${formatCount(outcome.failed.length, "photo")} couldn't be rotated. ${firstFailure(outcome.failed)}`,
        ...(tokens.length > 0 ? { actionLabel: "Undo", action: () => void undoLastAction() } : {}),
      });
    } else if (outcome.rotated.length > 0) {
      toasts.show({
        kind: "info",
        message: `Rotated ${formatCount(outcome.rotated.length, "photo")}${skipped}`,
        actionLabel: "Undo",
        action: () => void undoLastAction(),
      });
    }
  } catch (error) {
    toasts.show({ kind: "error", message: `Couldn't rotate. ${errorMessage(error)}` });
  } finally {
    useEditProgressStore.getState().set(null);
  }
}

/**
 * Save an edit. Replacing the original is undoable (the original is in the Trash); a copy is
 * not, because nothing was lost. Resolves with the result, or `null` after reporting a failure.
 */
export async function saveEditedPhoto(
  path: string,
  edit: EditPayload,
  mode: SaveMode,
  expectedModifiedMs: number | null,
): Promise<SaveResult | null> {
  const toasts = useToastStore.getState();

  try {
    const result = await saveEdit(path, edit, mode, expectedModifiedMs);
    void refreshListings();
    if (mode === "replace") useSearchStore.getState().touchPaths([result.path]);
    else useSearchStore.getState().markOutdated();

    const caveat = result.warnings.length > 0 ? ` ${result.warnings.join(" ")}` : "";
    if (mode === "replace" && result.token) {
      useUndoStore.getState().push([result.token]);
      toasts.show({
        kind: "info",
        message: `Saved changes.${caveat}`,
        actionLabel: "Undo",
        action: () => void undoLastAction(),
      });
    } else {
      toasts.show({
        kind: "info",
        message: `Saved a copy as ${toastName(basename(result.path))}.${caveat}`,
      });
    }
    return result;
  } catch (error) {
    toasts.show({ kind: "error", message: errorMessage(error) });
    return null;
  }
}

/** Undo the most recent file action. Anything that cannot be undone stays undoable. */
export async function undoLastAction(): Promise<void> {
  const toasts = useToastStore.getState();
  const batch = useUndoStore.getState().pop();
  if (!batch) {
    toasts.show({ kind: "info", message: "Nothing to undo" });
    return;
  }
  const message = useUndoStore.getState().messages[batch[0] ?? ""];

  try {
    const outcome = await undoFileActions(batch);
    applyPathChanges(outcome.pathChanges ?? []);
    useUIStore.getState().movePhotoPaths(
      outcome.restored.flatMap((entry) => {
        const from = movedTo.get(entry.token);
        return from ? [{ from, to: entry.path }] : [];
      }),
    );
    useUIStore.getState().touchPhotos(outcome.restored.map((entry) => entry.path));
    if (message && useUIStore.getState().viewMode === "allPhotos") {
      useUIStore.getState().refreshTree();
    }
    void refreshListings();
    // A restored photo is back on disk but not in these results; a replaced one changed again.
    useSearchStore.getState().touchPaths(outcome.restored.map((entry) => entry.path));
    if (outcome.restored.length > 0) useSearchStore.getState().markOutdated();

    if (outcome.failed.length > 0) {
      // Rust keeps a token whose undo failed, so the same action can be retried.
      useUndoStore.getState().push(
        outcome.failed.map((failure) => failure.token),
        message,
      );
      toasts.show({
        kind: "error",
        message:
          `Couldn't undo ${formatCount(outcome.failed.length, message ? "action" : "photo")}. ${outcome.failed[0]?.error.message ?? ""}`.trim(),
      });
    } else {
      toasts.show({
        kind: "info",
        message: message ?? `Restored ${formatCount(outcome.restored.length, "photo")}`,
      });
    }

    // Undoing from the viewer brings the photo back on screen.
    const restored = outcome.restored[0];
    if (!message && restored && useUIStore.getState().viewerPath !== null) {
      useUIStore.getState().openViewer(restored.path);
    }
  } catch (error) {
    useUndoStore.getState().push(batch, message);
    toasts.show({ kind: "error", message: `Couldn't undo. ${errorMessage(error)}` });
  }
}
