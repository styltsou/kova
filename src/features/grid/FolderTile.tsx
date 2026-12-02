import type { MouseEvent } from "react";
import { Folder } from "lucide-react";
import { useFolderSummary } from "@/hooks/use-folder-summary";
import { formatCount } from "@/lib/format";
import { SelectionCheck } from "@/features/grid/SelectionCheck";
import { cn } from "@/lib/utils";
import type { FolderEntry } from "@/types/gallery";

interface FolderTileProps {
  entry: FolderEntry;
  index: number;
  selected: boolean;
  selectionMode: boolean;
  focused: boolean;
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
}

function describe(summary: { folderCount: number; imageCount: number }): string {
  const parts = [
    summary.imageCount > 0 ? formatCount(summary.imageCount, "photo") : null,
    summary.folderCount > 0 ? formatCount(summary.folderCount, "folder") : null,
  ].filter((part): part is string => part !== null);
  return parts.length > 0 ? parts.join(" · ") : "Empty";
}

export function FolderTile({
  entry,
  index,
  selected,
  selectionMode,
  focused,
  onClick,
}: FolderTileProps) {
  const summary = useFolderSummary(entry.path).data;
  const empty = summary !== undefined && summary.imageCount === 0 && summary.folderCount === 0;
  // Quiet, not hidden. A selected folder is shown at full strength like any other.
  const dimmed = empty && !selected;
  const dimClass = dimmed && "opacity-60 group-hover:opacity-100 group-focus-visible:opacity-100";

  return (
    <button
      type="button"
      data-gallery-index={index}
      tabIndex={focused ? 0 : -1}
      aria-pressed={selected}
      aria-label={`Folder ${entry.name}`}
      data-dimmed={dimmed || undefined}
      onClick={onClick}
      className={cn(
        "group relative flex size-full select-none flex-col items-center justify-center gap-1.5 overflow-hidden rounded-tile px-2 text-center",
        "outline-none transition-[background-color,box-shadow] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
        dimmed ? "bg-transparent hover:bg-muted/50" : "bg-muted/50 hover:bg-muted",
        selected
          ? "ring-2 ring-inset ring-folio-accent"
          : "ring-1 ring-inset ring-black/5 hover:ring-black/20 dark:ring-white/5 dark:hover:ring-white/20",
      )}
    >
      <Folder
        className={cn(
          "size-9 shrink-0 transition-[color,opacity]",
          selected
            ? "text-folio-accent"
            : "text-muted-foreground/55 group-hover:text-muted-foreground",
          dimClass,
        )}
        strokeWidth={1.5}
        aria-hidden="true"
      />

      <span
        className={cn(
          "w-full truncate text-[11px] font-medium leading-4 text-foreground/80",
          dimClass,
        )}
      >
        {entry.name}
      </span>
      <span
        className={cn(
          "-mt-1 min-h-4 w-full truncate text-[10px] leading-4 tabular-nums text-muted-foreground",
          dimClass,
        )}
      >
        {summary ? describe(summary) : null}
      </span>

      <SelectionCheck selected={selected} selectionMode={selectionMode} />
    </button>
  );
}
