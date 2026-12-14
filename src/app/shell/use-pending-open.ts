import { useEffect } from "react";
import { itemPath, type GalleryItem } from "@/features/grid/items";
import { useToastStore } from "@/features/trash/toast-store";
import { parentPath } from "@/lib/format";
import { useUIStore } from "@/stores/ui-store";

/**
 * "Open with" a photo: open it in the viewer once its folder's listing has arrived, so the
 * viewer never briefly reports it missing. If the listing does not contain it, say so.
 */
export function usePendingOpenTarget({
  pendingOpenPath,
  loadedPath,
  items,
}: {
  pendingOpenPath: string | null;
  loadedPath: string | null;
  items: GalleryItem[];
}) {
  useEffect(() => {
    if (!pendingOpenPath || !loadedPath) return;
    if (parentPath(pendingOpenPath) !== loadedPath) return;
    const store = useUIStore.getState();
    store.clearPendingOpen();
    if (items.some((item) => itemPath(item) === pendingOpenPath)) {
      store.openViewer(pendingOpenPath);
    } else {
      useToastStore.getState().show({ kind: "error", message: "That photo could not be found." });
    }
  }, [pendingOpenPath, loadedPath, items]);
}
