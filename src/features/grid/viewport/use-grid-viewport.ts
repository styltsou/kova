import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { observeElementOffset, useVirtualizer } from "@tanstack/react-virtual";
import type { GalleryItem } from "@/features/grid/items";
import {
  computeGridLayout,
  GRID_GAP,
  gridRightPadding,
  SECTION_HEADER_HEIGHT,
} from "@/features/grid/layout/layout";
import { buildRows } from "@/features/grid/layout/rows";
import { useGridZoom } from "@/features/grid/interaction/use-grid-zoom";
import { useElementSize } from "@/hooks/use-element-size";
import { useUIStore } from "@/stores/ui-store";

/**
 * Before the scroll container is measured the grid cannot virtualize. Render at most a
 * screenful of tiles in that frame instead of every item in a large folder.
 */
export const MAX_PLACEHOLDER_TILES = 80;

/** Measures the scroll container and owns the row virtualizer and its size cache. */
export function useGridViewport(items: GalleryItem[], grouped: boolean) {
  const thumbnailSize = useUIStore((state) => state.thumbnailSize);
  const layoutMode = useUIStore((state) => state.layout);
  const [measureRef, size] = useElementSize<HTMLDivElement>();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(null);
  const reportOffset = useRef<((offset: number, isScrolling: boolean) => void) | null>(null);

  const setScrollRef = useCallback(
    (node: HTMLDivElement | null) => {
      measureRef(node);
      scrollRef.current = node;
      setScrollElement(node);
    },
    [measureRef],
  );

  useGridZoom(scrollElement);

  // The scrollbar, when one shows, is part of the right inset; without one the padding is.
  const rightPadding = gridRightPadding(size.scrollbar);
  const tileWidth = size.width > 0 ? size.width - rightPadding : 0;
  const { columns, tileSize } = computeGridLayout(tileWidth, thumbnailSize);
  // The zoom keys and menu step by whole columns, which needs this width (see `stepGridZoom`).
  const setGridWidth = useUIStore((state) => state.setGridWidth);
  useEffect(() => {
    setGridWidth(tileWidth);
  }, [setGridWidth, tileWidth]);
  useEffect(() => () => setGridWidth(0), [setGridWidth]);
  const { rows, rowOfIndex } = useMemo(
    () => buildRows(items, columns, grouped),
    [items, columns, grouped],
  );
  const virtualize = size.height > 0 && size.width > 0;
  const masonryOn = layoutMode === "masonry" && virtualize;

  const rowStride = tileSize + GRID_GAP;
  const estimateRowSize = useCallback(
    (index: number) => (rows[index]?.kind === "header" ? SECTION_HEADER_HEIGHT : rowStride),
    [rows, rowStride],
  );

  const rowVirtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: estimateRowSize,
    observeElementOffset(instance, notify) {
      reportOffset.current = notify;
      const cleanup = observeElementOffset(instance, notify);
      return () => {
        reportOffset.current = null;
        cleanup?.();
      };
    },
    overscan: 2,
    // By default every scroll event re-renders the grid synchronously, inside the event. Without it
    // React renders once per frame however many scroll events arrived; the overscan rows cover the
    // frame in between.
    useFlushSync: false,
  });

  // The virtualizer caches each row's size and offset. When a window resize or zoom changes the
  // tile size or column count, or new items move the headers, drop that cache before paint;
  // otherwise new row heights are laid over old offsets and tiles overlap or leave gaps.
  useLayoutEffect(() => {
    rowVirtualizer.measure();
  }, [estimateRowSize, columns, rowVirtualizer]);

  const restoreOffset = useCallback(
    (element: HTMLDivElement, offset: number) => {
      rowVirtualizer.cancelScroll();
      element.scrollTop = offset;
      // Render the corresponding rows before paint, without waiting for a scroll event.
      const actual = element.scrollTop;
      reportOffset.current?.(actual, false);
      return actual;
    },
    [rowVirtualizer],
  );

  return {
    thumbnailSize,
    scrollRef,
    scrollElement,
    setScrollRef,
    restoreOffset,
    columns,
    tileSize,
    rows,
    rowOfIndex,
    virtualize,
    masonryOn,
    rowStride,
    rowVirtualizer,
    virtualRows: rowVirtualizer.getVirtualItems(),
    viewportHeight: size.height,
  };
}

export type GridViewport = ReturnType<typeof useGridViewport>;
