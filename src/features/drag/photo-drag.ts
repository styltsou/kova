import {
  useDragStore,
  type DragItem,
  type DropTarget,
  type PhotoDrag,
} from "@/features/drag/drag-store";
import { movePhotos } from "@/features/trash/actions/move";
import { parentFolder } from "@/lib/format";
import type { FileEntry } from "@/types/gallery";

/**
 * Dragging a photo onto a folder, built on pointer events. The HTML drag-and-drop API is not
 * used: Tauri's own handler for files dropped from outside the window takes those events.
 * Anything with `data-drop-folder="<path>"` and `data-drop-zone` takes a drop.
 * See docs/interaction.md.
 */

/** How far the pointer travels before a press becomes a drag. */
export const DRAG_THRESHOLD_PX = 6;
/** The ghost's longer side at scale 1; it is drawn scaled to its tile or its target. */
export const GHOST_SIZE_PX = 132;
/** The ghost's longer side over a sidebar row. */
const SIDEBAR_GHOST_PX = 44;
/** A folder card's prints, as shares of the card (`Print` in FolderTile): the ghost's size there. */
/** How long the stack keeps a folder card's size after leaving it, so crossing the gap to the next
 * card does not make it grow and shrink again. */
const CARD_GAP_HOLD_MS = 120;
const PRINT_WIDTH = 0.46;
const PRINT_HEIGHT = 0.5;
/** How long the ghost takes to fly into a folder or back to its tile. Matches DragGhost. */
export const GHOST_SETTLE_MS = 200;

interface Source {
  /** The grabbed photo and its tile. */
  entry: FileEntry;
  thumbnail: string;
  tile: HTMLElement;
  /** The rest of the selection, when the grabbed photo is part of one. */
  others: { entry: FileEntry; thumbnail: string; tile: HTMLElement | null }[];
}

interface Hit extends DropTarget {
  element: HTMLElement;
}

/** `from` are the folders of the photos in hand: one they are all in already takes no drop. */
function targetAt(x: number, y: number, from: Set<string>): Hit | null {
  const element = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-drop-folder]");
  const folder = element?.dataset.dropFolder;
  if (!element || folder === undefined || (from.size === 1 && from.has(folder))) return null;
  if (element.dataset.dropZone === "sidebar") {
    return { folder, zone: "sidebar", scale: SIDEBAR_GHOST_PX / GHOST_SIZE_PX, element };
  }
  const rect = element.getBoundingClientRect();
  const print = Math.max(rect.width * PRINT_WIDTH, rect.height * PRINT_HEIGHT);
  return { folder, zone: "grid", scale: (print || GHOST_SIZE_PX) / GHOST_SIZE_PX, element };
}

let lastId = 0;

