import {
  useEffect,
  useEffectEvent,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from "react";
import { useEditStore } from "@/features/edit/edit-store";
import { usePaletteStore } from "@/features/palette/palette-store";
import type { VideoKeyHandler } from "@/features/viewer/video/types";
import { ZOOM_STEP } from "@/features/viewer/transform";
import { useUIStore } from "@/stores/ui-store";

/** Capture-phase ownership stays with the viewer, ahead of the grid and delegated video keys. */
export function useViewerKeyboard({
  backToGrid,
  infoOpenRef,
  setInfoOpen,
  showChrome,
  videoKeys,
  isVideo,
  step,
  trashCurrent,
  startEditing,
  rotateCurrent,
  zoomBy,
  resetFit,
}: {
  backToGrid: () => void;
  infoOpenRef: RefObject<boolean>;
  setInfoOpen: Dispatch<SetStateAction<boolean>>;
  showChrome: () => void;
  videoKeys: RefObject<VideoKeyHandler | null>;
  isVideo: boolean;
  step: (delta: number) => void;
  trashCurrent: () => Promise<void>;
  startEditing: () => void;
  rotateCurrent: (clockwise: boolean) => void;
  zoomBy: (factor: number) => void;
  resetFit: () => void;
}) {
  const returnToGrid = useEffectEvent(backToGrid);
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      // Edit mode owns the keyboard while it is open.
      if (useEditStore.getState().session) return;
      // The Settings dialog (a portal) owns the keyboard while it is open.
      // So do the keyboard shortcuts dialog and the command palette.
      if (
        useUIStore.getState().settingsOpen ||
        useUIStore.getState().shortcutsOpen ||
        usePaletteStore.getState().open
      )
        return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key === "Backspace" || event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (event.key === "Escape" && infoOpenRef.current) {
          showChrome();
          setInfoOpen(false);
        } else {
          // Don't wake hidden controls just to fade them back out.
          returnToGrid();
        }
        return;
      }
      showChrome();

      // Video keys belong to the player; file navigation, Delete, I and Escape keep their meaning.
      if (videoKeys.current?.(event)) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }

      switch (event.key) {
        case "ArrowLeft":
          if (isVideo) {
            event.preventDefault();
            event.stopPropagation();
            return;
          }
          event.preventDefault();
          event.stopPropagation();
          step(-1);
          return;
        case "PageUp":
          event.preventDefault();
          event.stopPropagation();
          step(-1);
          return;
        case "ArrowRight":
          if (isVideo) {
            event.preventDefault();
            event.stopPropagation();
            return;
          }
          event.preventDefault();
          event.stopPropagation();
          step(1);
          return;
        case "PageDown":
          event.preventDefault();
          event.stopPropagation();
          step(1);
          return;
        case "Delete":
          event.preventDefault();
          event.stopPropagation();
          void trashCurrent();
          return;
        case "e":
        case "E":
          event.preventDefault();
          event.stopPropagation();
          startEditing();
          return;
        case "r":
        case "R":
          event.preventDefault();
          event.stopPropagation();
          rotateCurrent(!event.shiftKey);
          return;
        case "i":
        case "I":
          event.preventDefault();
          event.stopPropagation();
          setInfoOpen((open) => !open);
          return;
        case "+":
        case "=":
          event.preventDefault();
          event.stopPropagation();
          zoomBy(ZOOM_STEP);
          return;
        case "-":
          event.preventDefault();
          event.stopPropagation();
          zoomBy(1 / ZOOM_STEP);
          return;
        case "0":
          event.preventDefault();
          event.stopPropagation();
          resetFit();
          return;
        default:
      }
    };

    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [
    resetFit,
    rotateCurrent,
    showChrome,
    startEditing,
    step,
    trashCurrent,
    zoomBy,
    isVideo,
    infoOpenRef,
    setInfoOpen,
    videoKeys,
  ]);
}
