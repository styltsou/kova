import { useEffectEvent, useLayoutEffect, useRef, type RefObject } from "react";
import { EASE_OUT } from "@/lib/motion/motion";
import { fitScale, type Size } from "./transform";

const timing = { easing: `cubic-bezier(${EASE_OUT.join(",")})`, fill: "both" } as const;
const fitted = { transform: "translate(0px, 0px) scale(1)", clipPath: "inset(0px round 0px)" };

// Both layers are centred on the media area. The area holds the fitted preview; the decoded
// image's own box is natural size, with zoom and pan applied by its transform.
function tileFrame(area: DOMRect, tile: HTMLElement, size: Size | undefined, box: Size = area) {
  const thumb = tile.querySelector("img");
  if (!thumb?.naturalWidth || !thumb.naturalHeight || !area.width || !area.height) return;
  const rect = tile.getBoundingClientRect();
  const viewport = tile.closest('[role="region"]')?.getBoundingClientRect() ?? area;
  if (!rect.width || !rect.height || rect.bottom <= viewport.top || rect.top >= viewport.bottom)
    return;

  const width = size?.width ?? thumb.naturalWidth;
  const height = size?.height ?? thumb.naturalHeight;
  if (width <= 0 || height <= 0) return;
  // Without metadata the placeholder uses object-contain, including upscaling.
  const fit = size ? fitScale(box, size) : Math.min(box.width / width, box.height / height);
  const scale = Math.max(rect.width / width, rect.height / height) / fit;
  const x = rect.left - area.left + (rect.width - area.width) / 2;
  const y = rect.top - area.top + (rect.height - area.height) / 2;
  const insetX = (box.width - rect.width / scale) / 2;
  const insetY = (box.height - rect.height / scale) / 2;
  const radius = parseFloat(getComputedStyle(tile).borderTopLeftRadius) || 0;
  return {
    transform: `translate(${x}px, ${y}px) scale(${scale})`,
    clipPath: `inset(${insetY}px ${insetX}px round ${radius / scale}px)`,
  };
}

// Include the tools in the title bar. Sample all controls before starting any animation:
// a quick return can interrupt their CSS entrance, even after the photo has settled.
function controlExits() {
  return Array.from(document.querySelectorAll(".viewer-chrome, .viewer-rail"), (node) => {
    const style = getComputedStyle(node);
    const frames: PropertyIndexedKeyframes = { opacity: [Number(style.opacity), 0] };
    if (node.classList.contains("viewer-rail")) {
      frames.transform = [style.transform, "translateY(100%)"];
    }
    return { node, frames };
  });
}

interface ViewerTransition {
  mediaRef: RefObject<HTMLDivElement | null>;
  src: string | null;
  size: Size | undefined;
  fromTile: boolean;
  atFit: boolean;
  close: () => void;
}

export function useViewerTransition({
  mediaRef,
  src,
  size,
  fromTile,
  atFit,
  close,
}: ViewerTransition) {
  const running = useRef<Animation[]>([]);
  const closing = useRef(false);

  function cancel() {
    for (const animation of running.current) animation.cancel();
    running.current = [];
    closing.current = false;
  }

  function play(opening: boolean) {
    const area = mediaRef.current;
    const viewer = area?.closest<HTMLElement>('[role="dialog"]');
    if (!viewer || !area?.animate) {
      if (!opening) close();
      return;
    }

    // Sample an interrupted entrance before measuring the untransformed destination.
    const interrupted = running.current.length > 0;
    const style = interrupted ? getComputedStyle(area) : null;
    const start =
      style && style.transform !== "none"
        ? { transform: style.transform, clipPath: style.clipPath }
        : fitted;
    const background = viewer.querySelector(".viewer-background");
    const backdropOpacity =
      interrupted && background ? Number(getComputedStyle(background).opacity) : 1;
    const viewerOpacity = interrupted ? Number(getComputedStyle(viewer).opacity) : 1;
    cancel();
    closing.current = !opening;

    const tile = document.querySelector<HTMLElement>("[data-viewer-tile]");
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    // After zooming, animate the decoded image itself. Its inline transform already includes
    // the clamped pan, and its pixels can extend beyond the media area under the rail.
    const photo = !opening && !atFit ? area.querySelector("img") : null;
    const frame =
      tile && !reduced
        ? tileFrame(area.getBoundingClientRect(), tile, size, photo ? size : undefined)
        : null;
    const animations = running.current;
    if (frame && tile) {
      const exits = opening ? [] : controlExits();
      const duration = opening ? 160 : 120;
      const from = photo ? { ...fitted, transform: photo.style.transform } : start;
      const frames = opening ? [frame, fitted] : [from, frame];
      animations.push(
        (photo ?? area).animate(frames, { ...timing, duration }),
        tile.animate({ opacity: [0, 0] }, { ...timing, duration }),
      );
      // The stage ends above the rail. In flight only the outer viewer clips the image.
      if (area.parentElement) {
        animations.push(area.parentElement.animate({ overflow: ["visible", "visible"] }, duration));
      }
      if (background) {
        const opacity = opening ? [0, 1] : [backdropOpacity, 0];
        animations.push(
          background.animate({ opacity }, { ...timing, duration: opening ? 140 : duration }),
        );
      }
      for (const { node, frames } of exits) {
        animations.push(node.animate(frames, { ...timing, duration: 100 }));
      }
    } else {
      const opacity = opening ? [0, 1] : [viewerOpacity, 0];
      animations.push(viewer.animate({ opacity }, { ...timing, duration: 100 }));
    }
    animations[0].onfinish = () => {
      if (running.current !== animations) return;
      if (opening) cancel();
      else close();
    };
  }

  // Only mounting from a tile starts a flight. Decoding the full image replaces a child of
  // the moving layer, so it neither restarts the motion nor waits for it to finish.
  const enter = useEffectEvent(() => {
    if (src && fromTile) play(true);
  });
  useLayoutEffect(() => {
    enter();
  }, []);
  useLayoutEffect(() => cancel, [src]);
  useLayoutEffect(() => {
    // Zoom interrupts entry, but trailing wheel events must not cancel an exit.
    if (!atFit && !closing.current) cancel();
  }, [atFit]);

  return () => {
    if (!src) close();
    else if (!closing.current) play(false);
  };
}
