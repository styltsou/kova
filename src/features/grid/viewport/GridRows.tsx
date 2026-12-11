import type { VirtualItem } from "@tanstack/react-virtual";
import { itemPath } from "@/features/grid/items";
import { GRID_GAP, SECTION_HEADER_HEIGHT } from "@/features/grid/layout/layout";
import type { GridRow } from "@/features/grid/layout/rows";
import { GalleryTile } from "@/features/grid/tiles/GalleryTile";
import { SectionHeader } from "@/features/grid/tiles/SectionHeader";
import { MAX_PLACEHOLDER_TILES } from "@/features/grid/viewport/use-grid-viewport";
import type { GalleryRenderProps } from "@/features/grid/viewport/types";

/** Square rows, virtualized once measured and bounded to a screenful before measurement. */
export function GridRows({
  rows,
  virtualRows,
  virtualize,
  totalSize,
  ...props
}: GalleryRenderProps & {
  rows: GridRow[];
  virtualRows: VirtualItem[];
  virtualize: boolean;
  totalSize: number;
}) {
  const { tileSize } = props;
  return virtualize ? (
    <div className="relative w-full" style={{ height: totalSize }}>
      {virtualRows.map((virtualRow) => {
        const row = rows[virtualRow.index];
        if (!row) return null;

        return (
          <div
            key={virtualRow.key}
            className="absolute left-0 top-0 w-full"
            style={{
              height: row.kind === "header" ? SECTION_HEADER_HEIGHT : tileSize,
              transform: `translateY(${virtualRow.start}px)`,
            }}
          >
            <GridRowContent row={row} {...props} />
          </div>
        );
      })}
    </div>
  ) : (
    rows
      .filter((row) => (row.kind === "header" ? row.firstIndex : row.start) < MAX_PLACEHOLDER_TILES)
      .map((row) =>
        row.kind === "header" ? (
          <div key={`header-${row.firstIndex}`} style={{ height: SECTION_HEADER_HEIGHT }}>
            <GridRowContent row={row} {...props} />
          </div>
        ) : (
          <div key={`tiles-${row.start}`} style={{ height: tileSize, marginBottom: GRID_GAP }}>
            <GridRowContent row={row} {...props} />
          </div>
        ),
      )
  );
}

function GridRowContent({
  row,
  folderPath,
  onOpenFolder,
  columns,
  items,
  tileSize,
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
}: GalleryRenderProps & { row: GridRow }) {
  if (row.kind === "header") {
    return (
      <SectionHeader
        rootPath={folderPath}
        folder={row.folder}
        count={row.count}
        onOpenFolder={onOpenFolder}
      />
    );
  }

  return (
    <div
      className="grid h-full"
      style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`, gap: GRID_GAP }}
    >
      {items.slice(row.start, row.end).map((item, column) => (
        <GalleryTile
          key={itemPath(item)}
          item={item}
          index={row.start + column}
          tileSize={tileSize}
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
      ))}
    </div>
  );
}
