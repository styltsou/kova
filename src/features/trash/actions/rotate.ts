import { errorMessage, rotateImages } from "@/lib/bindings";
import { formatCount } from "@/lib/format";
import { useEditProgressStore } from "@/features/edit/progress-store";
import { firstFailure, refreshListings } from "@/features/trash/actions/shared";
import { undoLastAction } from "@/features/trash/actions/undo";
import { useToastStore } from "@/features/trash/toast-store";
import { useUndoStore } from "@/features/trash/undo-store";
import { useSearchStore } from "@/features/search/search-store";
import { useUIStore } from "@/stores/ui-store";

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
