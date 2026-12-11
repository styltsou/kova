import { useCallback, useRef } from "react";
import type { MouseEvent } from "react";
import { FolderFace } from "@/components/shared/media/folder-face";
import { FOLDER_PATH } from "@/components/shared/media/folder-path";
import { useIsDropTarget } from "@/features/drag/drag-store";
import { useFolderSummary } from "@/features/folders/use-folder-summary";
import { cn } from "@/lib/utils";
import { SelectionCheck } from "@/features/grid/tiles/SelectionCheck";
import { TileContextMenu } from "@/features/grid/tiles/TileContextMenu";
import { FOLDER_PREVIEW_LIMIT, type FolderEntry } from "@/types/gallery";

interface FolderTileProps {
  entry: FolderEntry;
  /** Side of the (square) tile in CSS pixels; picks the preview thumbnails' bucket. */
  tileSize: number;
  index: number;
  selected: boolean;
  selectionMode: boolean;
  focused: boolean;
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
}

export function FolderTile({
  entry,
  tileSize,
  index,
  selected,
  selectionMode,
  focused,
  onClick,
}: FolderTileProps) {
  const dropTarget = useIsDropTarget(entry.path, "grid");
  const summaryQuery = useFolderSummary(entry.path);
  const summary = summaryQuery.data;
  // A preview whose file is gone (deleted or moved outside Kova, which the open folder's watcher
  // does not see inside subfolders) fails to load. The card then asks for its summary again, so
  // the next photo takes its place. Once per file: one that exists but cannot be thumbnailed
  // stays failed instead of refetching forever.
  const refetched = useRef(new Set<string>());
  const refetchSummary = summaryQuery.refetch;
  const handlePrintFailed = useCallback(
    (path: string) => {
      if (refetched.current.has(path)) return;
      refetched.current.add(path);
      void refetchSummary();
    },
    [refetchSummary],
  );
  const previews = summary?.previews.slice(0, FOLDER_PREVIEW_LIMIT) ?? [];
  const empty =
    summary !== undefined &&
    summary.photoCount === 0 &&
    summary.videoCount === 0 &&
    summary.folderCount === 0;
  // Quiet, not hidden. A selected folder is shown at full strength like any other.
  const dimmed = empty && !selected && !dropTarget;

  return (
    <TileContextMenu path={entry.path}>
      <button
        type="button"
        data-gallery-index={index}
        data-drop-folder={entry.path}
        data-drop-zone="grid"
        data-drop-active={dropTarget || undefined}
        tabIndex={focused ? 0 : -1}
        aria-pressed={selected}
        aria-label={`Folder ${entry.name}`}
        data-dimmed={dimmed || undefined}
        data-folder-previews={previews.length > 0 ? previews.length : undefined}
        onClick={onClick}
        className={cn(
          // The folder is the whole tile. `@container`: its radii and the prints' corners scale with
          // the tile (cqw).
          "@container group relative block size-full select-none rounded-tile text-left",
          // Keyboard focus is drawn along the folder's silhouette (below), not around the tile.
          "outline-none",
        )}
      >
        <FolderFace
          name={entry.name}
          summary={summary}
          tileSize={tileSize}
          onPrintFailed={handlePrintFailed}
          dimmed={dimmed}
        />

        {selected || dropTarget ? (
          <svg
            aria-hidden="true"
            data-testid={selected ? "folder-selected-outline" : "folder-drop-outline"}
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            className="pointer-events-none absolute inset-0 z-30 size-full overflow-visible fill-none stroke-kova-accent stroke-2"
          >
            <path d={FOLDER_PATH} vectorEffect="non-scaling-stroke" />
          </svg>
        ) : null}

        {/* Keyboard focus: the silhouette, tab included, just outside the selection outline. */}
        <svg
          aria-hidden="true"
          data-testid="folder-focus-outline"
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          className="pointer-events-none absolute inset-0 z-30 hidden size-full overflow-visible fill-none stroke-ring [stroke-width:5] group-focus-visible:block"
        >
          <path d={FOLDER_PATH} vectorEffect="non-scaling-stroke" />
        </svg>

        <SelectionCheck selected={selected} selectionMode={selectionMode} />
      </button>
    </TileContextMenu>
  );
}
