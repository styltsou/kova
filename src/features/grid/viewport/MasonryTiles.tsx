import { itemPath } from "@/features/grid/items";
import { GRID_GAP, GRID_PADDING, SECTION_HEADER_HEIGHT } from "@/features/grid/layout/layout";
import { visibleHeaders, visibleItems, type MasonryLayout } from "@/features/grid/layout/masonry";
import { GalleryTile } from "@/features/grid/tiles/GalleryTile";
import { SectionHeader } from "@/features/grid/tiles/SectionHeader";
import type { GalleryRenderProps } from "@/features/grid/viewport/types";

export function MasonryTiles({
  layout,
  scrollTop,
  viewportHeight,
  columns,
  tileSize,
  folderPath,
  onOpenFolder,
  items,
  metadata,
  selected,
  selectionMode,
  focusedPath,
  folderCaptions,
  previewing,
  preloading,
  setPreviewReader,
  stopHover,
  onSelect,
}: GalleryRenderProps & {
  layout: MasonryLayout;
  scrollTop: number;
  viewportHeight: number;
}) {
  const from = scrollTop - GRID_PADDING - viewportHeight;
  const to = from + 3 * viewportHeight;
  const contentWidth = columns * tileSize + (columns - 1) * GRID_GAP;

  return (
    <div className="relative w-full" style={{ height: layout.totalHeight }}>
      {visibleHeaders(layout, from, to).map((headerIndex) => {
        const header = layout.headers[headerIndex];
        if (!header) return null;
        return (
          <div
            key={`header-${header.firstIndex}`}
            className="absolute"
            style={{
              left: 0,
              top: header.top,
              width: contentWidth,
              height: SECTION_HEADER_HEIGHT,
            }}
          >
            <SectionHeader
              rootPath={folderPath}
              folder={header.folder}
              count={header.count}
              onOpenFolder={onOpenFolder}
            />
          </div>
        );
      })}
      {visibleItems(layout, from, to).map((index) => {
        const item = items[index];
        if (!item) return null;
        const height = layout.height[index] ?? tileSize;
        return (
          <div
            key={itemPath(item)}
            className="absolute"
            style={{
              left: layout.left[index],
              top: layout.top[index],
              width: tileSize,
              height,
            }}
          >
            <GalleryTile
              item={item}
              index={index}
              tileSize={tileSize}
              bucketSize={Math.min(tileSize, height)}
              meta={item.kind === "image" ? metadata?.get(item.entry.path) : undefined}
              selected={selected.has(itemPath(item))}
              selectionMode={selectionMode}
              focused={focusedPath === itemPath(item)}
              folderCaption={folderCaptions}
              previewing={previewing === itemPath(item)}
              preloading={preloading === itemPath(item)}
              onPreviewReader={setPreviewReader}
              onPreviewEnd={stopHover}
              onSelect={onSelect}
            />
          </div>
        );
      })}
    </div>
  );
}
