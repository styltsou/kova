import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { itemPath, type GalleryItem } from "@/features/grid/items";
import { useEditStore } from "@/features/edit/edit-store";
import { undoLastAction } from "@/features/trash/actions";
import { isEditableTarget } from "@/lib/shortcuts";
import { THUMBNAIL_STEP, useUIStore } from "@/stores/ui-store";

interface AppShortcutOptions {
  items: GalleryItem[];
  onOpenFolder: () => void;
}

/**
 * Window-level shortcuts that are not tied to the grid's own keyboard navigation.
 * Grid navigation (arrows, Home/End, Enter, Space) lives in `GalleryView`.
 */
export function useAppShortcuts({ items, onOpenFolder }: AppShortcutOptions): void {
  const queryClient = useQueryClient();

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const store = useUIStore.getState();
      const modifier = event.ctrlKey || event.metaKey;
      const key = event.key.toLowerCase();

      if (modifier && key === "o") {
        event.preventDefault();
        onOpenFolder();
        return;
      }

      // Settings is global: it opens over the grid and the viewer, and toggles closed again.
      // The viewer and edit mode ignore keys while it is open.
      if (modifier && event.key === ",") {
        event.preventDefault();
        store.setSettingsOpen(!store.settingsOpen);
        return;
      }

      // Undo the last move to Trash, from the grid or the viewer.
      // (While editing, Ctrl+Z undoes an edit step instead; the edit UI handles it first.)
      if (modifier && !event.shiftKey && key === "z" && !useEditStore.getState().session) {
        event.preventDefault();
        void undoLastAction();
        return;
      }

      // The viewer owns the keyboard while it is open.
      if (store.viewerPath) return;

      if (isEditableTarget(event.target)) return;

      if (modifier && (key === "1" || key === "2")) {
        event.preventDefault();
        store.setViewMode(key === "1" ? "folders" : "allPhotos");
        return;
      }

      if (modifier && key === "b") {
        event.preventDefault();
        store.toggleSidebar();
        return;
      }

      if (modifier && key === "a") {
        if (items.length === 0) return;
        event.preventDefault();
        store.selectAll(items.map(itemPath));
        return;
      }

      if (key === "escape") {
        if (store.selectedPaths.length === 0) return;
        event.preventDefault();
        store.clearSelection();
        return;
      }

      if (modifier && (event.key === "=" || event.key === "+")) {
        event.preventDefault();
        store.setThumbnailSize(store.thumbnailSize + THUMBNAIL_STEP);
        return;
      }

      if (modifier && event.key === "-") {
        event.preventDefault();
        store.setThumbnailSize(store.thumbnailSize - THUMBNAIL_STEP);
        return;
      }

      if (modifier && event.key === "0") {
        event.preventDefault();
        store.resetThumbnailSize();
        return;
      }

      if (event.altKey && event.key === "ArrowLeft") {
        event.preventDefault();
        store.goBack();
        return;
      }

      if (event.altKey && event.key === "ArrowRight") {
        event.preventDefault();
        store.goForward();
        return;
      }

      if (event.altKey && event.key === "ArrowUp") {
        event.preventDefault();
        store.goUp();
        return;
      }

      if (event.key === "F5" && !event.shiftKey) {
        event.preventDefault();
        if (store.viewMode === "allPhotos") store.refreshTree();
        else void queryClient.invalidateQueries({ queryKey: ["folder", store.currentFolder] });
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [items, onOpenFolder, queryClient]);
}
