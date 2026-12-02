import { Check } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * The check in a tile's corner. It is invisible until something is selected: a checked tile
 * shows it filled, and while any tile is checked (selection mode) every other tile shows an
 * empty one. It never appears on hover. See docs/interaction.md.
 */
export function SelectionCheck({
  selected,
  selectionMode,
}: {
  selected: boolean;
  selectionMode: boolean;
}) {
  return (
    <span
      aria-hidden="true"
      data-selection-check={selected ? "checked" : selectionMode ? "empty" : "hidden"}
      className={cn(
        "pointer-events-none absolute left-1.5 top-1.5 flex size-5 items-center justify-center rounded-full border shadow-sm transition-opacity duration-100",
        selected
          ? "border-folio-accent bg-folio-accent text-white opacity-100"
          : selectionMode
            ? "border-white/80 bg-black/25 text-transparent opacity-100"
            : "border-transparent opacity-0",
      )}
    >
      <Check className="size-3" strokeWidth={3} />
    </span>
  );
}
