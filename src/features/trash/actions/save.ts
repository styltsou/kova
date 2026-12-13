import { errorMessage, saveEdit } from "@/lib/bindings";
import { basename, toastName } from "@/lib/format";
import { refreshListings } from "@/features/trash/actions/shared";
import { undoLastAction } from "@/features/trash/actions/undo";
import { useToastStore } from "@/features/trash/toast-store";
import { useUndoStore } from "@/features/trash/undo-store";
import { useSearchStore } from "@/features/search/search-store";
import type { EditPayload, SaveMode, SaveResult } from "@/types/gallery";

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
