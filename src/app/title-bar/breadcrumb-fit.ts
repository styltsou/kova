import type { Breadcrumb } from "@/lib/format";

/**
 * Deciding which breadcrumb segments to show. The title bar has one row of limited width: long
 * names are cut with an ellipsis, and when the whole path still does not fit, the middle of it
 * folds into a "…" menu, the way file managers do. The first segment (Home or `/`) and the last
 * (where you are) always stay.
 *
 * Widths are estimated from the character count rather than measured, so the decision is the
 * same on every run and needs no DOM. They are calibrated for Geist at 13px; being a little
 * generous only means folding a segment early.
 */

/** A segment's horizontal padding (`px-1.5` on both sides) in pixels. */
const PADDING = 12;
/** The slash between two segments: 6.2px of Geist at 13px, plus `px-0.5`. */
const SEPARATOR = 11;
/** The "…" button, with the separator after it. */
const OVERFLOW = 28 + SEPARATOR;
/** Average width of one character: 6.7px regular, 7px semibold, plus a margin. */
const CHAR = 7.2;
/** A folder segment is cut with an ellipsis beyond this width (`max-w-40`). */
export const SEGMENT_MAX_WIDTH = 160;
/** The last segment may be longer, since it is the one you are looking at. */
export const LAST_MAX_WIDTH = 320;

export interface FittedBreadcrumbs {
  /** Shown before the "…" menu; with nothing hidden, every segment. */
  head: Breadcrumb[];
  /** Folded into the "…" menu, in path order. */
  hidden: Breadcrumb[];
  /** Shown after the "…" menu, ending with the last segment. */
  tail: Breadcrumb[];
}

function segmentWidth(name: string, index: number, last: boolean): number {
  const text = Math.min(last ? LAST_MAX_WIDTH : SEGMENT_MAX_WIDTH, name.length * CHAR + PADDING);
  return text + (index > 0 ? SEPARATOR : 0);
}

/**
 * Split `crumbs` for a row `available` pixels wide. A width of zero or less means the row is not
 * measured yet, and everything is shown.
 */
export function fitBreadcrumbs(
  crumbs: readonly Breadcrumb[],
  available: number,
): FittedBreadcrumbs {
  const all = { head: [...crumbs], hidden: [], tail: [] };
  if (available <= 0 || crumbs.length <= 2) return all;

  const last = crumbs.length - 1;
  const widths = crumbs.map((crumb, index) => segmentWidth(crumb.name, index, index === last));
  if (widths.reduce((sum, width) => sum + width, 0) <= available) return all;

  // Keep the first segment and the last, then take segments back from the end while they fit.
  // The last always stays, even when it only fits cut short.
  let used = widths[0] + OVERFLOW + widths[last];
  let tailStart = last;
  while (tailStart > 1 && used + widths[tailStart - 1] <= available) {
    tailStart -= 1;
    used += widths[tailStart];
  }
  if (tailStart <= 1) return all;

  return {
    head: [crumbs[0]],
    hidden: crumbs.slice(1, tailStart),
    tail: crumbs.slice(tailStart),
  };
}
