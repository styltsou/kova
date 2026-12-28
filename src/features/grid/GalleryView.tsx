import { useCallback, useMemo, useRef } from "react";
import {
  FolderOpen,
  FolderUp,
  FolderX,
  ImageOff,
  Images,
  Loader2,
  RotateCw,
  ShieldAlert,
} from "lucide-react";
import { itemPath, type GalleryItem } from "@/features/grid/items";
import { GRID_PADDING } from "@/features/grid/layout/layout";
import { handleGridKeyDown, handleGridKeyUp } from "@/features/grid/interaction/grid-keyboard";
import { handlePhotoPress } from "@/features/grid/interaction/photo-press";
import { useGridSelection } from "@/features/grid/interaction/use-grid-selection";
import { useHoverPreview } from "@/features/grid/interaction/use-hover-preview";
import { GalleryItemsContext } from "@/features/grid/tiles/TileContextMenu";
import { GridRows } from "@/features/grid/viewport/GridRows";
import { MasonryTiles } from "@/features/grid/viewport/MasonryTiles";
import { VisibleThumbnails } from "@/features/grid/viewport/VisibleThumbnails";
import { useGridViewport } from "@/features/grid/viewport/use-grid-viewport";
import { useGalleryScroll } from "@/features/grid/viewport/use-gallery-scroll";
import { useVisibleItems } from "@/features/grid/viewport/use-visible-items";
import type { GalleryRenderProps } from "@/features/grid/viewport/types";
import type { MetadataMap } from "@/hooks/use-metadata";
import { mediaNoun } from "@/lib/features";
import { parentFolder } from "@/lib/format";
import { useUIStore } from "@/stores/ui-store";
import type { ApiError } from "@/types/gallery";

const SKELETON_TILES = 18;

interface GalleryViewProps {
  folderPath: string;
  items: GalleryItem[];
  metadata: MetadataMap | undefined;
  isLoading: boolean;
  error: ApiError | null;
  onRetry: () => void;
  onOpenFolder: (path: string) => void;
  onOpenFolderDialog: () => void;
  /** All photos: `items` are every photo under the folder. */
  allPhotos?: boolean;
  /**
   * Search results: `items` are ranked matches, captioned with their folder, never grouped.
   * `folderPath` is then the results' own key, so each search starts at the top.
   */
  search?: boolean;
  /** Preserve the existing clear gutter below the fixed folder search row while scrolling. */
  fixedTopGutter?: boolean;
  /** Told which photos are on screen, whenever that set changes. */
  onVisiblePathsChange?: (paths: string[]) => void;
}

