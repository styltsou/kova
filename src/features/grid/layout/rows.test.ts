import { describe, expect, it } from "vitest";
import type { GalleryItem } from "@/features/grid/items";
import { buildRows, moveVertical } from "@/features/grid/layout/rows";

/** Sections of the given sizes, one folder each. */
function sections(...sizes: number[]): GalleryItem[] {
  return sizes.flatMap((size, section) =>
    Array.from({ length: size }, (_, index): GalleryItem => {
      const name = `${section}-${index}.jpg`;
      return {
        kind: "image",
        folder: `f${section}`,
        entry: { path: `/r/f${section}/${name}`, name, size: 1, modifiedAtMs: 1, kind: "jpeg" },
      };
    }),
  );
}

describe("buildRows", () => {
  it("covers uneven sections with 1 to 12 columns", () => {
    const sizes = [1, 13, 4, 12, 7];
    const items = sections(...sizes);
    for (let columns = 1; columns <= 12; columns += 1) {
      const { rows, rowOfIndex } = buildRows(items, columns, true);
      const headers = rows.flatMap((row) => (row.kind === "header" ? [row] : []));
      expect(headers.map((row) => row.count)).toEqual(sizes);
      expect(headers.map((row) => row.firstIndex)).toEqual([0, 1, 14, 18, 30]);
      expect(rows).toHaveLength(
        sizes.reduce((total, size) => total + 1 + Math.ceil(size / columns), 0),
      );
      let next = 0;
      rows.forEach((row, at) => {
        if (row.kind === "header") {
          expect(row.firstIndex).toBe(next);
          return;
        }
        expect(row.start).toBe(next);
        expect(row.end - row.start).toBeGreaterThan(0);
        expect(row.end - row.start).toBeLessThanOrEqual(columns);
        for (; next < row.end; next += 1) expect(rowOfIndex[next]).toBe(at);
      });
      expect(next).toBe(items.length);
    }
  });

  it("has no headers when not grouped", () => {
    const { rows } = buildRows(sections(1, 5), 4, false);
    expect(rows).toEqual([
      { kind: "tiles", start: 0, end: 4 },
      { kind: "tiles", start: 4, end: 6 },
    ]);
  });
});

describe("moveVertical", () => {
  // Three columns: [0 1 2] [3] | header | [4 5] | header | [6 7 8] [9 10]
  const { rows, rowOfIndex } = buildRows(sections(4, 2, 5), 3, true);
  const move = (index: number, delta: number) => moveVertical(rows, rowOfIndex, index, delta);

  it("keeps the column, or takes the last tile of a shorter row, across headers", () => {
    expect(move(2, 1)).toBe(3);
    expect(move(3, 1)).toBe(4);
    expect(move(5, 1)).toBe(7);
    expect(move(8, 1)).toBe(10);
    expect(move(8, -1)).toBe(5);
    expect(move(4, -1)).toBe(3);
    expect(move(3, -1)).toBe(0);
  });

  it("stays put at the ends", () => {
    expect(move(1, -1)).toBe(1);
    expect(move(9, 1)).toBe(9);
    expect(move(10, 1)).toBe(10);
  });
});
