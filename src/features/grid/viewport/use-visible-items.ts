import { useEffect, useMemo, useRef } from "react";
import type { VirtualItem } from "@tanstack/react-virtual";
import type { GalleryItem } from "@/features/grid/items";
import { GRID_PADDING } from "@/features/grid/layout/layout";
import { visibleItems, type MasonryLayout } from "@/features/grid/layout/masonry";
import type { GridRow } from "@/features/grid/layout/rows";
import { MAX_PLACEHOLDER_TILES } from "@/features/grid/viewport/use-grid-viewport";

/** Mounted photos and folder cards use exactly the same overscan as the renderers. */
export function useVisibleItems({
  virtualize,
  virtualRows,
  rows,
  items,
  masonryLayout,
  scrollTop,
  viewportHeight,
  onVisiblePathsChange,
}: {
  virtualize: boolean;
  virtualRows: VirtualItem[];
  rows: GridRow[];
  items: GalleryItem[];
  masonryLayout: MasonryLayout | null;
  scrollTop: number;
  viewportHeight: number;
  onVisiblePathsChange?: (paths: string[]) => void;
}) {
  const { visiblePaths, visibleFolders } = useMemo(() => {
    const paths: string[] = [];
    const folders: string[] = [];
    const add = (item: GalleryItem | undefined) => {
      if (item?.kind === "image") paths.push(item.entry.path);
      else if (item?.kind === "folder") folders.push(item.entry.path);
    };

    if (!virtualize) {
      items.slice(0, MAX_PLACEHOLDER_TILES).forEach(add);
    } else if (masonryLayout) {
      const from = scrollTop - GRID_PADDING - viewportHeight;
      for (const index of visibleItems(masonryLayout, from, from + 3 * viewportHeight)) {
        add(items[index]);
      }
    } else {
      for (const virtualRow of virtualRows) {
        const row = rows[virtualRow.index];
        if (row?.kind !== "tiles") continue;
        items.slice(row.start, row.end).forEach(add);
      }
    }
    return { visiblePaths: paths, visibleFolders: folders };
  }, [virtualize, virtualRows, rows, items, masonryLayout, scrollTop, viewportHeight]);

  const visibleRef = useRef(visiblePaths);
  visibleRef.current = visiblePaths;
  const visibleKey = visiblePaths.join("\u0000");
  useEffect(() => {
    onVisiblePathsChange?.(visibleRef.current);
  }, [visibleKey, onVisiblePathsChange]);

  return { visiblePaths, visibleFolders };
}
