import { useCallback, useEffect, useRef, useState, type PointerEvent } from "react";
import type { GalleryItem } from "@/features/grid/items";
import {
  isPreviewUnplayable,
  type PreviewPositionReader,
} from "@/features/grid/tiles/HoverPreview";
import type { MetadataMap } from "@/hooks/use-metadata";
import { canPlayVideo } from "@/lib/media/video";
import { hoverAllowed, onHoverReset } from "@/lib/hover";
import { useUIStore } from "@/stores/ui-store";
import { isVideoKind } from "@/types/gallery";

/** How long the pointer must rest on a video tile before it plays. */
export const HOVER_PLAY_DELAY_MS = 300;
/**
 * After this long on a video tile its preview starts loading, hidden, so it can play the moment
 * the rest delay ends. Short enough to be ready in time, long enough that sweeping the pointer
 * across the grid does not load every tile it crosses.
 */
export const HOVER_PRELOAD_DELAY_MS = 100;
/** Hover never starts this soon after the grid last scrolled. */
export const HOVER_SCROLL_QUIET_MS = 200;

const MODIFIER_KEYS = new Set(["Control", "Shift", "Alt", "Meta"]);

/** One preview for this gallery, shared by every mounted tile. */
export function useHoverPreview({
  items,
  metadata,
  viewerOpen,
  scrollKey,
  indexByPath,
}: {
  items: GalleryItem[];
  metadata: MetadataMap | undefined;
  viewerOpen: boolean;
  scrollKey: string;
  indexByPath: Map<string, number>;
}) {
  const playVideosOnHover = useUIStore((state) => state.playVideosOnHover);
  const settingsOpen = useUIStore((state) => state.settingsOpen);
  const shortcutsOpen = useUIStore((state) => state.shortcutsOpen);
  const hoverEnabled = playVideosOnHover && !viewerOpen && !settingsOpen && !shortcutsOpen;
  const [previewPath, setPreviewPath] = useState<string | null>(null);
  // The tile whose preview is loading, hidden, ahead of the rest delay.
  const [preloadPath, setPreloadPath] = useState<string | null>(null);
  const previewReader = useRef<PreviewPositionReader | null>(null);
  const hover = useRef<{
    timer: number;
    preloadTimer: number;
    /** The video tile the preload timer belongs to. */
    preloadFor: string | null;
    lastScrollAt: number;
    pointer: { x: number; y: number } | null;
  }>({
    timer: 0,
    preloadTimer: 0,
    preloadFor: null,
    lastScrollAt: Number.NEGATIVE_INFINITY,
    pointer: null,
  });

  /** Cancels a pending start and stops (and unloads) the preview. */
  const stopHover = useCallback(() => {
    window.clearTimeout(hover.current.timer);
    window.clearTimeout(hover.current.preloadTimer);
    hover.current.preloadFor = null;
    setPreviewPath(null);
    setPreloadPath(null);
  }, []);
  const setPreviewReader = useCallback((reader: PreviewPositionReader | null) => {
    previewReader.current = reader;
  }, []);

  useEffect(
    () =>
      onHoverReset(() => {
        hover.current.pointer = null;
        stopHover();
      }),
    [stopHover],
  );

  // The setting, the viewer and Settings switch hover off; so does leaving the view.
  useEffect(() => {
    if (!hoverEnabled) stopHover();
  }, [hoverEnabled, stopHover]);
  useEffect(() => stopHover, [scrollKey, stopHover]);
  // Any key press stops it (a modifier alone does not: Ctrl or Shift is held for a click).
  useEffect(() => {
    const handleKey = (event: globalThis.KeyboardEvent) => {
      if (!MODIFIER_KEYS.has(event.key)) stopHover();
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [stopHover]);

  const previewing =
    hoverEnabled && previewPath !== null && indexByPath.has(previewPath) ? previewPath : null;
  const preloading =
    hoverEnabled && preloadPath !== null && indexByPath.has(preloadPath) ? preloadPath : null;

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const state = hover.current;
    const last = state.pointer;
    state.pointer = { x: event.clientX, y: event.clientY };

    // A held button is a drag or a non-primary click, and touch has no hover.
    if (!hoverAllowed() || !hoverEnabled || event.buttons !== 0 || event.pointerType === "touch") {
      stopHover();
      return;
    }
    const tile =
      event.target instanceof Element
        ? event.target.closest<HTMLElement>("[data-gallery-index]")
        : null;
    const item = tile ? items[Number(tile.dataset.galleryIndex)] : undefined;
    if (!item || item.kind !== "image" || !isVideoKind(item.entry.kind)) {
      stopHover();
      return;
    }

    const path = item.entry.path;
    if (previewPath !== null && previewPath !== path) setPreviewPath(null);
    if (previewPath === path) return;

    // Content scrolling under a still pointer can make the browser report a move at the same
    // spot; only real movement counts.
    if (last && last.x === event.clientX && last.y === event.clientY) return;

    window.clearTimeout(state.timer);
    if (Date.now() - state.lastScrollAt < HOVER_SCROLL_QUIET_MS) return;
    if (isPreviewUnplayable(path)) return;
    if (!canPlayVideo(item.entry.kind, metadata?.get(path)?.codec)) return;
    // The first real move on a new video tile starts the preload timer; moving within the tile
    // only restarts the rest delay.
    if (state.preloadFor !== path) {
      state.preloadFor = path;
      window.clearTimeout(state.preloadTimer);
      setPreloadPath(null);
      state.preloadTimer = window.setTimeout(() => setPreloadPath(path), HOVER_PRELOAD_DELAY_MS);
    }
    state.timer = window.setTimeout(() => {
      setPreloadPath(path);
      setPreviewPath(path);
    }, HOVER_PLAY_DELAY_MS);
  };

  const handlePointerLeave = () => {
    hover.current.pointer = null;
    stopHover();
  };

  const onScroll = () => {
    // Only when there is a hover to stop: this runs for every scroll event.
    if (hover.current.preloadFor !== null || previewPath !== null || preloadPath !== null) {
      stopHover();
    }
    hover.current.lastScrollAt = Date.now();
  };

  return {
    previewing,
    preloading,
    previewReader,
    setPreviewReader,
    stopHover,
    handlePointerMove,
    handlePointerLeave,
    onScroll,
  };
}
