import { useCallback, useRef } from "react";

import { useCropGeometry } from "@/features/edit/preview/use-crop-geometry";
import { useImageTransform } from "@/features/viewer/image/use-image-transform";
import { useElementSize } from "@/hooks/use-element-size";

/**
 * The viewer's stage: its measured size, the zoom/pan geometry, and the crop geometry of the
 * photo being edited. The element refs are shared, so the measured box is the media area.
 */
export function useViewerStage({
  path,
  railVisible,
  isVideo,
}: {
  path: string;
  railVisible: boolean;
  isVideo: boolean;
}) {
  const [measureRef, container] = useElementSize<HTMLDivElement>();
  const stageRef = useRef<HTMLDivElement | null>(null);
  const mediaAreaRef = useRef<HTMLDivElement | null>(null);
  const setMediaAreaRef = useCallback(
    (node: HTMLDivElement | null) => {
      measureRef(node);
      mediaAreaRef.current = node;
    },
    [measureRef],
  );
  const transform = useImageTransform(container, railVisible, isVideo);
  const edit = useCropGeometry(
    path,
    container,
    transform.natural,
    transform.overflow,
    transform.editOverhang,
  );
  return {
    container,
    stageRef,
    mediaAreaRef,
    setMediaAreaRef,
    transform,
    edit,
    editing: edit !== null,
  };
}
