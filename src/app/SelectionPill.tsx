import { useMemo } from "react";
import { FolderInput, Trash2, X } from "lucide-react";
import { AnimatePresence } from "motion/react";
import * as m from "motion/react-m";
import { Tip } from "@/components/ui/tooltip";
import { itemPath, type GalleryItem } from "@/features/grid/items";
import { trashPhotos } from "@/features/trash/actions";
import { formatCount } from "@/lib/format";
import { ACCENT_GLASS, DESTRUCTIVE_GLASS } from "@/lib/glass";
import { EASE_OUT } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { useUIStore } from "@/stores/ui-store";

/** The selection's count and actions, floating bottom centre over the grid. */
export function SelectionPill({ items }: { items: GalleryItem[] }) {
  const selectedPaths = useUIStore((state) => state.selectedPaths);
  const selectedCount = selectedPaths.length;
  // Only photos can be trashed; folders in the selection are left alone, as with the Delete key.
  const photoPaths = useMemo(() => {
    if (selectedPaths.length === 0) return [];
    const selected = new Set(selectedPaths);
    return items
      .filter((item) => item.kind === "image" && selected.has(itemPath(item)))
      .map(itemPath);
  }, [items, selectedPaths]);
  const clearSelection = useUIStore((state) => state.clearSelection);
  // The viewer covers the grid, so the selection is not shown over a photo.
  const viewing = useUIStore((state) => state.viewerPath !== null);

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-5 z-30 flex justify-center px-4">
      <AnimatePresence>
        {selectedCount > 0 && !viewing ? (
          <m.div
            initial={{ opacity: 0, y: "50%" }}
            animate={{ opacity: 1, y: 0, transition: { duration: 0.16, ease: EASE_OUT } }}
            exit={{ opacity: 0, y: "50%", transition: { duration: 0.12, ease: EASE_OUT } }}
            className="pointer-events-auto flex items-center gap-2"
          >
            {photoPaths.length > 0 ? (
              <Tip label="Move" side="top">
                {/* Placeholder asked for on 2026-12-07: moving is not built yet. */}
                <button
                  type="button"
                  aria-label="Move"
                  className={cn(
                    ACCENT_GLASS,
                    "flex size-10 items-center justify-center rounded-full text-white outline-none transition-colors hover:bg-kova-accent/85 focus-visible:ring-2 focus-visible:ring-ring",
                  )}
                >
                  <FolderInput className="size-4" />
                </button>
              </Tip>
            ) : null}
            <div
              className={cn(
                ACCENT_GLASS,
                "flex h-10 items-center gap-2 rounded-full pr-1.5 pl-4 text-[13px] font-medium text-white tabular-nums",
              )}
            >
              <span aria-live="polite">{formatCount(selectedCount, "item")} selected</span>
              <Tip label="Clear selection" shortcut="Esc" side="top">
                <button
                  type="button"
                  aria-label="Clear selection"
                  onClick={clearSelection}
                  className="flex size-7 items-center justify-center rounded-full outline-none transition-colors hover:bg-white/20 focus-visible:ring-2 focus-visible:ring-white"
                >
                  <X className="size-3.5" />
                </button>
              </Tip>
            </div>
            {photoPaths.length > 0 ? (
              <Tip label="Move to Trash" shortcut="Del" side="top">
                <button
                  type="button"
                  aria-label="Move to Trash"
                  onClick={() => void trashPhotos(photoPaths)}
                  className={cn(
                    DESTRUCTIVE_GLASS,
                    "flex size-10 items-center justify-center rounded-full text-destructive outline-none transition-colors hover:bg-[linear-gradient(color-mix(in_oklab,var(--destructive)_16%,transparent),color-mix(in_oklab,var(--destructive)_16%,transparent))] focus-visible:ring-2 focus-visible:ring-destructive",
                  )}
                >
                  <Trash2 className="size-4" />
                </button>
              </Tip>
            ) : null}
          </m.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
