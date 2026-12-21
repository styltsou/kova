import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { itemPath, type GalleryItem } from "@/features/grid/items";
import { GRID_PADDING, SECTION_HEADER_HEIGHT, GRID_GAP } from "@/features/grid/layout/layout";
import { computeMasonry, visibleItems, type MasonryLayout } from "@/features/grid/layout/masonry";
import {
  findAnchor,
  isReorder,
  tileTop,
  type GridSnapshot,
} from "@/features/grid/layout/scroll-anchor";
import type { GridViewport } from "@/features/grid/viewport/use-grid-viewport";
import type { MetadataMap } from "@/hooks/use-metadata";
import { useUIStore } from "@/stores/ui-store";

const scrollPositions = new Map<string, number>();

/** Scroll restoration, layout anchoring and roving focus share the same scroll container. */
export function useGalleryScroll({
  viewport,
  items,
  metadata,
  indexByPath,
  scrollKey,
  grouped,
  allPhotos,
  focusedPath,
  viewerOpen,
  fixedTopGutter,
  onHoverScroll,
}: {
  viewport: GridViewport;
  items: GalleryItem[];
  metadata: MetadataMap | undefined;
  indexByPath: Map<string, number>;
  scrollKey: string;
  grouped: boolean;
  allPhotos: boolean;
  focusedPath: string | null;
  viewerOpen: boolean;
  fixedTopGutter: boolean;
  onHoverScroll: () => void;
}) {
  const {
    masonryOn,
    columns,
    tileSize,
    scrollRef,
    rows,
    rowOfIndex,
    rowStride,
    virtualize,
    scrollElement,
    rowVirtualizer,
    restoreOffset,
  } = viewport;
  const previousScroll = useRef<{ path: string; offset: number } | null>(null);

  // Masonry: each photo keeps the column width and takes its height from its shape. Folders and
  // photos whose shape is not known yet stay square.
  const masonryLayout = useMemo<MasonryLayout | null>(() => {
    if (!masonryOn) return null;
    return computeMasonry({
      items,
      aspectOf: (item) => {
        if (item.kind !== "image") return undefined;
        const meta = metadata?.get(item.entry.path);
        return meta && meta.width > 0 && meta.height > 0 ? meta.width / meta.height : undefined;
      },
      columns,
      columnWidth: tileSize,
      gap: GRID_GAP,
      grouped,
      headerHeight: SECTION_HEADER_HEIGHT,
    });
  }, [masonryOn, items, metadata, columns, tileSize, grouped]);
  const masonryRef = useRef(masonryLayout);
  masonryRef.current = masonryLayout;

  // Scroll position and viewport height drive which masonry tiles exist. Scroll is rAF-throttled.
  const [scrollTop, setScrollTop] = useState(0);
  const scrollFrame = useRef(0);
  useEffect(() => () => window.cancelAnimationFrame(scrollFrame.current), []);
  // Unmounting (search opening over the folder) keeps the place, for a return with
  // `restoreScroll`.
  useEffect(
    () => () => {
      const current = previousScroll.current;
      if (current) scrollPositions.set(current.path, current.offset);
    },
    [],
  );

  // When the layout changes (shapes arrived, window resized, a new sort), hold the focused photo,
  // else the first visible one, at the same distance from the top of the view.
  const masonrySnapshot = useRef<{
    key: string;
    layout: MasonryLayout;
    items: GalleryItem[];
    indexByPath: Map<string, number>;
  } | null>(null);
  useLayoutEffect(() => {
    if (!masonryLayout) {
      masonrySnapshot.current = null;
      return;
    }
    const before = masonrySnapshot.current;
    masonrySnapshot.current = { key: scrollKey, layout: masonryLayout, items, indexByPath };
    const element = scrollRef.current;
    if (!element || !before || before.key !== scrollKey || before.layout === masonryLayout) return;

    const top = element.scrollTop;
    // At the very top, a relayout of the same items (the sidebar opening or closing, the window
    // resizing, shapes arriving) stays at the top. Holding a tile still there would leave the
    // view scrolled a little way down as the columns repack.
    if (top <= 0 && before.items === items) return;
    const relative = top - GRID_PADDING;
    const focused = useUIStore.getState().focusedPath;
    let anchor = -1;
    const focusedIndex = focused ? (before.indexByPath.get(focused) ?? -1) : -1;
    if (focusedIndex >= 0) {
      const itemTop = before.layout.top[focusedIndex] ?? 0;
      const itemHeight = before.layout.height[focusedIndex] ?? 0;
      if (itemTop + itemHeight > relative && itemTop < relative + element.clientHeight) {
        anchor = focusedIndex;
      }
    }
    if (anchor < 0) anchor = visibleItems(before.layout, relative, relative + 1)[0] ?? -1;
    const anchorItem = anchor >= 0 ? before.items[anchor] : undefined;
    if (!anchorItem) return;
    const nextIndex = indexByPath.get(itemPath(anchorItem));
    if (nextIndex === undefined) return;

    const offset = (before.layout.top[anchor] ?? 0) - relative;
    const next = Math.max(0, (masonryLayout.top[nextIndex] ?? 0) - offset + GRID_PADDING);
    element.scrollTop = next;
    setScrollTop(next);
    if (previousScroll.current?.path === scrollKey) previousScroll.current.offset = next;
  }, [masonryLayout, scrollKey, items, indexByPath, scrollRef]);

  // All photos reorders in place (a new sort, or dates read in the background): keep the focused
  // photo if it is on screen, else the first visible one, where it is.
  const laidOut = useRef<GridSnapshot | null>(null);
  const justReordered = useRef(false);
  useLayoutEffect(() => {
    const before = laidOut.current;
    const next = { key: scrollKey, items, rows, rowOfIndex, rowStride };
    laidOut.current = next;
    const element = scrollRef.current;
    if (!allPhotos || !virtualize || masonryOn || !element || !before) return;
    if (before.key !== scrollKey || !isReorder(before.items, items)) return;

    justReordered.current = true;
    const focused = useUIStore.getState().focusedPath;
    const anchor = findAnchor(before, focused, element.scrollTop, element.clientHeight);
    if (!anchor) return;
    const index = indexByPath.get(anchor.path) ?? -1;
    if (index < 0) return;
    element.scrollTop = Math.max(0, tileTop(next, index) - anchor.offset);
    if (previousScroll.current?.path === scrollKey) {
      previousScroll.current.offset = element.scrollTop;
    }
  }, [
    allPhotos,
    virtualize,
    masonryOn,
    scrollKey,
    items,
    rows,
    rowOfIndex,
    rowStride,
    indexByPath,
    scrollRef,
  ]);

  // A folder opens at the top, or where it was left when the user is retracing their steps
  // (`restoreScroll`). Apply it before paint, once the new spacer can hold the saved offset.
  // Loading can replace the scroll container without changing the folder key.
  useLayoutEffect(() => {
    let current = previousScroll.current;
    if (current?.path !== scrollKey) {
      if (current) scrollPositions.set(current.path, current.offset);
      const saved = useUIStore.getState().restoreScroll ? scrollPositions.get(scrollKey) : 0;
      current = { path: scrollKey, offset: saved ?? 0 };
      previousScroll.current = current;
    }

    if (!scrollElement || scrollElement !== scrollRef.current || !virtualize) return;
    current.offset = restoreOffset(scrollElement, current.offset);
    setScrollTop(current.offset);
  }, [scrollKey, scrollElement, scrollRef, virtualize, restoreOffset]);

  const handleScroll = () => {
    const element = scrollRef.current;
    if (!element) return;
    onHoverScroll();
    if (previousScroll.current?.path === scrollKey) {
      previousScroll.current.offset = element.scrollTop;
    }
    if ((!masonryOn && !fixedTopGutter) || scrollFrame.current) return;
    scrollFrame.current = window.requestAnimationFrame(() => {
      scrollFrame.current = 0;
      setScrollTop(scrollRef.current?.scrollTop ?? 0);
    });
  };

  // Roving focus follows the store so arrow keys, clicks, and virtual scrolling agree.
  /**
   * The focus last scrolled to. Only a change of focus scrolls: a relayout (the sidebar opening or
   * closing, a resize, zoom, a re-sort, new shapes) leaves the view where it is.
   */
  const lastScrolledFocus = useRef<string | null>(null);
  useEffect(() => {
    // A reorder keeps the view where it is rather than following the focused photo.
    const reordered = justReordered.current;
    justReordered.current = false;
    if (!focusedPath) return;
    const index = indexByPath.get(focusedPath) ?? -1;
    if (index < 0) return;

    const masonry = masonryRef.current;
    const element = scrollRef.current;
    const focusChanged = lastScrolledFocus.current !== focusedPath;
    lastScrolledFocus.current = focusedPath;
    if (masonry && element) {
      // A re-sort or new shapes are held still by the anchor instead.
      if (focusChanged && !reordered) {
        const top = (masonry.top[index] ?? 0) + GRID_PADDING;
        const bottom = top + (masonry.height[index] ?? 0);
        const view = element.clientHeight;
        let next = element.scrollTop;
        if (top - GRID_GAP < next) next = Math.max(0, top - GRID_PADDING);
        else if (bottom + GRID_GAP > next + view) next = bottom + GRID_PADDING - view;
        if (next !== element.scrollTop) {
          element.scrollTop = next;
          setScrollTop(next);
        }
      }
    } else if (virtualize && focusChanged && !reordered) {
      rowVirtualizer.scrollToIndex(rowOfIndex[index] ?? 0, { align: "auto" });
    }

    // While the viewer is open the grid is inert; focus returns when it closes.
    if (viewerOpen) return;

    let frame = 0;
    let attempts = 0;
    const focusTile = () => {
      // Typing elsewhere (the search field over the grid) keeps its focus.
      const active = document.activeElement;
      if (
        (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) &&
        !scrollRef.current?.contains(active)
      ) {
        return;
      }
      const tile = scrollRef.current?.querySelector<HTMLElement>(`[data-gallery-index="${index}"]`);
      if (tile) tile.focus({ preventScroll: true });
      // A masonry tile may not be rendered until the scroll above has been drawn.
      else if (masonry && attempts++ < 3) frame = window.requestAnimationFrame(focusTile);
    };
    frame = window.requestAnimationFrame(focusTile);
    return () => window.cancelAnimationFrame(frame);
  }, [focusedPath, rowOfIndex, indexByPath, virtualize, rowVirtualizer, viewerOpen, scrollRef]);

  return { masonryLayout, scrollTop, handleScroll };
}
