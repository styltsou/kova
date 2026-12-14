import { useEffect } from "react";
import { itemPath, type GalleryItem } from "@/features/grid/items";
import { useUIStore } from "@/stores/ui-store";

/** A folder change or watcher update can remove items; selection never points at a ghost. */
export function usePrunedSelection(items: GalleryItem[], complete: boolean) {
  useEffect(() => {
    if (!complete) return;
    const state = useUIStore.getState();
    state.pruneSelection(items.map(itemPath));
    const focused = state.focusedPath;
    if (focused && !items.some((item) => itemPath(item) === focused)) {
      state.setFocusedPath(null);
    }
  }, [items, complete]);
}
