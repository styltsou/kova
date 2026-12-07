import { errorMessage, rotateImages, saveEdit, trashImages, undoFileActions } from "@/lib/bindings";
import { queryClient } from "@/lib/query-client";
import { basename, formatCount } from "@/lib/format";
import { useEditProgressStore } from "@/features/edit/progress-store";
import { useSearchStore } from "@/features/search/search-store";
import { useToastStore } from "@/features/trash/toast-store";
import { useUndoStore } from "@/features/trash/undo-store";
import { useUIStore } from "@/stores/ui-store";
import type { EditPayload, FileFailure, SaveMode, SaveResult, TrashOutcome } from "@/types/gallery";

/**
 * Everything that changes files on disk goes through here: trash, quick rotate, and saving an
 * edit. Each reports clearly and, when it can be undone, pushes the tokens Rust issued onto the
 * undo stack. Nothing here deletes permanently.
 */

/** Shown when R or E reaches a video, in the grid and the viewer. */
export const VIDEOS_LOCKED_MESSAGE = "Videos can't be rotated or edited";

function refreshListings() {
  void queryClient.invalidateQueries({ queryKey: ["folder"] });
  void queryClient.invalidateQueries({ queryKey: ["folder-summary"] });
  void queryClient.invalidateQueries({ queryKey: ["image-details"] });
}

function firstFailure(failed: FileFailure[]): string {
  return failed[0]?.error.message ?? "Something went wrong.";
}

function failureFor(paths: string[], error: unknown): FileFailure[] {
  return paths.map((path) => ({ path, error: { code: "internal", message: errorMessage(error) } }));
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
    refreshListings();
    useSearchStore.getState().removePaths(outcome.trashed.map((entry) => entry.path));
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
      refreshListings();
    }
    useSearchStore.getState().touchPaths(outcome.rotated.map((entry) => entry.path));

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
    refreshListings();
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
      toasts.show({ kind: "info", message: `Saved a copy as ${basename(result.path)}.${caveat}` });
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

  try {
    const outcome = await undoFileActions(batch);
    refreshListings();
    // A restored photo is back on disk but not in these results; a replaced one changed again.
    useSearchStore.getState().touchPaths(outcome.restored.map((entry) => entry.path));
    if (outcome.restored.length > 0) useSearchStore.getState().markOutdated();

    if (outcome.failed.length > 0) {
      // Rust keeps a token whose undo failed, so the same action can be retried.
      useUndoStore.getState().push(outcome.failed.map((failure) => failure.token));
      toasts.show({
        kind: "error",
        message:
          `Couldn't undo ${formatCount(outcome.failed.length, "photo")}. ${outcome.failed[0]?.error.message ?? ""}`.trim(),
      });
    } else {
      toasts.show({
        kind: "info",
        message: `Restored ${formatCount(outcome.restored.length, "photo")}`,
      });
    }

    // Undoing from the viewer brings the photo back on screen.
    const restored = outcome.restored[0];
    if (restored && useUIStore.getState().viewerPath !== null) {
      useUIStore.getState().openViewer(restored.path);
    }
  } catch (error) {
    useUndoStore.getState().push(batch);
    toasts.show({ kind: "error", message: `Couldn't undo. ${errorMessage(error)}` });
  }
}
