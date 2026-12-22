import { useCallback, useEffect, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Play } from "lucide-react";
import { animate } from "motion/react";
import { BUCKET_SMALL, thumbnailUrl } from "@/lib/media/urls";
import { FLOATING_GLASS } from "@/lib/glass";
import { cn } from "@/lib/utils";
import { isVideoKind, type FileEntry } from "@/types/gallery";

const TILE_SIZE = 56;
const GAP = 4;
const STRIDE = TILE_SIZE + GAP;
// Half a tile at the edge hints that the strip continues, without a visible scrollbar.
const MAX_WIDTH = 10.5 * STRIDE;
const SCROLL_DURATION = 0.18;
const SCROLL_EASE = [0.23, 1, 0.32, 1] as const;

/** A bounded, virtualized window into the same ordered list the viewer navigates. */
export function ThumbnailRail({
  images,
  index,
  onSelect,
  zoomed = false,
  overVideo = false,
  hidden = false,
  infoOpen = false,
  editing = false,
  fast = false,
  onInteractionChange,
}: {
  images: FileEntry[];
  index: number;
  onSelect: (path: string) => void;
  zoomed?: boolean;
  /** A windowed video fills the viewer: the rail lies over its bottom instead of below it. */
  overVideo?: boolean;
  /** Hidden with a playing video's controls; it keeps its place and scroll position. */
  hidden?: boolean;
  infoOpen?: boolean;
  editing?: boolean;
  /** The edit transition is moving the rail: match the photo's 160 ms. */
  fast?: boolean;
  onInteractionChange?: (active: boolean) => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const initialScroll = useRef(true);
  const wheelTarget = useRef<number | null>(null);
  const animation = useRef<{ stop: () => void } | null>(null);
  const [edges, setEdges] = useState({ left: false, right: false });
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const hideTimer = useRef<number | undefined>(undefined);
  const tucked = zoomed && !hovered && !focused;
  useEffect(() => {
    onInteractionChange?.(hovered || focused);
    return () => onInteractionChange?.(false);
  }, [hovered, focused, onInteractionChange]);
  const reveal = () => {
    window.clearTimeout(hideTimer.current);
    setHovered(true);
  };
  useEffect(() => () => window.clearTimeout(hideTimer.current), []);
  const stopScroll = useCallback(() => {
    animation.current?.stop();
    animation.current = null;
    wheelTarget.current = null;
  }, []);
  const scrollTo = useCallback((element: HTMLDivElement, target: number) => {
    animation.current?.stop();
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      element.scrollTo({ left: target, behavior: "auto" });
      animation.current = null;
      wheelTarget.current = null;
      return;
    }
    animation.current = animate(element.scrollLeft, target, {
      duration: SCROLL_DURATION,
      ease: SCROLL_EASE,
      onUpdate: (position) => {
        element.scrollLeft = position;
      },
      onComplete: () => {
        animation.current = null;
        wheelTarget.current = null;
      },
    });
  }, []);
  const virtualizer = useVirtualizer({
    count: images.length,
    horizontal: true,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => TILE_SIZE,
    gap: GAP,
    overscan: 2,
    initialRect: { width: MAX_WIDTH, height: 56 },
    initialOffset: Math.max(0, (index - 5) * STRIDE),
    useFlushSync: false,
  });

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    stopScroll();
    if (initialScroll.current) virtualizer.scrollToIndex(index, { align: "center" });
    else {
      const offset = virtualizer.getOffsetForIndex(index, "center");
      if (offset) scrollTo(element, offset[0]);
    }
    initialScroll.current = false;
  }, [index, scrollTo, stopScroll, virtualizer]);

  useEffect(() => stopScroll, [stopScroll]);

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const update = () => {
      const left = element.scrollLeft > 1;
      const right = element.scrollLeft + element.clientWidth < element.scrollWidth - 1;
      setEdges((old) => (old.left === left && old.right === right ? old : { left, right }));
    };
    update();
    element.addEventListener("scroll", update, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => {
      element.removeEventListener("scroll", update);
      observer.disconnect();
    };
  }, [images.length]);

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const wheel = (event: WheelEvent) => {
      if (
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        Math.abs(event.deltaX) >= Math.abs(event.deltaY)
      ) {
        stopScroll();
        return;
      }
      event.preventDefault();
      const multiplier =
        event.deltaMode === WheelEvent.DOM_DELTA_LINE
          ? 16
          : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
            ? element.clientWidth
            : 1;
      const target = Math.max(
        0,
        Math.min(
          element.scrollWidth - element.clientWidth,
          (wheelTarget.current ?? element.scrollLeft) + event.deltaY * multiplier,
        ),
      );
      wheelTarget.current = target;
      scrollTo(element, target);
    };
    element.addEventListener("wheel", wheel, { passive: false });
    element.addEventListener("pointerdown", stopScroll);
    return () => {
      element.removeEventListener("wheel", wheel);
      element.removeEventListener("pointerdown", stopScroll);
    };
  }, [scrollTo, stopScroll]);

  return (
    <div
      data-testid="thumbnail-rail-dock"
      inert={editing || hidden}
      aria-hidden={editing || hidden}
      data-state={tucked ? "tucked" : "open"}
      data-hidden={hidden}
      className={cn(
        "viewer-rail pointer-events-none z-20 h-[84px] shrink-0",
        overVideo ? "absolute inset-x-0 bottom-0" : "relative",
        // Makes room for the info card, moving with it: the card slides in 200 ms on the same
        // curve, and the rail stays centred in the space it leaves. The edit transition moves
        // both at the photo's 160 ms.
        "transition-[margin-right] ease-[var(--ease-out)] motion-reduce:transition-none",
        fast ? "duration-[160ms]" : "duration-200",
        infoOpen && "mr-[min(20.75rem,100%)]",
      )}
      onPointerEnter={(event) => {
        if (event.buttons === 0 && event.pointerType !== "touch") reveal();
      }}
      onPointerLeave={() => {
        window.clearTimeout(hideTimer.current);
        hideTimer.current = window.setTimeout(() => setHovered(false), 150);
      }}
      onFocusCapture={() => setFocused(true)}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
      }}
    >
      <button
        type="button"
        aria-label="Show thumbnail rail"
        aria-expanded={!tucked}
        aria-hidden={!zoomed}
        tabIndex={zoomed ? 0 : -1}
        onClick={reveal}
        className={cn(
          "absolute bottom-0 left-1/2 h-6 max-w-full -translate-x-1/2 outline-none",
          tucked ? "pointer-events-auto" : "pointer-events-none",
        )}
        style={{ width: Math.min(images.length * STRIDE + 32, MAX_WIDTH + 36) }}
      />
      <div
        className={cn(
          "pointer-events-none relative flex justify-center px-3 py-2 transition-[transform,translate,opacity] duration-[125ms] ease-[var(--ease-out)] motion-reduce:transition-none",
          tucked ? "translate-y-[calc(100%-20px)]" : "translate-y-0",
          editing && "translate-y-full opacity-0 duration-[160ms]",
          hidden && "opacity-0",
        )}
      >
        <div
          className={cn(
            FLOATING_GLASS,
            "max-w-full rounded-xl p-1.5",
            hidden ? "pointer-events-none" : "pointer-events-auto",
          )}
        >
          <div
            ref={scrollRef}
            role="group"
            aria-label="Thumbnail rail"
            className="max-w-full overflow-x-auto overscroll-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            style={{
              width: Math.min(Math.max(0, images.length * STRIDE - GAP), MAX_WIDTH),
              maskImage: `linear-gradient(to right, ${edges.left ? "transparent, black 14px" : "black 0px"}, ${edges.right ? "black calc(100% - 14px), transparent" : "black 100%"})`,
            }}
          >
            <div className="relative h-14" style={{ width: virtualizer.getTotalSize() }}>
              {virtualizer.getVirtualItems().map((item) => {
                const image = images[item.index];
                if (!image) return null;
                return (
                  <button
                    key={image.path}
                    type="button"
                    aria-label={image.name}
                    aria-current={item.index === index ? "true" : undefined}
                    title={image.name}
                    onClick={() => onSelect(image.path)}
                    className={cn(
                      "absolute top-0 size-14 overflow-hidden rounded-md bg-muted outline-none after:pointer-events-none after:absolute after:inset-0 after:rounded-md focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset",
                    )}
                    style={{ left: item.start }}
                  >
                    <img
                      src={thumbnailUrl(image.path, image.modifiedAtMs, BUCKET_SMALL)}
                      alt=""
                      draggable={false}
                      className={cn("size-full object-cover", item.index !== index && "opacity-60")}
                    />
                    {isVideoKind(image.kind) ? (
                      <span
                        aria-hidden="true"
                        className={cn(
                          FLOATING_GLASS,
                          "absolute top-1/2 left-1/2 flex size-5 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full text-foreground",
                          // Dim with its thumbnail: the marker belongs to the tile, not on top of it.
                          item.index !== index && "opacity-60",
                        )}
                      >
                        <Play className="size-2.5 fill-current" />
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
