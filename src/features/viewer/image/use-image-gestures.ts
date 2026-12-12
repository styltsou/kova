import { useEffect, useRef } from "react";
import type { MouseEvent, PointerEvent, RefObject } from "react";
import { clampOffset, type Point } from "@/features/viewer/transform";
import type { ImageTransform } from "@/features/viewer/image/use-image-transform";

/** The stage stays still while the media area flies between the tile and Fit. */
export function useImageGestures({
  transform,
  stageRef,
  mediaAreaRef,
  showChrome,
  editing,
}: {
  transform: ImageTransform;
  stageRef: RefObject<HTMLDivElement | null>;
  mediaAreaRef: RefObject<HTMLDivElement | null>;
  showChrome: () => void;
  editing: boolean;
}) {
  const { geometry, zoomTo, natural, current, fit, setView, overflow, view, resetFit, container } =
    transform;

  // Vertical scrolling and pinch zoom at the pointer. React's wheel handlers are passive,
  // so listen natively to prevent the webview from handling the gesture.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || editing) return;

    const handleWheel = (event: WheelEvent) => {
      const { current: transform, natural: image, overflow: insets } = geometry.current;
      if (!image || event.deltaY === 0) return;

      event.preventDefault();
      // The stage stays still even if this wheel event interrupts the photo's entrance.
      const rect = stage.getBoundingClientRect();
      const anchor = {
        x: event.clientX - rect.left - rect.width / 2,
        y: event.clientY - rect.top - (rect.height + insets.top) / 2,
      };
      zoomTo(transform.scale * Math.exp(-event.deltaY * 0.0025), anchor);
    };

    stage.addEventListener("wheel", handleWheel, { passive: false });
    return () => stage.removeEventListener("wheel", handleWheel);
  }, [zoomTo, stageRef, geometry, editing]);

  // Dragging pans the zoomed image.
  const drag = useRef<{ pointer: number; start: Point; origin: Point } | null>(null);
  useEffect(() => {
    if (!editing || !drag.current) return;
    const stage = stageRef.current;
    const { pointer } = drag.current;
    drag.current = null;
    if (stage?.hasPointerCapture(pointer)) stage.releasePointerCapture(pointer);
  }, [editing, stageRef]);
  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (editing || event.button !== 0 || !natural) return;
    drag.current = {
      pointer: event.pointerId,
      start: { x: event.clientX, y: event.clientY },
      origin: current.offset,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (editing) return;
    showChrome();
    const active = drag.current;
    if (!active || active.pointer !== event.pointerId || !natural) return;
    if (current.scale <= fit + 1e-6) return;

    setView({
      scale: current.scale,
      offset: clampOffset(
        {
          x: active.origin.x + event.clientX - active.start.x,
          y: active.origin.y + event.clientY - active.start.y,
        },
        current.scale,
        container,
        natural,
        overflow,
      ),
    });
  };
  const endDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointer === event.pointerId) {
      drag.current = null;
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    }
  };

  // Opening on a single click means the second click of a double-click lands on the viewer;
  // ignore it so a double-click on a tile does not also zoom the image.
  const openedAt = useRef(Date.now());
  const handleDoubleClick = (event: MouseEvent<HTMLDivElement>) => {
    if (editing || !natural || Date.now() - openedAt.current < 500) return;
    if (view) {
      resetFit();
      return;
    }
    if (fit >= 1) return;
    const rect = (mediaAreaRef.current ?? event.currentTarget).getBoundingClientRect();
    zoomTo(1, {
      x: event.clientX - rect.left - rect.width / 2,
      y: event.clientY - rect.top - rect.height / 2,
    });
  };

  return { handlePointerDown, handlePointerMove, endDrag, handleDoubleClick };
}
