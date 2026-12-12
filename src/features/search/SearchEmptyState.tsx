import type { ReactNode } from "react";
import { Search } from "lucide-react";
import { noResultsNote } from "@/features/search/scoped-search";
import { cn } from "@/lib/utils";

/**
 * What a search shows when nothing turned up (decided 2026-12-10), in the folder search's grid area
 * and in the command palette alike: "No results available" and one line, then a still of the two
 * ways search finds a photo, by its file name and by what is in it. The still is gray art, not
 * gallery data: the two queries and the one file name are its only words, and nothing in it is
 * read from the filesystem. The caller places it (`className`); the palette's list is a listbox,
 * so there the title is a paragraph rather than a heading.
 */
export function SearchEmptyState({
  waiting,
  note,
  titleAs: Title = "h2",
  className,
}: {
  waiting: number;
  /** The line under the title, in place of the words' one (color search). */
  note?: string;
  titleAs?: "h2" | "p";
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col items-center text-center", className)}>
      <Title className="text-base font-medium text-foreground">No results available</Title>
      <p className="mt-1.5 max-w-md text-sm leading-6 text-muted-foreground">
        {note ?? noResultsNote(waiting)}
      </p>
      <div className="mt-7">
        <SearchWays />
      </div>
    </div>
  );
}

/**
 * The art's tones, opaque, between the card and the text colour. Both themes keep a photo's light:
 * the sky mid, the sun brightest, water and land darker. Mixing in the text colour lightens in dark
 * and darkens in light, so each theme sets its own amounts.
 */
// Written out in full: Tailwind only generates classes it finds whole in the source.
const ART_TONES = [
  "[--art-sky:color-mix(in_oklab,var(--foreground)_13%,var(--card))] dark:[--art-sky:color-mix(in_oklab,var(--foreground)_18%,var(--card))]",
  "[--art-sun:var(--card)] dark:[--art-sun:color-mix(in_oklab,var(--foreground)_40%,var(--card))]",
  "[--art-sea:color-mix(in_oklab,var(--foreground)_26%,var(--card))] dark:[--art-sea:color-mix(in_oklab,var(--foreground)_10%,var(--card))]",
  "[--art-far:color-mix(in_oklab,var(--foreground)_22%,var(--card))] dark:[--art-far:color-mix(in_oklab,var(--foreground)_13%,var(--card))]",
  "[--art-near:color-mix(in_oklab,var(--foreground)_30%,var(--card))] dark:[--art-near:color-mix(in_oklab,var(--foreground)_9%,var(--card))]",
].join(" ");

/**
 * Two small search cards side by side, at one height, their tile rows on one line: a file name
 * finding its file, and a description finding photos of it. Decorative: the line under the heading
 * says the same in words.
 */
function SearchWays() {
  return (
    <div
      aria-hidden="true"
      className={cn("flex max-w-full flex-wrap justify-center gap-3 select-none", ART_TONES)}
    >
      <SearchCard query="IMG_2034">
        <div className="flex items-center gap-2.5">
          <Mountains />
          <span className="truncate text-xs">
            <span className="font-medium text-foreground">IMG_2034</span>
            <span className="text-muted-foreground">.jpg</span>
          </span>
        </div>
      </SearchCard>
      <SearchCard query="sunset over the sea">
        <div className="flex gap-1.5">
          <Sunset horizon={30} sun={22} />
          <Sunset horizon={26} sun={30} />
          <Sunset horizon={33} sun={14} />
        </div>
      </SearchCard>
    </div>
  );
}

function SearchCard({ query, children }: { query: string; children: ReactNode }) {
  return (
    <div className="flex w-[180px] flex-col gap-3 rounded-xl border border-border bg-card p-3 text-left">
      <div className="flex h-[18px] items-center gap-2">
        <Search className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={2.25} />
        <span className="truncate text-[13px] font-medium text-foreground">{query}</span>
      </div>
      {children}
    </div>
  );
}

/** One thumbnail of the art: 48px, the tile radius of a small grid. */
function Tile({ children }: { children: ReactNode }) {
  return (
    <svg viewBox="0 0 48 48" className="size-12 shrink-0 overflow-hidden rounded-md">
      <rect width="48" height="48" fill="var(--art-sky)" />
      {children}
    </svg>
  );
}

/**
 * A bright sky, the sun half set, and darker water in front of it; the horizon and the sun vary
 * per tile so they read as three photos.
 */
function Sunset({ horizon, sun }: { horizon: number; sun: number }) {
  return (
    <Tile>
      <circle cx={sun} cy={horizon} r="8" fill="var(--art-sun)" />
      <rect y={horizon} width="48" height={48 - horizon} fill="var(--art-sea)" />
    </Tile>
  );
}

/** A different photo for the file name: a sun over two ridges. */
function Mountains() {
  return (
    <Tile>
      <circle cx="34" cy="14" r="5" fill="var(--art-sun)" />
      <path d="M-2 40 L16 20 L30 36 L-2 48 Z" fill="var(--art-far)" />
      <path d="M8 48 L30 26 L50 44 L50 48 Z" fill="var(--art-near)" />
    </Tile>
  );
}
