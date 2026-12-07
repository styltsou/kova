import { useLayoutEffect, useRef } from "react";
import { useDragStore, type PhotoDrag } from "@/features/drag/drag-store";
import { GHOST_SETTLE_MS } from "@/features/drag/photo-drag";

/** Going in, it settles a little smaller than its target size as it fades. */
const INTO_SHARE = 0.85;
const LIFT_MS = 160;

/**
 * The photo in hand. It lifts off its tile, held at the point it was grabbed, flies into the
 * folder it is dropped on, and goes back to its tile when the drag is given up.
 */
export function DragGhost() {
  const drag = useDragStore((state) => state.drag);
  if (!drag) return null;
  return <Ghost drag={drag} />;
}

function Ghost({ drag }: { drag: PhotoDrag }) {
  const photo = useRef<HTMLDivElement>(null);

  // The lift: off the tile at its size, its shadow coming up.
  useLayoutEffect(() => {
    const element = photo.current;
    // Not every environment has Web Animations (the test DOM does not); then it just appears.
    if (typeof element?.animate !== "function") return;
    element.animate(
      [{ transform: `scale(${drag.tileScale})`, boxShadow: "0 0 0 rgb(0 0 0 / 0)" }, {}],
      // Ends on the held style below.
      { duration: LIFT_MS, easing: "cubic-bezier(0.23, 1, 0.32, 1)" },
    );
    // Once per drag: the ghost is mounted when a drag starts and unmounted when it ends.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const flying = drag.phase !== "holding";
  const scale =
    drag.phase === "dropping"
      ? (drag.over?.scale ?? 1) * INTO_SHARE
      : drag.phase === "returning"
        ? drag.vanish
          ? drag.tileScale * 0.9
          : drag.tileScale
        : (drag.over?.scale ?? drag.tileScale);
  const fading = drag.phase === "dropping" || drag.vanish;
  const flight = `${GHOST_SETTLE_MS}ms var(--ease-in-out)`;

  return (
    <div
      data-testid="drag-ghost"
      data-phase={drag.phase}
      aria-hidden="true"
      className="pointer-events-none fixed left-0 top-0 z-100"
      style={{
        transform: `translate3d(${drag.x}px, ${drag.y}px, 0)`,
        transition: flying ? `transform ${flight}` : "none",
      }}
    >
      <div
        ref={photo}
        className="absolute overflow-hidden rounded-tile ring-1 ring-black/10 dark:ring-white/10"
        style={{
          left: -drag.grabX * drag.width,
          top: -drag.grabY * drag.height,
          width: drag.width,
          height: drag.height,
          transformOrigin: `${drag.grabX * 100}% ${drag.grabY * 100}%`,
          transform: `scale(${scale})`,
          opacity: fading ? 0 : 1,
          boxShadow:
            drag.phase === "returning"
              ? "0 0 0 rgb(0 0 0 / 0)"
              : "0 2px 6px rgb(0 0 0 / 0.18), 0 14px 32px rgb(0 0 0 / 0.24)",
          transition: flying
            ? `transform ${flight}, opacity ${flight}, box-shadow ${flight}`
            : "transform 180ms var(--ease-out)",
        }}
      >
        <img src={drag.thumbnail} alt="" draggable={false} className="size-full object-cover" />
      </div>
    </div>
  );
}
