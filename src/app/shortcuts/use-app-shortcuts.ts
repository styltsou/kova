import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { copyPhotos } from "@/features/grid/actions/copy-photo";
import { duplicatePhotos, pasteIntoFolder } from "@/features/grid/actions/copy-actions";
import { itemPath, type GalleryItem } from "@/features/grid/items";
import { useEditStore } from "@/features/edit/edit-store";
import { useFolderActionStore } from "@/features/folders/folder-action-store";
import { useTrashConfirmStore } from "@/features/trash/trash-confirm-store";
import { usePaletteStore } from "@/features/palette/palette-store";
import { openSearch } from "@/features/search/open-search";
import { resultsShown, useSearchStore } from "@/features/search/search-store";
import { undoLastAction } from "@/features/trash/actions/undo";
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
    function handleHistoryClick(event: MouseEvent) {
      // Mouse side buttons are Back (3) and Forward (4) in the webview.
      if (event.defaultPrevented || (event.button !== 3 && event.button !== 4)) return;
      event.preventDefault();
      const store = useUIStore.getState();
      if (
        store.settingsOpen ||
        store.shortcutsOpen ||
        useSearchStore.getState().setupOpen ||
        usePaletteStore.getState().open ||
        useFolderActionStore.getState().request ||
        useTrashConfirmStore.getState().request
      ) {
        return;
      }
      if (event.button === 3) store.goBack();
      else store.goForward();
    }

    window.addEventListener("auxclick", handleHistoryClick);
    return () => window.removeEventListener("auxclick", handleHistoryClick);
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (useFolderActionStore.getState().request || useTrashConfirmStore.getState().request)
        return;
      const store = useUIStore.getState();

      // Keyboard shortcuts is a modal like Settings: while it is open it owns the keyboard,
      // except for its own toggle.
      if (store.shortcutsOpen) {
        if (
          (event.ctrlKey || event.metaKey) &&
          !event.shiftKey &&
          !event.altKey &&
          event.key === "/"
        ) {
          event.preventDefault();
          if (!event.repeat) store.setShortcutsOpen(false);
        }
        return;
      }

      // Command palette: Ctrl+K or Ctrl+P, in the grid and the viewer. While it is open it owns
      // the keyboard. Edit mode, Settings and the search setup keep their keys.
      const palette = usePaletteStore.getState();
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.shiftKey &&
        !event.altKey &&
        (event.key.toLowerCase() === "k" || event.key.toLowerCase() === "p")
      ) {
        event.preventDefault();
        const busy =
          store.settingsOpen ||
          useSearchStore.getState().setupOpen ||
          useEditStore.getState().session !== null;
        if (!event.repeat && (palette.open || !busy)) palette.setOpen(!palette.open);
        return;
      }
      if (palette.open) return;
      const modifier = event.ctrlKey || event.metaKey;
      const key = event.key.toLowerCase();

      // The keyboard map opens over the grid, the viewer and edit mode. Settings, the setup
      // dialog and the palette take their keys first.
      if (modifier && !event.shiftKey && !event.altKey && key === "/") {
        if (store.settingsOpen || useSearchStore.getState().setupOpen) return;
        event.preventDefault();
        if (!event.repeat) store.setShortcutsOpen(true);
        return;
      }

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

      // Find photos: opens the search field (or its setup), or closes it when open. Settings and
      // other dialogs keep the key.
      if (modifier && key === "f" && !event.shiftKey && !event.altKey) {
        if (store.settingsOpen || useSearchStore.getState().setupOpen) return;
        event.preventDefault();
        if (event.repeat) return;
        if (useSearchStore.getState().active) useSearchStore.getState().leave();
        else void openSearch();
        return;
      }

      if (isEditableTarget(event.target)) return;
      const search = useSearchStore.getState();

      if (modifier && !event.shiftKey && !event.altKey && (key === "1" || key === "2")) {
        if (event.repeat || store.settingsOpen || search.setupOpen) return;
        event.preventDefault();
        if (key === "1") {
          // Leaving search returns to the folder; then toggle its browse mode.
          search.leave();
          store.setViewMode(store.viewMode === "folders" ? "allPhotos" : "folders");
        } else {
          store.setLayout(store.layout === "grid" ? "masonry" : "grid");
        }
        return;
      }

      if (modifier && key === "b") {
        event.preventDefault();
        store.toggleSidebar();
        return;
      }

      // F2 renames the one selected or focused item, as its menu item does.
      if (event.key === "F2" && !modifier && !event.shiftKey && !event.altKey) {
        const target =
          store.selectedPaths.length === 1
            ? store.selectedPaths[0]
            : store.selectedPaths.length === 0
              ? store.focusedPath
              : null;
        const item = items.find((candidate) => itemPath(candidate) === target);
        if (!item) return;
        event.preventDefault();
        const rename = useFolderActionStore.getState().open;
        if (item.kind === "image") rename("renameMedia", item.entry.path, item.entry.name);
        else rename("rename", item.entry.path, item.entry.name);
        return;
      }

      // Copy the selected photos and videos (or the focused one) to the clipboard as files.
      // Folders in the selection are left out, as Duplicate leaves them.
      if (modifier && key === "c" && !event.shiftKey && !event.altKey) {
        const chosen = new Set(
          store.selectedPaths.length > 0
            ? store.selectedPaths
            : store.focusedPath
              ? [store.focusedPath]
              : [],
        );
        const entries = items.flatMap((item) =>
          item.kind === "image" && chosen.has(item.entry.path) ? [item.entry] : [],
        );
        if (entries.length === 0) return;
        event.preventDefault();
        if (!event.repeat) copyPhotos(entries);
        return;
      }

      // Duplicate the selected photos, or the focused one: copies next to them, selected after.
      if (modifier && !event.shiftKey && !event.altKey && key === "d") {
        if (store.settingsOpen || search.setupOpen) return;
        event.preventDefault();
        if (event.repeat) return;
        const chosen = new Set(
          store.selectedPaths.length > 0
            ? store.selectedPaths
            : store.focusedPath
              ? [store.focusedPath]
              : [],
        );
        const entries = items.flatMap((item) =>
          item.kind === "image" && chosen.has(item.entry.path) ? [item.entry] : [],
        );
        void duplicatePhotos(entries);
        return;
      }

      // Paste the clipboard's photos and videos into the open folder. Results and the search
      // field have no folder of their own; text fields keep their own paste (handled above).
      if (modifier && !event.shiftKey && !event.altKey && key === "v") {
        if (store.settingsOpen || search.setupOpen) return;
        event.preventDefault();
        if (event.repeat || !store.currentFolder || resultsShown(search)) return;
        void pasteIntoFolder(store.currentFolder);
        return;
      }

      if (modifier && key === "a") {
        if (items.length === 0) return;
        event.preventDefault();
        store.selectAll(items.map(itemPath));
        return;
      }

      // Search closes directly. Dialogs and menus handle their own Escape before it gets here.
      if (key === "escape") {
        const inPopup =
          event.target instanceof Element &&
          event.target.closest('[role="menu"], [role="dialog"], [role="listbox"]') !== null;
        if (search.active && !inPopup && !store.settingsOpen && !search.setupOpen) {
          event.preventDefault();
          search.leave();
        } else if (!inPopup && store.selectedPaths.length > 0) {
          event.preventDefault();
          store.clearSelection();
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
        if (resultsShown(search)) search.refresh();
        else if (store.viewMode === "allPhotos") store.refreshTree();
        else {
          void queryClient.invalidateQueries({ queryKey: ["folder", store.currentFolder] });
          void queryClient.invalidateQueries({ queryKey: ["folder-summary"] });
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [items, onOpenFolder, queryClient]);
}
