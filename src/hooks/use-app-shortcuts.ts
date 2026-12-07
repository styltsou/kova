import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { itemPath, type GalleryItem } from "@/features/grid/items";
import { useEditStore } from "@/features/edit/edit-store";
import { openSearch } from "@/features/search/open-search";
import { useSearchStore } from "@/features/search/search-store";
import { undoLastAction } from "@/features/trash/actions";
import { isEditableTarget } from "@/lib/shortcuts";
import { useUIStore } from "@/stores/ui-store";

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

      // Find photos: opens search (or its setup), or returns to the search field. Settings and
      // other dialogs keep the key.
      if (modifier && key === "f" && !event.shiftKey && !event.altKey) {
        if (store.settingsOpen || useSearchStore.getState().setupOpen) return;
        event.preventDefault();
        void openSearch();
        return;
      }

      if (isEditableTarget(event.target)) return;
      const search = useSearchStore.getState();

      if (modifier && (key === "1" || key === "2")) {
        event.preventDefault();
        // Leaving search returns to the folder; then the chosen view applies.
        search.leave();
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

      // Escape clears the selection first; in search, the next one leaves it (approved
      // 2026-12-07). Dialogs and menus handle their own Escape before it gets here.
      if (key === "escape") {
        if (store.selectedPaths.length > 0) {
          event.preventDefault();
          store.clearSelection();
          return;
        }
        const inPopup =
          event.target instanceof Element &&
          event.target.closest('[role="menu"], [role="dialog"], [role="listbox"]') !== null;
        if (search.active && !inPopup && !store.settingsOpen && !search.setupOpen) {
          event.preventDefault();
          search.leave();
        }
        return;
      }

      if (modifier && (event.key === "=" || event.key === "+")) {
        event.preventDefault();
        store.stepGridZoom(1);
        return;
      }

      if (modifier && event.key === "-") {
        event.preventDefault();
        store.stepGridZoom(-1);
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
        if (search.active) search.refresh();
        else if (store.viewMode === "allPhotos") store.refreshTree();
        else void queryClient.invalidateQueries({ queryKey: ["folder", store.currentFolder] });
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [items, onOpenFolder, queryClient]);
}
