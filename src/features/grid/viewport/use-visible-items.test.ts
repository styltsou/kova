import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { GalleryItem } from "@/features/grid/items";
import { buildRows } from "@/features/grid/layout/rows";
import { computeMasonry } from "@/features/grid/layout/masonry";
import { useVisibleItems } from "@/features/grid/viewport/use-visible-items";
import { MAX_PLACEHOLDER_TILES } from "@/features/grid/viewport/use-grid-viewport";

const items: GalleryItem[] = Array.from({ length: 100 }, (_, index) => ({
  kind: "image",
  entry: {
    path: `/photos/${index}.jpg`,
    name: `${index}.jpg`,
    kind: "jpeg",
    size: 1,
    modifiedAtMs: 1,
  },
}));

function props(): Parameters<typeof useVisibleItems>[0] {
  return {
    items,
    virtualize: false,
    rows: buildRows(items, 4, false).rows,
    virtualRows: [],
    masonryLayout: null,
    scrollTop: 0,
    viewportHeight: 100,
    onVisiblePathsChange: vi.fn(),
  };
}

describe("visible gallery items", () => {
  it("bounds unmeasured reporting to the same placeholder limit as rendering", () => {
    const initial = props();
    const { result } = renderHook(useVisibleItems, { initialProps: initial });
    expect(result.current.visiblePaths).toEqual(
      items.slice(0, MAX_PLACEHOLDER_TILES).map((item) => item.entry.path),
    );
    expect(initial.onVisiblePathsChange).toHaveBeenCalledExactlyOnceWith(
      result.current.visiblePaths,
    );
  });

  it("does not re-notify when only the item array identity changes", () => {
    const initial = props();
    const { result, rerender } = renderHook(useVisibleItems, { initialProps: initial });
    rerender({ ...initial, items: [...items] });
    expect(initial.onVisiblePathsChange).toHaveBeenCalledTimes(1);
    const notify = vi.fn();
    rerender({ ...initial, onVisiblePathsChange: notify });
    expect(notify).toHaveBeenCalledExactlyOnceWith(result.current.visiblePaths);
  });

  it("reports folder cards separately from photos and ignores header rows", () => {
    const folder: GalleryItem = {
      kind: "folder",
      entry: { path: "/photos/folder", name: "folder", imageCount: null },
    };
    const shown = [folder, ...items.slice(0, 3)];
    const { rows } = buildRows(shown, 2, true);
    const { result } = renderHook(useVisibleItems, {
      initialProps: {
        ...props(),
        items: shown,
        virtualize: true,
        rows,
        virtualRows: rows.map((_, index) => ({
          index,
          key: index,
          start: index * 100,
          end: (index + 1) * 100,
          size: 100,
          lane: 0,
        })),
      },
    });
    expect(result.current.visibleFolders).toEqual([folder.entry.path]);
    expect(result.current.visiblePaths).toEqual(items.slice(0, 3).map((item) => item.entry.path));
  });

  it("follows masonry scrolling with one viewport of overscan above and below", () => {
    const layout = computeMasonry({
      items,
      aspectOf: () => 1,
      columns: 1,
      columnWidth: 100,
      gap: 0,
      grouped: false,
      headerHeight: 32,
    });
    const initial = { ...props(), virtualize: true, masonryLayout: layout, scrollTop: 210 };
    const { result, rerender } = renderHook(useVisibleItems, { initialProps: initial });
    // Content starts below the 10px top padding: visible range is [100, 400).
    expect(result.current.visiblePaths).toEqual(items.slice(1, 4).map((item) => item.entry.path));
    rerender({ ...initial, scrollTop: 310 });
    expect(result.current.visiblePaths).toEqual(items.slice(2, 5).map((item) => item.entry.path));
  });
});
