import { describe, expect, it } from "vitest";
import { fitBreadcrumbs, LAST_MAX_WIDTH, SEGMENT_MAX_WIDTH } from "@/app/title-bar/breadcrumb-fit";
import type { Breadcrumb } from "@/lib/format";

function crumbs(...names: string[]): Breadcrumb[] {
  return names.map((name, index) => ({ name, path: `/${names.slice(0, index + 1).join("/")}` }));
}

const names = (list: Breadcrumb[]) => list.map((crumb) => crumb.name);

describe("fitBreadcrumbs", () => {
  it("shows everything while the row is not measured yet", () => {
    const path = crumbs("Home", "A", "B", "C", "D");
    expect(fitBreadcrumbs(path, 0)).toEqual({ head: path, hidden: [], tail: [] });
  });

  it("shows everything when it fits", () => {
    const path = crumbs("Home", "Pictures", "Iceland", "Day 1");
    const fitted = fitBreadcrumbs(path, 600);
    expect(names(fitted.head)).toEqual(["Home", "Pictures", "Iceland", "Day 1"]);
    expect(fitted.hidden).toEqual([]);
    expect(fitted.tail).toEqual([]);
  });

  it("never folds a path of one or two segments", () => {
    const path = crumbs("Home", "A very long folder name that cannot possibly fit anywhere here");
    expect(fitBreadcrumbs(path, 40).hidden).toEqual([]);
  });

  it("folds the middle of a long path and keeps the first and last segments", () => {
    const path = crumbs("Home", "Pictures", "2024", "Iceland", "Reykjavik", "Harbour", "Day 1");
    const fitted = fitBreadcrumbs(path, 300);
    expect(names(fitted.head)).toEqual(["Home"]);
    expect(names(fitted.tail)[fitted.tail.length - 1]).toBe("Day 1");
    expect(fitted.hidden.length).toBeGreaterThan(0);
    // Nothing is lost or reordered.
    expect([...fitted.head, ...fitted.hidden, ...fitted.tail]).toEqual(path);
  });

  it("keeps more of the end of the path the more room there is", () => {
    const path = crumbs("Home", "Pictures", "2024", "Iceland", "Reykjavik", "Harbour", "Day 1");
    const narrow = fitBreadcrumbs(path, 240);
    const wide = fitBreadcrumbs(path, 400);
    expect(wide.tail.length).toBeGreaterThan(narrow.tail.length);
    expect(wide.hidden.length).toBeLessThan(narrow.hidden.length);
  });

  it("folds sooner when the names are long", () => {
    const short = crumbs("Home", "a", "b", "c", "d");
    const long = crumbs("Home", "Family holidays", "Summer in the mountains", "Day trips", "Lake");
    expect(fitBreadcrumbs(short, 330).hidden).toEqual([]);
    expect(fitBreadcrumbs(long, 330).hidden.length).toBeGreaterThan(0);
  });

  it("keeps the last segment even when only it fits, cut short", () => {
    const path = crumbs(
      "Home",
      "A",
      "B",
      "A very long last folder name that is cut short on screen",
    );
    const fitted = fitBreadcrumbs(path, 120);
    expect(names(fitted.head)).toEqual(["Home"]);
    expect(names(fitted.hidden)).toEqual(["A", "B"]);
    expect(names(fitted.tail)).toEqual([
      "A very long last folder name that is cut short on screen",
    ]);
  });

  it("caps how wide one segment counts, so one long name does not fold the rest", () => {
    const longName = "x".repeat(200);
    const path = crumbs("Home", longName, "B");
    // Home + capped middle + B all fit in a row as wide as the caps allow.
    const room = 60 + SEGMENT_MAX_WIDTH + 12 + 40;
    expect(fitBreadcrumbs(path, room).hidden).toEqual([]);
    expect(LAST_MAX_WIDTH).toBeGreaterThan(SEGMENT_MAX_WIDTH);
  });
});
