import type { KeyboardEvent } from "react";
import { COLUMNS } from "@/features/palette/constants";
import type { Mode } from "@/features/palette/types";
import type { PhotoSection } from "@/features/palette/results/photo-sections";

function chunk(cells: string[]): string[][] {
  return Array.from({ length: Math.ceil(cells.length / COLUMNS) }, (_, row) =>
    cells.slice(row * COLUMNS, (row + 1) * COLUMNS),
  );
}

/**
 * The Search tab is a grid. Up and down keep the column; left and right step through it, but
 * only once the text cursor is at the end, and Left on the first item gives the cursor back.
 */
export function moveInGrid({
  event,
  mode,
  folders,
  sections,
  needsSetup,
  highlighted,
  highlight,
}: {
  event: KeyboardEvent;
  mode: Mode;
  folders: string[];
  sections: PhotoSection[];
  needsSetup: boolean;
  highlighted: string;
  highlight: (value: string) => void;
}): boolean {
    if (mode !== "search" || !event.key.startsWith("Arrow")) return false;
    const grid = [
      ...chunk(folders.map((path) => `folder:${path}`)),
      ...sections.flatMap((section) => chunk(section.photos.map((photo) => `photo:${photo.path}`))),
      ...(needsSetup ? [["setup"]] : []),
    ];
    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      const row = grid.findIndex((cells) => cells.includes(highlighted));
      if (row < 0) return false;
      const column = grid[row]?.indexOf(highlighted) ?? 0;
      const step = event.key === "ArrowDown" ? 1 : -1;
      const target = grid[(row + step + grid.length) % grid.length] ?? [];
      highlight(target[Math.min(column, target.length - 1)] ?? highlighted);
      return true;
    }
    const input = event.target;
    if (input instanceof HTMLInputElement && input.selectionStart !== input.value.length) {
      return false;
    }
    const cells = grid.flat();
    const at = cells.indexOf(highlighted);
    if (event.key === "ArrowLeft") {
      if (at <= 0) return false;
      highlight(cells[at - 1] ?? highlighted);
    } else {
      highlight(cells[at + 1] ?? highlighted);
    }
    return true;
}
