import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { dragHandle, moveRect, type Handle, type Rect } from "@/features/edit/crop";
import {
  snapshotOf,
  useEditStore,
  type EditSession,
  type Snapshot,
} from "@/features/edit/edit-store";

interface Drag {
  kind: "move" | Handle;
  startX: number;
  startY: number;
  startRect: Rect;
  before: Snapshot;
}

/** One drag previews many crop positions, but commits a single undo step on release. */
export function useCropDrag(
  session: EditSession,
  crop: Rect,
  box: { width: number; height: number },
  visual: { width: number; height: number },
  ratio: number | null,
) {
  const store = useEditStore;
  const [dragging, setDragging] = useState(false);
  const drag = useRef<Drag | null>(null);

  const beginDrag = (event: ReactPointerEvent<HTMLElement>, kind: Drag["kind"]) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    drag.current = {
      kind,
      startX: event.clientX,
      startY: event.clientY,
      startRect: crop,
      before: snapshotOf(session),
    };
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragging(true);
  };

  const moveDrag = (event: ReactPointerEvent<HTMLElement>) => {
    const active = drag.current;
    if (!active) return;
    const dx = (event.clientX - active.startX) / box.width;
    const dy = (event.clientY - active.startY) / box.height;
    store
      .getState()
      .setCrop(
        active.kind === "move"
          ? moveRect(active.startRect, dx, dy)
          : dragHandle(active.startRect, active.kind, dx, dy, ratio, visual.width, visual.height),
      );
  };

  const endDrag = (event: ReactPointerEvent<HTMLElement>) => {
    const active = drag.current;
    if (!active) return;
    drag.current = null;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    const now = store.getState().session;
    const moved =
      now?.crop &&
      (now.crop.x !== active.startRect.x ||
        now.crop.y !== active.startRect.y ||
        now.crop.w !== active.startRect.w ||
        now.crop.h !== active.startRect.h);
    if (moved) store.getState().commitCrop(active.before);
  };

  return { dragging, beginDrag, moveDrag, endDrag };
}
