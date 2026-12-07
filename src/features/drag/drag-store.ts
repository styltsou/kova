import { create } from "zustand";
import type { FileEntry } from "@/types/gallery";

/** Where a drop target lives: one folder can be a card in the grid and a row in the sidebar. */
export type DropZone = "grid" | "sidebar";

export interface DropTarget {
  folder: string;
  zone: DropZone;
  /** The ghost's scale over this target: a folder card's print size, or a small sidebar chip. */
  scale: number;
}

/** In hand; flying into a folder after the drop; going back to its tile after giving up. */
export type DragPhase = "holding" | "dropping" | "returning";

/** One photo in hand. */
export interface DragItem {
  entry: FileEntry;
  thumbnail: string;
  /** Where its tile stood from the grabbed one, in pixels, if it was on screen. */
  from: { x: number; y: number } | null;
}

export interface PhotoDrag {
  /** Tells this drag from a later one, while it is still flying in or back. */
  id: number;
  /** The grabbed photo first (the top of the stack), then the rest of the selection. */
  items: DragItem[];
  /** Screen point the photo is held at: under the pointer, or where it is flying to. */
  x: number;
  y: number;
  /** The screen point of the press that became this drag. */
  pressed: { x: number; y: number };
  /** Where on the photo it was grabbed, as fractions of its width and height. */
  grabX: number;
  grabY: number;
  /** The ghost's size in pixels at scale 1. */
  width: number;
  height: number;
  /** Scale that makes the ghost the size of its tile: its size while held over no target. */
  tileScale: number;
  over: DropTarget | null;
  /** Scale while between targets of one list (the sidebar, or the gap between folder cards). */
  between: number | null;
  phase: DragPhase;
  /** Returning, but the tile is gone (scrolled away): fade out instead. */
  vanish: boolean;
}

interface DragState {
  drag: PhotoDrag | null;
  /** Dropped photos whose move is still running; their tiles are hidden meanwhile. */
  leaving: string[];
  /** New path of a moved photo → the thumbnail it already had, shown until its own loads. */
  carried: Record<string, string>;
}

export const useDragStore = create<DragState>()(() => ({ drag: null, leaving: [], carried: {} }));

/** Whether the photo being dragged is over (or being dropped into) `folder` in `zone`. */
export const useIsDropTarget = (folder: string, zone: DropZone) =>
  useDragStore((state) => {
    const drag = state.drag;
    return (
      drag !== null &&
      drag.phase !== "returning" &&
      drag.over?.folder === folder &&
      drag.over.zone === zone
    );
  });

/** The photo at `path` is lifted from its tile (dragged) or on its way out (moving). */
export const useIsLifted = (path: string) =>
  useDragStore((state) =>
    state.leaving.includes(path)
      ? "leaving"
      : state.drag?.items.some((item) => item.entry.path === path)
        ? "lifted"
        : null,
  );
