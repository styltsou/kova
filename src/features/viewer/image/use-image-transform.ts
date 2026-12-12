import { useCallback, useMemo, useRef, useState } from "react";
import { clampOffset, fitScale, zoomAt } from "@/features/viewer/transform";
import type { Point, Size, ViewTransform } from "@/features/viewer/transform";

/** null means Fit: it follows resizes without changing the saved zoom/pan model. */
export function useImageTransform(container: Size, railVisible: boolean, isVideo: boolean) {
  const [view, setView] = useState<ViewTransform | null>(null);
  const [natural, setNatural] = useState<Size | null>(null);
  const fit = natural ? fitScale(container, natural) : 1;
  // Keep the fitted rectangle stable; zoomed photos may paint and pan into its chrome insets.
  const overflow = useMemo(
    () => (railVisible && !isVideo ? { top: 40, bottom: 84 } : { top: 0, bottom: 0 }),
    [railVisible, isVideo],
  );
  const current: ViewTransform = useMemo(() => {
    if (!view || !natural) return { scale: fit, offset: { x: 0, y: 0 } };
    return {
      scale: view.scale,
      offset: clampOffset(view.offset, view.scale, container, natural, overflow),
    };
  }, [view, natural, fit, container, overflow]);

  // Event handlers registered once read the latest geometry through a ref.
  const geometry = useRef({ current, container, natural, fit, overflow });
  geometry.current = { current, container, natural, fit, overflow };

  const zoomTo = useCallback((nextScale: number, anchor: Point = { x: 0, y: 0 }) => {
    const {
      current: transform,
      container: box,
      natural: image,
      overflow: insets,
    } = geometry.current;
    if (!image) return;
    setView(zoomAt(transform, nextScale, anchor, box, image, insets));
  }, []);

  const zoomBy = useCallback(
    (factor: number, anchor?: Point) => {
      zoomTo(geometry.current.current.scale * factor, anchor);
    },
    [zoomTo],
  );
  const resetFit = useCallback(() => setView(null), []);
  const [editOverhang, setEditOverhang] = useState(0);
  const fitForEdit = useCallback(() => {
    // Both rows enter from beyond the furthest edge of a zoomed, possibly panned photo.
    const { natural, current, container, overflow } = geometry.current;
    const extra = ((natural?.height ?? 0) * current.scale - container.height) / 2;
    setEditOverhang(
      Math.max(
        0,
        extra - current.offset.y - overflow.top,
        extra + current.offset.y - overflow.bottom,
      ),
    );
    resetFit();
  }, [resetFit]);

  return {
    container,
    view,
    setView,
    natural,
    setNatural,
    fit,
    overflow,
    current,
    geometry,
    zoomTo,
    zoomBy,
    resetFit,
    fitForEdit,
    editOverhang,
  };
}

export type ImageTransform = ReturnType<typeof useImageTransform>;
