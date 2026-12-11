import { useEffect } from "react";
import { useUIStore } from "@/stores/ui-store";

export function useGridZoom(scrollElement: HTMLDivElement | null) {
  // Ctrl+scroll and trackpad pinch (delivered as ctrl+wheel) zoom the grid. React's wheel
  // handlers are passive, so listen natively to be able to stop the page from scrolling.
  useEffect(() => {
    if (!scrollElement) return;

    const handleWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      useUIStore.getState().scaleThumbnailSize(Math.exp(-event.deltaY * 0.002));
    };

    scrollElement.addEventListener("wheel", handleWheel, { passive: false });
    return () => scrollElement.removeEventListener("wheel", handleWheel);
  }, [scrollElement]);
}
