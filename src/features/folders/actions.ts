import {
  createFolder,
  errorMessage,
  flattenFolder,
  renameFolder,
  renameMedia,
  trashFolder,
} from "@/lib/bindings";
import { refreshListings } from "@/features/trash/actions/shared";
import { undoLastAction } from "@/features/trash/actions/undo";
import { useUndoStore } from "@/features/trash/undo-store";
import { useToastStore } from "@/features/trash/toast-store";
import { useSearchStore } from "@/features/search/search-store";
import { useUIStore } from "@/stores/ui-store";
import { applyPathChanges } from "@/features/folders/path-changes";
import { useFolderActionStore, type FolderAction } from "@/features/folders/folder-action-store";
import { isPathInside, parentPath, toastName } from "@/lib/format";

export async function performFolderAction(request: FolderAction, name: string): Promise<void> {
  const result = await (request.kind === "create"
    ? createFolder(request.path, name)
    : request.kind === "rename"
      ? renameFolder(request.path, name)
      : request.kind === "renameMedia"
        ? renameMedia(request.path, name)
        : request.kind === "flatten"
          ? flattenFolder(request.path)
          : trashFolder(request.path));
  const message =
    request.kind === "create"
      ? `Created “${toastName(name)}”`
      : request.kind === "rename" || request.kind === "renameMedia"
        ? `Renamed “${toastName(request.name)}” to “${toastName(name)}”`
        : request.kind === "flatten"
          ? `Flattened “${toastName(request.name)}”`
          : `Moved “${toastName(request.name)}” and its contents to Trash`;
  const undoMessage =
    request.kind === "rename" || request.kind === "renameMedia"
      ? request.kind === "renameMedia"
        ? "Photo rename undone"
        : "Folder rename undone"
      : request.kind === "flatten"
        ? "Folder structure restored"
        : "Folder restored";
  if (result.token) useUndoStore.getState().push([result.token], undoMessage);
  // Retain recovery before updating UI preferences, whose persistence could fail.
  applyPathChanges(result.pathChanges);
  if (request.kind === "trash") {
    const ui = useUIStore.getState();
    const parent = parentPath(result.path);
    if (parent && ui.currentFolder && isPathInside(ui.currentFolder, request.path)) {
      useSearchStore.getState().leave(false);
      // Replace the deleted location rather than making Back return straight into it.
      ui.navigateTo(parent, { replace: true });
    }
  }
  useSearchStore.getState().markOutdated();
  if (useUIStore.getState().viewMode === "allPhotos") useUIStore.getState().refreshTree();
  void refreshListings();
  useToastStore.getState().show({
    kind: result.warning ? "error" : "info",
    message: result.warning ?? message,
    ...(result.token ? { actionLabel: "Undo", action: () => void undoLastAction() } : {}),
  });
}

/** Rust checks every destination before moving. No confirmation or duplicate in-flight job. */
export async function flattenFolderNow(path: string, name: string): Promise<void> {
  const operations = useFolderActionStore.getState();
  if (!operations.beginFlatten(path)) return;
  const toasts = useToastStore.getState();
  const pendingToast = toasts.show({
    kind: "loading",
    message: `Flattening “${toastName(name)}”…`,
  });
  try {
    await performFolderAction({ kind: "flatten", path, name }, name);
  } catch (error) {
    toasts.show({
      kind: "error",
      message: `Couldn't flatten “${toastName(name)}”. ${errorMessage(error)}`,
    });
  } finally {
    operations.finishFlatten(path);
    toasts.dismiss(pendingToast);
  }
}