/** Call on a primary-button press on a photo tile. Does nothing unless the pointer then moves. */
export function pressPhoto(press: { clientX: number; clientY: number }, source: Source): void {
  const { entry, tile, others } = source;
  const all = [entry, ...others.map((other) => other.entry)];
  const from = new Set(all.map((photo) => parentFolder(photo.path)));
  const { clientX: startX, clientY: startY } = press;
  /** The press has become a drag; stays true after the drag ends, to swallow its click. */
  let dragged = false;
  /** The photo is in hand: the release, Escape or a lost pointer ends that. */
  let holding = false;
  let grab = { x: 0.5, y: 0.5 };
  let settle: number | undefined;
  const id = ++lastId;
  /** Change this drag, never a later one. */
  const setDrag = (change: Partial<PhotoDrag>) =>
    useDragStore.setState((state) =>
      state.drag?.id === id ? { drag: { ...state.drag, ...change } } : state,
    );

  const tileGeometry = () => {
    if (!tile.isConnected) return null;
    const rect = tile.getBoundingClientRect();
    return {
      rect,
      scale: Math.max(rect.width, rect.height) / GHOST_SIZE_PX,
      x: rect.left + grab.x * rect.width,
      y: rect.top + grab.y * rect.height,
    };
  };

  /** Let the ghost finish its flight, then put it away. */
  const settleThen = (after?: () => void) => {
    holding = false;
    window.clearTimeout(settle);
    settle = window.setTimeout(() => {
      // A new drag may have started meanwhile: put away only this one.
      if (useDragStore.getState().drag?.id === id) {
        delete document.body.dataset.photoDrag;
        useDragStore.setState({ drag: null });
      }
      after?.();
    }, GHOST_SETTLE_MS);
  };

  /** Give up: the photo goes back to its tile. */
  const putBack = () => {
    if (!holding) return;
    const home = tileGeometry();
    setDrag(
      home
        ? { phase: "returning", over: null, x: home.x, y: home.y, tileScale: home.scale }
        : { phase: "returning", over: null, vanish: true },
    );
    settleThen();
  };

  const dropInto = (target: Hit) => {
    const rect = target.element.getBoundingClientRect();
    // Into the folder's mouth on a card; the middle of a sidebar row.
    const y = rect.top + rect.height * (target.zone === "grid" ? 0.42 : 0.5);
    const { folder, zone, scale } = target;
    setDrag({ phase: "dropping", over: { folder, zone, scale }, x: rect.left + rect.width / 2, y });
    // Those already in that folder stay. The grabbed photo moves last, so it ends up in front.
    const photos = useDragStore.getState().drag?.items ?? [];
    const moves = photos
      .filter((item) => parentFolder(item.entry.path) !== target.folder)
      .reverse();
    const newPath = (item: DragItem) => `${target.folder}/${item.entry.name}`;
    useDragStore.setState((state) => ({
      leaving: moves.map((item) => item.entry.path),
      carried: {
        ...state.carried,
        ...Object.fromEntries(moves.map((item) => [newPath(item), item.thumbnail])),
      },
    }));
    const moving = movePhotos(
      moves.map((item) => item.entry),
      target.folder,
    );
    settleThen(() => {
      void moving.then((moved) => {
        const done = new Set(moved);
        const arrived = new Set(
          moves.filter((item) => done.has(item.entry.path)).map((item) => newPath(item)),
        );
        useDragStore.setState((state) => {
          const carried = { ...state.carried };
          for (const item of moves) {
            if (!arrived.has(newPath(item))) delete carried[newPath(item)];
          }
          const ours = new Set(moves.map((item) => item.entry.path));
          return { leaving: state.leaving.filter((path) => !ours.has(path)), carried };
        });
      });
    });
  };

  const swallowClick = (event: Event) => {
    event.stopPropagation();
    event.preventDefault();
  };

  const stop = () => {
    window.clearTimeout(recheck);
    window.removeEventListener("pointermove", onMove, true);
    window.removeEventListener("pointerup", onUp, true);
    window.removeEventListener("pointercancel", onCancel, true);
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("blur", onCancel);
    if (dragged) {
      // The release of a drag must not also open or select the tile it started on.
      window.addEventListener("click", swallowClick, true);
      window.setTimeout(() => window.removeEventListener("click", swallowClick, true), 0);
    }
  };

  const onMove = (event: PointerEvent) => {
    if (event.buttons === 0) {
      onCancel();
      return;
    }
    const { clientX: x, clientY: y } = event;
    if (!dragged) {
      if (Math.hypot(x - startX, y - startY) < DRAG_THRESHOLD_PX) return;
      dragged = true;
      holding = true;
      const rect = tile.getBoundingClientRect();
      grab = {
        x: rect.width > 0 ? (startX - rect.left) / rect.width : 0.5,
        y: rect.height > 0 ? (startY - rect.top) / rect.height : 0.5,
      };
      const long = Math.max(rect.width, rect.height);
      const fit = long > 0 ? GHOST_SIZE_PX / long : 1;
      document.body.dataset.photoDrag = "";
      window.getSelection()?.removeAllRanges();
      useDragStore.setState({
        drag: {
          id,
          items: [
            { entry, thumbnail: source.thumbnail, from: null },
            ...others.map((other) => {
              const at = other.tile?.getBoundingClientRect();
              return {
                entry: other.entry,
                thumbnail: other.thumbnail,
                from: at ? { x: at.left - rect.left, y: at.top - rect.top } : null,
              };
            }),
          ],
          pressed: { x: startX, y: startY },
          x,
          y,
          grabX: grab.x,
          grabY: grab.y,
          width: rect.width > 0 ? rect.width * fit : GHOST_SIZE_PX,
          height: rect.height > 0 ? rect.height * fit : GHOST_SIZE_PX,
          tileScale: long > 0 ? long / GHOST_SIZE_PX : 1,
          over: null,
          between: null,
          phase: "holding",
          vanish: false,
        },
      });
    }
    if (!holding) return;
    follow(x, y);
  };

  /** The last folder card the stack was over, and when it left it. */
  let lastCard: { scale: number; left: number } | null = null;
  let recheck: number | undefined;

  /** Where the stack is and what size it takes there. Between targets of the same list it keeps
   * their size: anywhere over the sidebar, and for a moment in the gap between folder cards. */
  const follow = (x: number, y: number) => {
    window.clearTimeout(recheck);
    const hit = targetAt(x, y, from);
    let between: number | null = null;
    if (hit?.zone === "grid") {
      lastCard = { scale: hit.scale, left: 0 };
    } else if (!hit) {
      const under = document.elementFromPoint(x, y);
      if (under?.closest('[data-drop-region="sidebar"]')) {
        between = SIDEBAR_GHOST_PX / GHOST_SIZE_PX;
      } else if (lastCard && !under?.closest("[data-gallery-index]")) {
        // In a gap: hold the card's size briefly. Over a photo or past the wait, it is lost.
        const now = performance.now();
        if (lastCard.left === 0) lastCard.left = now;
        const remaining = CARD_GAP_HOLD_MS - (now - lastCard.left);
        if (remaining > 0) {
          between = lastCard.scale;
          recheck = window.setTimeout(() => {
            if (holding) follow(x, y);
          }, remaining);
        } else {
          lastCard = null;
        }
      } else {
        lastCard = null;
      }
    }
    if (hit?.zone === "sidebar") lastCard = null;
    setDrag({
      x,
      y,
      over: hit ? { folder: hit.folder, zone: hit.zone, scale: hit.scale } : null,
      between,
    });
  };

  const onUp = (event: PointerEvent) => {
    stop();
    if (!holding) return;
    const target = targetAt(event.clientX, event.clientY, from);
    if (target) dropInto(target);
    else putBack();
  };

  const onCancel = () => {
    stop();
    putBack();
  };

  const onKey = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || !holding) return;
    // Escape gives up the drag only; it does not also clear the selection. The release that
    // follows is still swallowed.
    event.preventDefault();
    event.stopImmediatePropagation();
    putBack();
  };

  window.addEventListener("pointermove", onMove, true);
  window.addEventListener("pointerup", onUp, true);
  window.addEventListener("pointercancel", onCancel, true);
  window.addEventListener("keydown", onKey, true);
  window.addEventListener("blur", onCancel);
}
