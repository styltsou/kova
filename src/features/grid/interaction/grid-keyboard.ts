import type { KeyboardEvent } from "react";
import { useEditStore } from "@/features/edit/edit-store";
import { useSearchStore } from "@/features/search/search-store";
import { itemPath, type GalleryItem } from "@/features/grid/items";
import { masonryMoveVertical, type MasonryLayout } from "@/features/grid/layout/masonry";
import { moveVertical, type GridRow } from "@/features/grid/layout/rows";
import { rotatePhotos } from "@/features/trash/actions/rotate";
import { VIDEOS_LOCKED_MESSAGE } from "@/features/trash/actions/shared";
import { requestTrash, type TrashRequest } from "@/features/trash/actions/trash";
import { useToastStore } from "@/features/trash/toast-store";
import type { MetadataMap } from "@/hooks/use-metadata";
import { useUIStore } from "@/stores/ui-store";
import { isVideoKind } from "@/types/gallery";

// A focused tile is a button, and Space activates a button on key-up. Space already toggles
// the selection on key-down, so cancel the activation or the click would toggle it back.
export function handleGridKeyUp(event: KeyboardEvent<HTMLDivElement>) {
  if (event.key === " ") event.preventDefault();
}

/** Element-scoped grid keys. App-wide shortcuts remain in use-app-shortcuts. */
export function handleGridKeyDown(
  event: KeyboardEvent<HTMLDivElement>,
  {
    items,
    indexByPath,
    masonryLayout,
    grouped,
    rows,
    rowOfIndex,
    columns,
    metadata,
    onOpenFolder,
  }: {
    items: GalleryItem[];
    indexByPath: Map<string, number>;
    masonryLayout: MasonryLayout | null;
    grouped: boolean;
    rows: GridRow[];
    rowOfIndex: Int32Array;
    columns: number;
    metadata: MetadataMap | undefined;
    onOpenFolder: (path: string) => void;
  },
) {
  if (items.length === 0) return;

  const store = useUIStore.getState();
  const focusedIndex = store.focusedPath ? (indexByPath.get(store.focusedPath) ?? -1) : -1;
  const anchorIndex = store.anchorPath ? (indexByPath.get(store.anchorPath) ?? -1) : focusedIndex;
  const currentIndex = focusedIndex >= 0 ? focusedIndex : 0;

  const moveTo = (index: number, extend: boolean) => {
    const next = Math.min(items.length - 1, Math.max(0, index));
    const target = items[next];
    if (!target) return;
    const path = itemPath(target);
    store.setFocusedPath(path);
    if (extend) {
      const start = Math.min(anchorIndex >= 0 ? anchorIndex : currentIndex, next);
      const end = Math.max(anchorIndex >= 0 ? anchorIndex : currentIndex, next);
      store.selectRange(items.slice(start, end + 1).map(itemPath));
    }
  };

  // Sections leave short rows, so Up and Down follow the rows rather than the column count.
  const below = (delta: 1 | -1) =>
    masonryLayout
      ? masonryMoveVertical(masonryLayout, currentIndex, delta)
      : grouped
        ? moveVertical(rows, rowOfIndex, currentIndex, delta)
        : currentIndex + delta * columns;

  switch (event.key) {
    case "ArrowRight":
      event.preventDefault();
      moveTo(currentIndex + 1, event.shiftKey);
      return;
    case "ArrowLeft":
      event.preventDefault();
      moveTo(currentIndex - 1, event.shiftKey);
      return;
    case "ArrowDown":
      event.preventDefault();
      moveTo(below(1), event.shiftKey);
      return;
    case "ArrowUp": {
      event.preventDefault();
      const above = below(-1);
      // Up from the first row goes back to the search field when it is open (T6b, 2026-12-20).
      const top = above < 0 || above === currentIndex;
      if (top && !event.shiftKey && useSearchStore.getState().active) {
        useSearchStore.getState().returnToField();
        return;
      }
      moveTo(above, event.shiftKey);
      return;
    }
    case "Tab":
      // Shift+Tab goes back to the search field rather than to the grid's own frame.
      if (event.shiftKey && useSearchStore.getState().active) {
        event.preventDefault();
        useSearchStore.getState().returnToField();
      }
      return;
    case "Home":
      event.preventDefault();
      moveTo(0, event.shiftKey);
      return;
    case "End":
      event.preventDefault();
      moveTo(items.length - 1, event.shiftKey);
      return;
    case "Delete": {
      // Trash the selection: its photos and its folders together (decided 2026-12-08).
      if (store.selectedPaths.length === 0) return;
      event.preventDefault();
      const chosenPaths = store.selectedPaths;
      const request: TrashRequest = { photos: [], folders: [] };
      const take = (item: GalleryItem) => {
        if (item.kind === "image") request.photos.push(item.entry.path);
        else request.folders.push({ path: item.entry.path, name: item.entry.name });
      };
      // Fast path: a selection made by Ctrl+A or a range is already in grid order, so one
      // merge pass over both lists finds every item without any lookups.
      let matched = 0;
      for (const item of items) {
        if (matched < chosenPaths.length && item.entry.path === chosenPaths[matched]) {
          matched += 1;
          take(item);
        }
      }
      if (matched < chosenPaths.length) {
        // Selected in another order (ctrl-clicks): mark positions through the index map.
        const marked = new Uint8Array(items.length);
        for (const path of chosenPaths) {
          const index = indexByPath.get(path);
          if (index !== undefined) marked[index] = 1;
        }
        request.photos.length = 0;
        request.folders.length = 0;
        items.forEach((item, index) => {
          if (marked[index] === 1) take(item);
        });
      }
      requestTrash(request);
      return;
    }
    case "r":
    case "R": {
      // Quick rotate: the selection if there is one, otherwise the focused photo.
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      event.preventDefault();
      const chosen =
        store.selectedPaths.length > 0
          ? store.selectedPaths
          : store.focusedPath
            ? [store.focusedPath]
            : [];
      const chosenSet = new Set(chosen);
      const photos = items.filter((item) => item.kind === "image" && chosenSet.has(itemPath(item)));
      const videoCount = photos.filter(
        (item) => item.kind === "image" && isVideoKind(item.entry.kind),
      ).length;
      const stills = photos.filter(
        (item) => item.kind === "image" && !isVideoKind(item.entry.kind),
      );
      const editable = stills.filter((item) => item.kind === "image" && item.entry.kind !== "gif");
      if (editable.length === 0) {
        if (videoCount > 0) {
          useToastStore.getState().show({ kind: "info", message: VIDEOS_LOCKED_MESSAGE });
        } else if (photos.length > 0) {
          useToastStore
            .getState()
            .show({ kind: "info", message: "GIF images can't be edited yet" });
        }
        return;
      }
      void rotatePhotos(editable.map(itemPath), !event.shiftKey, videoCount);
      return;
    }
    case "e":
    case "E": {
      // Edit the focused photo: opens it in the viewer, in edit mode.
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const item = items[currentIndex];
      if (!item || item.kind !== "image") return;
      event.preventDefault();
      if (isVideoKind(item.entry.kind)) {
        useToastStore.getState().show({ kind: "info", message: VIDEOS_LOCKED_MESSAGE });
        return;
      }
      if (item.entry.kind === "gif") {
        useToastStore.getState().show({ kind: "info", message: "GIF images can't be edited yet" });
        return;
      }
      const meta = metadata?.get(item.entry.path);
      store.openViewer(item.entry.path);
      if (meta) {
        useEditStore.getState().begin({
          path: item.entry.path,
          modifiedAtMs: item.entry.modifiedAtMs,
          width: meta.width,
          height: meta.height,
        });
      }
      return;
    }
    case " ":
      if (store.focusedPath) {
        event.preventDefault();
        store.toggleSelection(store.focusedPath);
      }
      return;
    case "Enter": {
      const item = items[currentIndex];
      if (!item) return;
      event.preventDefault();
      if (item.kind === "folder") {
        onOpenFolder(item.entry.path);
      } else {
        store.openViewer(item.entry.path);
      }
      return;
    }
    default:
  }
}
