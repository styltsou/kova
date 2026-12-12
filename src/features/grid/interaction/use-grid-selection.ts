import { useCallback, useRef, type MouseEvent, type RefObject } from "react";
import { itemPath, type GalleryItem } from "@/features/grid/items";
import type { PreviewPositionReader } from "@/features/grid/tiles/HoverPreview";
import { useUIStore } from "@/stores/ui-store";
import { isVideoKind } from "@/types/gallery";

export function useGridSelection({
  items,
  indexByPath,
  onOpenFolder,
  previewing,
  previewReader,
}: {
  items: GalleryItem[];
  indexByPath: Map<string, number>;
  onOpenFolder: (path: string) => void;
  previewing: string | null;
  previewReader: RefObject<PreviewPositionReader | null>;
}) {
  const selectItem = (event: MouseEvent<HTMLButtonElement>, item: GalleryItem) => {
    // Only the first click of a double-click counts. Opening a folder swaps the grid under the
    // pointer, so the second click would otherwise act on whatever tile lands there.
    if (event.detail > 1) return;

    const store = useUIStore.getState();
    const path = itemPath(item);
    store.setFocusedPath(path);

    if (event.shiftKey && store.anchorPath) {
      const anchorIndex = indexByPath.get(store.anchorPath) ?? -1;
      const targetIndex = indexByPath.get(path) ?? -1;
      if (anchorIndex >= 0 && targetIndex >= 0) {
        const start = Math.min(anchorIndex, targetIndex);
        const end = Math.max(anchorIndex, targetIndex);
        store.selectRange(items.slice(start, end + 1).map(itemPath));
        return;
      }
    }

    // Shift with nothing to extend from simply starts a selection.
    if (event.ctrlKey || event.metaKey || event.shiftKey) {
      store.toggleSelection(path);
      return;
    }

    // Selection mode: once anything is checked, a plain click checks or unchecks instead of
    // opening. See docs/interaction.md.
    if (store.selectedPaths.length > 0) {
      store.toggleSelection(path);
      return;
    }

    // Otherwise a plain click opens: folders navigate, photos open the viewer, and nothing
    // is checked.
    if (item.kind === "folder") {
      onOpenFolder(item.entry.path);
      return;
    }

    // A click on a playing preview opens the viewer at the same moment.
    if (previewing === path) {
      const timeMs = previewReader.current?.();
      if (timeMs !== null && timeMs !== undefined) store.setVideoResume({ path, timeMs });
    }
    // Use the exact loaded URL: masonry, display scaling and retries can all change it.
    if (event.detail && !isVideoKind(item.entry.kind)) {
      const thumb = event.currentTarget.querySelector("img");
      store.openViewer(path, {
        src: thumb?.naturalWidth ? thumb.currentSrc || thumb.src : null,
        modifiedAtMs: item.entry.modifiedAtMs,
      });
    } else {
      store.openViewer(path);
    }
  };

  // Tiles are memoized, so they get a handler that never changes and always runs the latest
  // `selectItem` (which reads this render's items and preview).
  const selectItemRef = useRef(selectItem);
  selectItemRef.current = selectItem;
  return useCallback(
    (event: MouseEvent<HTMLButtonElement>, item: GalleryItem) => selectItemRef.current(event, item),
    [],
  );
}
