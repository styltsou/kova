import { useEffect } from "react";
import { nudgeRect } from "@/features/edit/crop";
import { snapshotOf, useEditStore, visualDimensions } from "@/features/edit/edit-store";
import { useUIStore } from "@/stores/ui-store";
import type { SaveMode } from "@/types/gallery";

// Keyboard: Esc cancels, Enter / Ctrl+S saves over the original, Ctrl+Shift+S saves a copy,
// R / Shift+R rotate, M / Shift+M mirror (flip horizontally / vertically; H and V too), arrows
// nudge the crop (Shift = 10 px), Ctrl+Z / Ctrl+Shift+Z undo and redo edit steps. Captured and
// stopped so the viewer and grid never see these keys.
export function useEditKeyboard(
  active: boolean,
  save: (mode: SaveMode) => Promise<void>,
  cancel: () => void,
) {
  const store = useEditStore;
  useEffect(() => {
    if (!active) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      const current = store.getState().session;
      if (!current) return;
      // A dialog above edit mode (Settings, keyboard shortcuts) owns the keyboard while open.
      if (useUIStore.getState().settingsOpen || useUIStore.getState().shortcutsOpen) return;

      const modifier = event.ctrlKey || event.metaKey;
      const key = event.key.toLowerCase();
      const claim = () => {
        event.preventDefault();
        event.stopPropagation();
      };

      if (modifier && key === "z") {
        claim();
        if (event.shiftKey) store.getState().redo();
        else store.getState().undo();
        return;
      }
      if (modifier && key === "y") {
        claim();
        store.getState().redo();
        return;
      }
      if (modifier && key === "s") {
        claim();
        void save(event.shiftKey ? "copy" : "replace");
        return;
      }
      if (modifier || event.altKey) return;

      switch (event.key) {
        case "Escape":
          claim();
          cancel();
          return;
        case "Enter":
          claim();
          void save("replace");
          return;
        case "ArrowLeft":
        case "ArrowRight":
        case "ArrowUp":
        case "ArrowDown": {
          claim();
          if (!current.crop) return;
          const step = event.shiftKey ? 10 : 1;
          const { width, height } = visualDimensions(current);
          const dx = event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0;
          const dy = event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0;
          const before = snapshotOf(current);
          store.getState().setCrop(nudgeRect(current.crop, dx, dy, width, height));
          store.getState().commitCrop(before);
          return;
        }
        default:
      }

      if (key === "r") {
        claim();
        store.getState().apply(event.shiftKey ? "rotateCcw" : "rotateCw");
      } else if (key === "m") {
        claim();
        store.getState().apply(event.shiftKey ? "flipV" : "flipH");
      } else if (key === "h") {
        claim();
        store.getState().apply("flipH");
      } else if (key === "v") {
        claim();
        store.getState().apply("flipV");
      }
    };

    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [active, cancel, save, store]);
}
