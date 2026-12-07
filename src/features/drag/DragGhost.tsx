import { useLayoutEffect, useRef, type ReactNode } from "react";
import { useDragStore, type DragItem, type PhotoDrag } from "@/features/drag/drag-store";
import { GHOST_SETTLE_MS } from "@/features/drag/photo-drag";

/** Going in, it settles a little smaller than its target size as it fades. */
const INTO_SHARE = 0.85;
const LIFT_MS = 160;
const GATHER_MS = 180;
const EASE = "cubic-bezier(0.23, 1, 0.32, 1)";
const NO_SHADOW = "0 0 0 rgb(0 0 0 / 0)";
const SHADOW = "0 2px 6px rgb(0 0 0 / 0.18), 0 14px 32px rgb(0 0 0 / 0.24)";

/** How a photo under the grabbed one lies: tilt in degrees, offset in percent of its size. */
interface Place {
  tilt: number;
  x: number;
  y: number;
}
/**
 * Every photo in hand is in the stack. The cap only guards against a selection of thousands: past
 * it the cards would be hidden under one another anyway, and the badge gives the full count.
 */
export const MAX_STACK = 40;
/** Tilts and offsets the photos under the top one take in turn, so many stay a tidy pile. */
const PLACES: readonly Place[] = [
  { tilt: -6, x: -4, y: 1 },
  { tilt: 6, x: 4, y: 2 },
  { tilt: -3, x: -2, y: 3 },
  { tilt: 8, x: 3, y: -1 },
  { tilt: -8, x: -3, y: -2 },
  { tilt: 3, x: 2, y: 3 },
];
/** Cards this close to the top cast the full shadow; deeper ones a faint one, or it turns black. */
const DEEP = 2;
const FAINT_SHADOW = "0 1px 3px rgb(0 0 0 / 0.12)";

/**
 * What is in hand: one photo, or a stack with the grabbed one on top. It lifts off its tile, held
 * at the point it was grabbed, flies into the folder it is dropped on, and goes back to its tile
 * when the drag is given up.
 */
export function DragGhost() {
  const drag = useDragStore((state) => state.drag);
  if (!drag) return null;
  return <Ghost drag={drag} />;
}

function Ghost({ drag }: { drag: PhotoDrag }) {
  const flying = drag.phase !== "holding";
  const scale =
    drag.phase === "dropping"
      ? (drag.over?.scale ?? 1) * INTO_SHARE
      : drag.phase === "returning"
        ? drag.vanish
          ? drag.tileScale * 0.9
          : drag.tileScale
        : (drag.over?.scale ?? drag.between ?? drag.tileScale);
  const fading = drag.phase === "dropping" || drag.vanish;
  const flight = `${GHOST_SETTLE_MS}ms var(--ease-in-out)`;
  const sizing = flying
    ? `transform ${flight}, opacity ${flight}`
    : "transform 180ms var(--ease-out)";
  const lifted = drag.phase !== "returning";
  const [top, ...rest] = drag.items;
  const under = rest.slice(0, MAX_STACK - 1).map((item, depth) => ({
    item,
    place: PLACES[depth % PLACES.length],
    deep: depth >= DEEP,
  }));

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
        className="absolute"
        style={{
          left: -drag.grabX * drag.width,
          top: -drag.grabY * drag.height,
          width: drag.width,
          height: drag.height,
          transformOrigin: `${drag.grabX * 100}% ${drag.grabY * 100}%`,
          transform: `scale(${scale})`,
          opacity: fading ? 0 : 1,
          transition: sizing,
        }}
      >
        {under.reverse().map(({ item, place, deep }) => (
          <Gather key={item.entry.path} from={item.from} tileScale={drag.tileScale}>
            <Card item={item} place={place} deep={deep} lifted={lifted} />
          </Gather>
        ))}
        {top ? <Card item={top} lifted={lifted} /> : null}
      </div>
      {drag.items.length > 1 ? (
        <span
          data-testid="drag-count"
          className="absolute left-0 top-0 flex h-6 min-w-6 items-center justify-center rounded-full bg-kova-accent px-1.5 text-xs font-semibold tabular-nums text-white shadow-md"
          // Outside the scaled box so it stays readable, at the photo's top right corner.
          style={{
            transform: `translate(calc(${(1 - drag.grabX) * drag.width * scale}px - 60%), calc(${-drag.grabY * drag.height * scale}px - 40%))`,
            opacity: fading || drag.phase === "returning" ? 0 : 1,
            transition: sizing,
          }}
        >
          {drag.items.length}
        </span>
      ) : null}
    </div>
  );
}

/**
 * Brings a card from its tile into the stack. It leaves from where the tile is on screen, however
 * far the pointer has already gone, and closes on the pointer as it moves; a plain CSS animation
 * inside the moving ghost would instead drag the whole spread along behind the pointer.
 */
function Gather({
  from,
  tileScale,
  children,
}: {
  from: { x: number; y: number } | null;
  tileScale: number;
  children: ReactNode;
}) {
  const wrapper = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const element = wrapper.current;
    if (!element || !from || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches)
      return;
    const start = performance.now();
    let frame = 0;
    const step = () => {
      const drag = useDragStore.getState().drag;
      const t = Math.min(1, Math.max(0, (performance.now() - start) / GATHER_MS));
      const left = drag && drag.phase === "holding" ? (1 - t) ** 3 : 0;
      const x = drag ? from.x - (drag.x - drag.pressed.x) : 0;
      const y = drag ? from.y - (drag.y - drag.pressed.y) : 0;
      element.style.transform =
        left > 0 ? `translate(${(x * left) / tileScale}px, ${(y * left) / tileScale}px)` : "";
      if (left > 0) frame = window.requestAnimationFrame(step);
    };
    step();
    return () => window.cancelAnimationFrame(frame);
    // Once, as the drag starts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div ref={wrapper} className="absolute inset-0">
      {children}
    </div>
  );
}

/**
 * One photo of the stack. Its shadow comes up as it lifts.
 */
function Card({
  item,
  place,
  deep = false,
  lifted,
}: {
  item: DragItem;
  place?: Place | undefined;
  deep?: boolean;
  lifted: boolean;
}) {
  const card = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    // The test DOM has no Web Animations.
    if (typeof card.current?.animate !== "function") return;
    card.current.animate([{ boxShadow: NO_SHADOW }, {}], { duration: LIFT_MS, easing: EASE });
  }, []);

  return (
    <div
      ref={card}
      className="absolute inset-0 overflow-hidden rounded-tile ring-1 ring-black/10 dark:ring-white/10"
      style={{
        transform: place ? `translate(${place.x}%, ${place.y}%) rotate(${place.tilt}deg)` : "none",
        boxShadow: lifted ? (deep ? FAINT_SHADOW : SHADOW) : NO_SHADOW,
        transition: `box-shadow ${GHOST_SETTLE_MS}ms var(--ease-in-out)`,
      }}
    >
      <img src={item.thumbnail} alt="" draggable={false} className="size-full object-cover" />
    </div>
  );
}
