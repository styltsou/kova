import type { MouseEvent } from "react";
import type { GalleryItem } from "@/features/grid/items";
import type { PreviewPositionReader } from "@/features/grid/tiles/HoverPreview";
import type { MetadataMap } from "@/hooks/use-metadata";

/** Shared inputs to square-row and masonry rendering; no data fetching or store access. */
export interface GalleryRenderProps {
  items: GalleryItem[];
  metadata: MetadataMap | undefined;
  folderPath: string;
  columns: number;
  tileSize: number;
  selected: ReadonlySet<string>;
  selectionMode: boolean;
  focusedPath: string | null;
  folderCaptions: boolean;
  previewing: string | null;
  preloading: string | null;
  setPreviewReader: (reader: PreviewPositionReader | null) => void;
  stopHover: () => void;
  onSelect: (event: MouseEvent<HTMLButtonElement>, item: GalleryItem) => void;
  onOpenFolder: (path: string) => void;
}
