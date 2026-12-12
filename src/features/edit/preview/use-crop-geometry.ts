import { useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import { useEditStore } from "@/features/edit/edit-store";
import { cssTransform, visualSize } from "@/features/edit/transform";
import { fitScale, type Size } from "@/features/viewer/transform";
import { useElementSize } from "@/hooks/use-element-size";

// Match the viewer's top-3 / left-3. Both rows are h-10 with p-3 around them.
const GAP = 12;
const ROW = 40 + 2 * GAP;

/** Fit the photo between the controls, independently of the viewer's rail and the live crop. */
export function useCropGeometry(
  path: string,
  stage: Size,
  natural: Size | null,
  insets: { top: number; bottom: number },
  overhang = 0,
) {
  const [toolbarRef, toolbar] = useElementSize<HTMLDivElement>();
  const source = useEditStore(
    useShallow(({ session }) =>
      session?.path === path
        ? { width: session.width, height: session.height, transform: session.transform }
        : null,
    ),
  );
  return useMemo(() => {
    if (!source) return null;
    // A decoded rendition can be smaller than the original. Fit its pixels, but keep
    // aspect locks, nudges and output dimensions in the original's coordinate space.
    const display = natural ?? source;
    const fitted = visualSize(source.transform, display.width, display.height);
    // The viewer's measured area already excludes the rail and its top counterweight.
    // Reclaim both before reserving the edit rows. The bottom row can wrap.
    const bottom = toolbar.height || ROW;
    const room = {
      width: Math.max(0, stage.width - 2 * GAP),
      height: Math.max(0, stage.height + insets.top + insets.bottom - ROW - bottom),
    };
    const scale = fitScale(room, fitted);
    return {
      toolbarRef,
      rowTravel: Math.max(ROW, bottom) + overhang,
      offsetY: stage.height ? (ROW - bottom + insets.bottom - insets.top) / 2 : 0,
      source,
      visual: visualSize(source.transform, source.width, source.height),
      box: { width: fitted.width * scale, height: fitted.height * scale },
      scale,
      // Cancel restores the original orientation before the photo moves back to viewer Fit.
      uprightScale: fitScale(room, display),
      transform: cssTransform(source.transform),
    };
  }, [source, natural, stage, insets, toolbar.height, toolbarRef, overhang]);
}

export type CropGeometry = NonNullable<ReturnType<typeof useCropGeometry>>;
