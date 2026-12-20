import type { KeyboardEvent } from "react";
import { COLUMNS } from "@/features/palette/constants";
import type { Mode } from "@/features/palette/types";
import type { PhotoSection } from "@/features/palette/results/photo-sections";

function chunk(cells: string[]): string[][] {
  return Array.from({ length: Math.ceil(cells.length / COLUMNS) }, (_, row) =>
    cells.slice(row * COLUMNS, (row + 1) * COLUMNS),
  );
}

/** The Search tab's results as rows of row values, as the grid lays them out. */
export function resultGrid(
  folders: string[],
  sections: PhotoSection[],
  needsSetup: boolean,
): string[][] {
  return [
    ...chunk(folders.map((path) => `folder:${path}`)),
    ...sections.flatMap((section) => chunk(section.photos.map((photo) => `photo:${photo.path}`))),
    ...(needsSetup ? [["setup"]] : []),
  ];
}

/**
 * The result a row below (or above) `highlighted`, keeping its column; `null` past the first or
 * last row. A value not in the grid moves to the first result.
 */
export function verticalStep(grid: string[][], highlighted: string, step: 1 | -1): string | null {
  const row = grid.findIndex((cells) => cells.includes(highlighted));
  if (row < 0) return grid[0]?.[0] ?? null;
  const target = grid[row + step];
  if (!target) return null;
  const column = grid[row]?.indexOf(highlighted) ?? 0;
  return target[Math.min(column, target.length - 1)] ?? null;
}

/**
 * The Search tab's keys (T6b, decided 2026-12-20). The field keeps focus and the results are a
 * highlighted grid; the keys go either to the words or to the results, never both:
 * - **In the words**, Left and Right move the text cursor (Left at the start selects the last
 *   pill, `useColorInput`). **Down** goes into the results: the first result is highlighted while
 *   typing (Enter opens it), so Down moves on from it, a row down. Up does nothing.
 * - **In the results**, every arrow moves between results: Up and Down keep the column and stop
 *   at the last row, Left and Right step through them and stop at either end. **Up from the first
 *   row** goes back to the words, the cursor after them.
 * True when the key was handled.
 */
export function moveInGrid({
  event,
  mode,
  grid,
  highlighted,
  highlight,
  inResults,
  setInResults,
}: {
  event: KeyboardEvent;
  mode: Mode;
  grid: string[][];
  highlighted: string;
  highlight: (value: string) => void;
  inResults: boolean;
  setInResults: (inResults: boolean) => void;
}): boolean {
  if (mode !== "search" || !event.key.startsWith("Arrow")) return false;
  const cells = grid.flat();
  if (cells.length === 0) return false;

  if (!inResults) {
    if (event.key === "ArrowDown") {
      setInResults(true);
      highlight(verticalStep(grid, highlighted, 1) ?? highlighted);
      return true;
    }
    // Up has nothing above the words; Left and Right are the text cursor's.
    return event.key === "ArrowUp";
  }

  if (event.key === "ArrowUp" || event.key === "ArrowDown") {
    const step = event.key === "ArrowDown" ? 1 : -1;
    const next = verticalStep(grid, highlighted, step);
    if (next !== null) highlight(next);
    else if (step === -1) {
      setInResults(false);
      const input = event.target;
      if (input instanceof HTMLInputElement) {
        input.setSelectionRange(input.value.length, input.value.length);
      }
    }
    return true;
  }
  const at = cells.indexOf(highlighted);
  const next = event.key === "ArrowLeft" ? at - 1 : at + 1;
  highlight(cells[Math.min(cells.length - 1, Math.max(0, next))] ?? highlighted);
  return true;
}