export function GalleryView({
  folderPath,
  items,
  metadata,
  isLoading,
  error,
  onRetry,
  onOpenFolder,
  onOpenFolderDialog,
  allPhotos = false,
  search = false,
  fixedTopGutter = false,
  onVisiblePathsChange,
}: GalleryViewProps) {
  const selectedPaths = useUIStore((state) => state.selectedPaths);
  const focusedPath = useUIStore((state) => state.focusedPath);
  const viewerOpen = useUIStore((state) => state.viewerPath !== null);
  const groupByFolder = useUIStore((state) => state.groupByFolder);
  const folderCaptions = search || (allPhotos && !groupByFolder);
  const grouped = !search && allPhotos && groupByFolder;
  // Each view remembers its own scroll position for the same folder.
  const scrollKey = search ? `search:${folderPath}` : allPhotos ? `all:${folderPath}` : folderPath;

  const viewport = useGridViewport(items, grouped);
  const {
    thumbnailSize,
    columns,
    tileSize,
    rows,
    rowOfIndex,
    virtualize,
    virtualRows,
    viewportHeight,
    setScrollRef,
    rowVirtualizer,
  } = viewport;
  const selected = useMemo(() => new Set(selectedPaths), [selectedPaths]);
  const selectionMode = selectedPaths.length > 0;
  // One path-to-index map per `items`, shared by click, keyboard and focus handling.
  const indexByPath = useMemo(() => {
    const map = new Map<string, number>();
    items.forEach((item, index) => map.set(itemPath(item), index));
    return map;
  }, [items]);
  const hover = useHoverPreview({ items, metadata, viewerOpen, scrollKey, indexByPath });
  const { previewing, preloading, previewReader, setPreviewReader, stopHover } = hover;
  const { masonryLayout, scrollTop, handleScroll } = useGalleryScroll({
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
    onHoverScroll: hover.onScroll,
  });
  const { visiblePaths, visibleFolders } = useVisibleItems({
    virtualize,
    virtualRows,
    rows,
    items,
    masonryLayout,
    scrollTop,
    viewportHeight,
    onVisiblePathsChange,
  });
  // Rendered by every branch below, so the queue always hears what is on screen.
  const visibleReporter = <VisibleThumbnails images={visiblePaths} folders={visibleFolders} />;
  const onSelect = useGridSelection({
    items,
    indexByPath,
    onOpenFolder,
    previewing,
    previewReader,
  });
  // Tile menus read the latest items when they open, without re-rendering every memoized tile.
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const getItems = useCallback(() => itemsRef.current, []);

  const renderProps: GalleryRenderProps = {
    items,
    metadata,
    folderPath,
    columns,
    tileSize,
    selected,
    selectionMode,
    focusedPath,
    folderCaptions,
    previewing,
    preloading,
    setPreviewReader,
    stopHover,
    onSelect,
    onOpenFolder,
  };

  if (error) {
    // The backend's code, not its wording, picks the state. A folder that is gone or
    // unreadable deserves its own copy and its own way out; anything else keeps Try again.
    const gone = error.code === "notFound";
    const denied = error.code === "permissionDenied";
    const parent = parentFolder(folderPath);
    // In All photos there is no "up": the tree's root is what failed.
    const canGoUp = gone && !allPhotos && parent !== folderPath;
    const title = allPhotos
      ? "Couldn't load your photos"
      : gone
        ? "This folder no longer exists"
        : denied
          ? "Kova can't open this folder"
          : "This folder could not be opened";
    const body =
      gone && !allPhotos ? "It was moved or deleted while Kova had it open." : error.message;
    const Icon = gone ? FolderX : denied ? ShieldAlert : ImageOff;

    return (
      <section className="flex min-h-0 flex-1 flex-col items-center justify-center px-6 text-center">
        {visibleReporter}
        <span className="mb-4 flex size-11 items-center justify-center rounded-full bg-destructive/10 text-destructive">
          <Icon className="size-5" aria-hidden="true" />
        </span>
        <h2 className="text-sm font-medium">{title}</h2>
        <p className="mt-1 max-w-sm text-xs leading-5 text-muted-foreground">{body}</p>
        <div className="mt-4 flex items-center gap-2">
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex h-7 items-center gap-1.5 rounded-md border border-border px-2.5 text-xs font-medium hover:bg-muted"
          >
            <RotateCw className="size-3.5" aria-hidden="true" />
            Try again
          </button>
          {canGoUp ? (
            <button
              type="button"
              onClick={() => onOpenFolder(parent)}
              className="inline-flex h-7 items-center gap-1.5 rounded-md bg-primary px-2.5 text-xs font-medium text-primary-foreground hover:bg-primary/85"
            >
              <FolderUp className="size-3.5" aria-hidden="true" />
              Go to parent folder
            </button>
          ) : (
            <button
              type="button"
              onClick={onOpenFolderDialog}
              className="inline-flex h-7 items-center gap-1.5 rounded-md bg-primary px-2.5 text-xs font-medium text-primary-foreground hover:bg-primary/85"
            >
              <FolderOpen className="size-3.5" aria-hidden="true" />
              Open another folder
            </button>
          )}
        </div>
      </section>
    );
  }

  if (isLoading && items.length === 0) {
    return (
      <section className="flex min-h-0 flex-1 flex-col">
        {visibleReporter}
        <div
          className="flex-1 overflow-hidden"
          style={{ paddingInline: GRID_PADDING, paddingTop: GRID_PADDING }}
          aria-busy="true"
          aria-label="Loading folder"
        >
          <div
            className="grid gap-2"
            style={{
              gridTemplateColumns: `repeat(auto-fill, minmax(min(100%, ${thumbnailSize}px), 1fr))`,
            }}
          >
            {Array.from({ length: SKELETON_TILES }, (_, index) => (
              <div
                key={index}
                className="aspect-square animate-pulse rounded-tile bg-muted/60"
                aria-hidden="true"
              />
            ))}
          </div>
          <span className="sr-only">
            <Loader2 className="animate-spin" /> Loading folder
          </span>
        </div>
      </section>
    );
  }

  if (items.length === 0) {
    return (
      <section className="flex min-h-0 flex-1 flex-col">
        {visibleReporter}
        <div className="flex flex-1 flex-col items-center justify-center px-6 pb-16 text-center">
          <span className="mb-4 flex size-11 items-center justify-center rounded-full bg-muted text-muted-foreground">
            <Images className="size-5" aria-hidden="true" />
          </span>
          <h2 className="text-sm font-medium">
            {allPhotos
              ? `No ${mediaNoun("or")} in this folder or its subfolders`
              : `No ${mediaNoun("or")} here`}
          </h2>
          <p className="mt-1 max-w-xs text-xs leading-5 text-muted-foreground">
            {allPhotos
              ? `Add ${mediaNoun("or")}, or open a different folder.`
              : `Kova shows ${mediaNoun("and")} directly inside the selected folder. Add some or open a different folder.`}
          </p>
          <button
            type="button"
            onClick={onOpenFolderDialog}
            className="mt-4 inline-flex h-7 items-center gap-1.5 rounded-md border border-border bg-background px-2.5 text-xs font-medium hover:bg-muted"
          >
            <FolderOpen className="size-3.5" aria-hidden="true" />
            Open folder
          </button>
        </div>
      </section>
    );
  }

  return (
    <GalleryItemsContext.Provider value={getItems}>
      <section className="@container flex min-h-0 flex-1 flex-col">
        {visibleReporter}
        <div
          ref={setScrollRef}
          onScroll={handleScroll}
          onKeyDown={(event) =>
            handleGridKeyDown(event, {
              items,
              indexByPath,
              masonryLayout,
              grouped,
              rows,
              rowOfIndex,
              columns,
              metadata,
              onOpenFolder,
            })
          }
          onKeyUp={handleGridKeyUp}
          onPointerMove={hover.handlePointerMove}
          onPointerLeave={hover.handlePointerLeave}
          onPointerDown={(event) => handlePhotoPress(event, items, tileSize, stopHover)}
          onDragStart={stopHover}
          onContextMenu={stopHover}
          tabIndex={0}
          role="region"
          aria-labelledby="gallery-heading"
          aria-describedby="gallery-help"
          style={
            fixedTopGutter && scrollTop > 0
              ? { clipPath: `inset(${GRID_PADDING}px 0 0)` }
              : undefined
          }
          className="kova-scrollbar min-h-0 flex-1 overflow-y-auto outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring/40"
        >
          <p id="gallery-help" className="sr-only">
            Use the arrow keys to move between items, Enter to open a folder or photo, Space to
            select, and Escape to clear the selection.
          </p>

          <div
            style={{
              // Reserve the right inset against the gallery width, even between measurements.
              width: `min(100%, calc(100cqw - ${GRID_PADDING}px))`,
              paddingTop: GRID_PADDING,
              paddingBottom: GRID_PADDING,
              paddingLeft: GRID_PADDING,
            }}
          >
            {masonryLayout ? (
              <MasonryTiles
                {...renderProps}
                layout={masonryLayout}
                scrollTop={scrollTop}
                viewportHeight={viewportHeight}
              />
            ) : (
              <GridRows
                {...renderProps}
                rows={rows}
                virtualRows={virtualRows}
                virtualize={virtualize}
                totalSize={virtualize ? rowVirtualizer.getTotalSize() : 0}
              />
            )}
          </div>
        </div>
      </section>
    </GalleryItemsContext.Provider>
  );
}
