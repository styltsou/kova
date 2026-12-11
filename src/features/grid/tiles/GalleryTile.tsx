import { memo, type MouseEvent } from "react";
import type { GalleryItem } from "@/features/grid/items";
import { FolderTile } from "@/features/grid/tiles/FolderTile";
import { ImageTile } from "@/features/grid/tiles/ImageTile";
import type { PreviewPositionReader } from "@/features/grid/tiles/HoverPreview";
import type { ImageMeta } from "@/types/gallery";

interface TileProps {
  item: GalleryItem;
  index: number;
  tileSize: number;
  /** Shorter side of a non-square (masonry) tile. */
  bucketSize?: number;
  /** The photo's details; each tile gets only its own, so new details re-render only it. */
  meta: ImageMeta | undefined;
  selected: boolean;
  /** True while anything is checked: unchecked tiles then show an empty check. */
  selectionMode: boolean;
  focused: boolean;
  /** Name each photo's folder in its hover caption. */
  folderCaption: boolean;
  previewing: boolean;
  preloading: boolean;
  onPreviewReader: (reader: PreviewPositionReader | null) => void;
  onPreviewEnd: () => void;
  onSelect: (event: MouseEvent<HTMLButtonElement>, item: GalleryItem) => void;
}

/**
 * Memoized: scrolling, hovering and focus re-render the grid often, and only the tiles whose props
 * changed need to render again. Every prop is a primitive or keeps its identity between renders.
 */
export const GalleryTile = memo(function GalleryTile({
  item,
  index,
  tileSize,
  bucketSize,
  meta,
  selected,
  selectionMode,
  focused,
  folderCaption,
  previewing,
  preloading,
  onPreviewReader,
  onPreviewEnd,
  onSelect,
}: TileProps) {
  const handleClick = (event: MouseEvent<HTMLButtonElement>) => onSelect(event, item);

  if (item.kind === "folder") {
    return (
      <FolderTile
        entry={item.entry}
        tileSize={tileSize}
        index={index}
        selected={selected}
        selectionMode={selectionMode}
        focused={focused}
        onClick={handleClick}
      />
    );
  }

  return (
    <ImageTile
      entry={item.entry}
      meta={meta}
      tileSize={tileSize}
      bucketSize={bucketSize}
      index={index}
      selected={selected}
      selectionMode={selectionMode}
      focused={focused}
      captionFolder={folderCaption ? item.folder : undefined}
      onClick={handleClick}
      previewing={previewing}
      preloading={preloading}
      onPreviewReader={onPreviewReader}
      onPreviewEnd={onPreviewEnd}
    />
  );
});
