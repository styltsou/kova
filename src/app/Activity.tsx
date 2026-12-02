import { Loader2, TriangleAlert, X } from "lucide-react";
import { Tip } from "@/components/ui/tooltip";
import { formatCount } from "@/lib/format";
import { useUIStore } from "@/stores/ui-store";
import type { ApiError, EditProgress, MetadataProgress } from "@/types/gallery";

interface ActivityProps {
  watchError: ApiError | null;
  metadataProgress: MetadataProgress | null;
  thumbPending: number;
  editProgress: EditProgress | null;
}

/**
 * Quiet, transient status that lives in the title bar: the selection, background work, and a
 * live-update failure. It renders nothing at all when there is nothing to say.
 */
export function Activity({
  watchError,
  metadataProgress,
  thumbPending,
  editProgress,
}: ActivityProps) {
  const selectedCount = useUIStore((state) => state.selectedPaths.length);
  const clearSelection = useUIStore((state) => state.clearSelection);

  const work: string[] = [];
  if (editProgress) {
    work.push(`Rotating photos ${editProgress.completed} of ${editProgress.total}`);
  }
  if (metadataProgress) {
    work.push(
      `Reading photo details ${metadataProgress.completed.toLocaleString()} of ${metadataProgress.total.toLocaleString()}`,
    );
  }
  if (thumbPending > 0) work.push(`${formatCount(thumbPending, "thumbnail")} queued`);

  return (
    <div className="flex items-center gap-2" data-no-drag>
      {watchError ? (
        <Tip label={`Live updates unavailable. ${watchError.message}`}>
          <span
            role="status"
            className="flex size-6 items-center justify-center text-amber-600 dark:text-amber-500"
          >
            <TriangleAlert className="size-3.5" aria-label="Live updates unavailable" />
          </span>
        </Tip>
      ) : null}

      {work.length > 0 ? (
        <Tip label={work.join(" · ")}>
          <span role="status" className="flex size-6 items-center justify-center">
            <Loader2 className="size-3.5 animate-spin text-muted-foreground" aria-hidden="true" />
            <span className="sr-only">{work.join(", ")}</span>
          </span>
        </Tip>
      ) : null}

      {selectedCount > 0 ? (
        <span className="flex h-6 items-center gap-1 rounded-md bg-folio-accent/10 pl-2 pr-0.5 text-[12px] font-medium tabular-nums text-folio-accent">
          <span aria-live="polite">{formatCount(selectedCount, "item")} selected</span>
          <Tip label="Clear selection" shortcut="Esc">
            <button
              type="button"
              aria-label="Clear selection"
              onClick={clearSelection}
              className="flex size-5 items-center justify-center rounded-sm hover:bg-folio-accent/15"
            >
              <X className="size-3" />
            </button>
          </Tip>
        </span>
      ) : null}
    </div>
  );
}
