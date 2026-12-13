import { errorMessage, undoFileActions } from "@/lib/bindings";
import { formatCount } from "@/lib/format";
import { applyPathChanges } from "@/features/folders/path-changes";
import { refreshListings } from "@/features/trash/actions/shared";
import { useToastStore } from "@/features/trash/toast-store";
import { useUndoStore } from "@/features/trash/undo-store";
import { useSearchStore } from "@/features/search/search-store";
import { useUIStore } from "@/stores/ui-store";

/** Where each move's undo token put its photo, so undoing can follow it back. */
export const movedTo = new Map<string, string>();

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
