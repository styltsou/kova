import { useLayoutEffect, useRef } from "react";

// The rows follow the same curve as the photo so they don't overtake its edges.
export const EDIT_FIT_MS = 160;
export const EDIT_FIT_EASE: [number, number, number, number] = [0.25, 0.1, 0.25, 1];

interface PhotoPose {
  src: string | null;
  editing: boolean;
  scale: number;
  x: number;
  y: number;
}

/**
 * Lay the photo, placeholder and crop out at their destination immediately. Animate a
 * single correction on their common layer, leaving zoom and tile-flight transforms alone.
 */
export function useFitOnEdit({ src, editing, scale, x, y }: PhotoPose) {
  const layer = useRef<HTMLDivElement>(null);
  const previous = useRef<PhotoPose | null>(null);
  const running = useRef<Animation | null>(null);

  useLayoutEffect(() => {
    const node = layer.current;
    const from = previous.current;
    previous.current = { src, editing, scale, x, y };
    const switching = node?.animate && from && from.src === src && from.editing !== editing;

    // On a quick reversal, sample the in-flight layer before cancelling its effect.
    const live =
      switching && running.current?.playState === "running"
        ? new DOMMatrixReadOnly(getComputedStyle(node).transform)
        : null;
    running.current?.cancel();
    running.current = null;
    if (!switching || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    const ratio = ((live?.a ?? 1) * from.scale) / scale;
    const left = live?.e ?? from.x;
    const top = live?.f ?? from.y;
    if (ratio === 1 && left === x && top === y) return;
    // Both destinations are fitted; the only non-zero pan can be the starting viewer pose.
    running.current = node.animate(
      [
        { transform: `translate(${left}px, ${top}px) scale(${ratio})` },
        { transform: `translate(${x}px, ${y}px) scale(1)` },
      ],
      { duration: EDIT_FIT_MS, easing: `cubic-bezier(${EDIT_FIT_EASE.join(",")})` },
    );
  }, [src, editing, scale, x, y]);

  useLayoutEffect(() => () => running.current?.cancel(), []);
  return layer;
}
