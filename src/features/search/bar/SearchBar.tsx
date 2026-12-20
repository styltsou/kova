import { useEffect, useMemo, useRef, type FocusEvent, type KeyboardEvent } from "react";
import * as m from "motion/react-m";
import { Loader2, RefreshCw, Search, SearchX, X } from "lucide-react";
import { Tip } from "@/components/ui/tooltip";
import { GRID_PADDING } from "@/features/grid/layout/layout";
import { ColorPills } from "@/features/search/ColorPills";
import { watchColorWaiting } from "@/features/search/field-search";
import { NotSearchable, NeedsSetup } from "@/features/search/bar/field-notes";
import {
  answerKey,
  colorCoverageNotes,
  coverageNotes,
  searchMatches,
} from "@/features/search/results/matches";
import { resultsShown, useSearchStore } from "@/features/search/search-store";
import { useSearchStatus } from "@/features/search/use-search-status";
import { useColorInput } from "@/features/search/use-color-input";
import { basename, formatCount, isPathInside } from "@/lib/format";
import { EASE_OUT } from "@/lib/motion/motion";
import { cn } from "@/lib/utils";
import { useUIStore } from "@/stores/ui-store";
import { MAX_SEARCH_COLORS, SEARCH_MAX_QUERY_CHARS, SEARCH_MAX_RESULTS } from "@/types/search";

/** Clear's inset from the right edge: the title bar's own (`pr-1`), so it sits under Close. */
const CLEAR_INSET = 4;

/** The field opening, and closing (quicker: the system answering, not the user deciding). */
// Ctrl+F is a keyboard action used often, so both stay short (decided 2026-12-09).
const ENTER_S = 0.1;
const EXIT_S = 0.08;

/**
 * The search field over the grid: a line of text at its top left rather than a boxed input, with
 * what the search found beside it. The grid below is the folder's until results arrive.
 */
export function SearchBar({ firstPath }: { firstPath: string | null }) {
  const draft = useSearchStore((state) => state.draft);
  const colors = useSearchStore((state) => state.colors);
  const edit = useSearchStore((state) => state.edit);
  const submit = useSearchStore((state) => state.submit);
  const leave = useSearchStore((state) => state.leave);
  const folder = useSearchStore((state) => state.folder);
  const searching = useSearchStore((state) => state.searching);
  const answer = useSearchStore((state) => state.answer);
  const outdated = useSearchStore((state) => state.outdated);
  const showVideos = useUIStore((state) => state.showVideos);
  const focusField = useSearchStore((state) => state.focusField);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const colorInput = useColorInput({
    inputRef,
    text: draft,
    colors,
    apply: edit,
  });

  const status = useSearchStatus().data;
  const listed = useMemo(() => status?.folders.map((entry) => entry.path) ?? [], [status]);
  const modelInstalled = status?.model.state === "installed";
  const hasWords = draft.trim() !== "";
  // Words need AI Search; colors do not (decided 2026-12-12).
  const needsSetup = status !== undefined && !modelInstalled && hasWords;
  const notSearchable =
    (modelInstalled &&
      folder !== null &&
      (colors.length === 0 || hasWords) &&
      !listed.some((root) => isPathInside(folder, root) || isPathInside(root, folder))) ||
    (answer?.colors.length === 0 && answer.photos?.coverage.kind === "none");
  const shown = resultsShown({ answer });
  const error = answer?.error ?? null;
  const empty = draft === "" && colors.length === 0;

  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    if (useSearchStore.getState().fieldCursor === "end") {
      input.setSelectionRange(input.value.length, input.value.length);
    } else input.select();
  }, [focusField]);

  /**
   * Keyboard focus to the grid below (the results, or the folder's grid before a search): onto
   * the first tile, or with `kept` onto the tile focused there before. False when there is none.
   */
  const toGrid = (kept: boolean): boolean => {
    const grid = document.querySelector<HTMLElement>(
      '[role="region"][aria-labelledby="gallery-heading"]',
    );
    const ui = useUIStore.getState();
    const target = kept && ui.focusedPath ? ui.focusedPath : firstPath;
    if (!grid || !target) return false;
    // A code half typed becomes a pill first, as on leaving the field.
    const input = inputRef.current;
    if (input) colorInput.finish(input);
    ui.setFocusedPath(target);
    // The focused tile is the grid's tab stop; when focus did not change, it is already drawn.
    const tile =
      target === firstPath
        ? grid.querySelector<HTMLElement>('[data-gallery-index="0"]')
        : grid.querySelector<HTMLElement>('[data-gallery-index][tabindex="0"]');
    (tile ?? grid).focus();
    return true;
  };

  // While palettes are read, offer to refresh once fewer photos wait than these results saw.
  const waiting = answer?.colored?.coverage.waiting ?? 0;
  useEffect(() => {
    if (outdated) return;
    return watchColorWaiting(waiting, () => useSearchStore.getState().markOutdated());
  }, [answer, waiting, outdated]);

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      // A code just finished searches at once; otherwise Enter asks the model without the pause.
      if (!colorInput.finish(event.currentTarget)) submit();
      return;
    }
    if (colorInput.key(event)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      leave();
      return;
    }
    // Down onto the first result; Tab onto the one focused there before (T6b, 2026-12-20).
    const plain = !event.ctrlKey && !event.metaKey && !event.altKey;
    if (event.key === "ArrowDown" && plain && !event.shiftKey) {
      if (toGrid(false)) event.preventDefault();
    } else if (event.key === "Tab" && plain && !event.shiftKey) {
      if (toGrid(true)) event.preventDefault();
    }
  };

  // An empty field closes when focus moves elsewhere in the window: nothing was searched, so
  // nothing is lost. Switching to another window keeps it.
  const handleBlur = (event: FocusEvent<HTMLInputElement>) => {
    // A code left unfinished becomes a pill, and the field is not empty then.
    if (colorInput.finish(event.currentTarget)) return;
    if (!document.hasFocus()) return;
    if (event.currentTarget.value.trim() !== "" || colors.length > 0) return;
    const state = useSearchStore.getState();
    if (state.answer !== null || state.searching) return;
    leave();
  };

  const count = useMemo(() => searchMatches(answer, showVideos).length, [answer, showVideos]);
  // Nothing found has no count: the empty state in the grid's place says so.
  const summary =
    !shown || count === 0
      ? null
      : count >= SEARCH_MAX_RESULTS
        ? `Top ${SEARCH_MAX_RESULTS} matches`
        : formatCount(count, "match", "matches");
  const notes = shown
    ? [
        ...(answer?.photos ? coverageNotes(answer.photos.coverage) : []),
        ...(answer?.colored ? colorCoverageNotes(answer.colored.coverage) : []),
      ]
    : [];

  return (
    // The row opens downwards and eases the grid down with it; its content slides and fades in on
    // the same curve and lands on the same frame, sharpening from a slight blur. Closing is
    // quicker still: the content fades first, then the space folds away.
    <m.div
      initial={{ height: 0 }}
      animate={{ height: "auto", transition: { duration: ENTER_S, ease: EASE_OUT } }}
      exit={{ height: 0, transition: { duration: EXIT_S, ease: EASE_OUT } }}
      className="shrink-0 overflow-hidden"
    >
      <m.div
        role="search"
        aria-label="AI Search"
        aria-busy={searching}
        initial={{ opacity: 0, y: -6, filter: "blur(3px)" }}
        animate={{
          opacity: 1,
          y: 0,
          filter: "blur(0px)",
          transition: {
            y: { duration: ENTER_S, ease: EASE_OUT },
            filter: { duration: ENTER_S, ease: EASE_OUT },
            opacity: { duration: ENTER_S - 0.02, delay: 0.02, ease: EASE_OUT },
          },
        }}
        exit={{
          opacity: 0,
          y: -6,
          filter: "blur(3px)",
          transition: {
            y: { duration: EXIT_S, ease: EASE_OUT },
            filter: { duration: EXIT_S, ease: EASE_OUT },
            opacity: { duration: EXIT_S - 0.03, ease: EASE_OUT },
          },
        }}
        className="flex h-[42px] items-center gap-3 pt-2.5"
        // Each end lines up with the title bar above it: the lens centres under the main menu
        // button, and Clear (a 32px slot, 4px in) centres under the window's Close button.
        // The text sits 20px under the title bar's rule and 20px above the first tiles (the
        // grid's own 10px padding below the row), so it reads with its results. The input is
        // exactly the 32px left under the padding: taller, it would overhang the clipped row and
        // focusing it would scroll the row up.
        style={{ paddingLeft: GRID_PADDING + 2, paddingRight: CLEAR_INSET }}
      >
        {/* The icon takes the text's colour: the placeholder's while empty, the text's once typed.
            It sits 1.5px low: the lens centres above the lowercase letters otherwise (measured
            with Geist at 17px in a 36px row). */}
        {searching ? (
          <Loader2
            className="size-5 shrink-0 translate-y-[1.5px] animate-spin text-muted-foreground"
            aria-label="Searching"
          />
        ) : (
          <Search
            className={cn(
              "size-5 shrink-0 translate-y-[1.5px] transition-colors duration-150",
              empty ? "text-muted-foreground/80" : "text-foreground",
            )}
            aria-hidden="true"
          />
        )}
        <ColorPills
          ref={colorInput.pillsRef}
          colors={colors}
          onRemove={colorInput.remove}
          onLeave={colorInput.leavePills}
          onEscape={() => leave()}
          onDown={() => toGrid(false)}
          onTab={() => toGrid(true)}
        />
        <input
          ref={inputRef}
          type="search"
          value={draft}
          maxLength={SEARCH_MAX_QUERY_CHARS}
          onChange={(event) => colorInput.change(event.currentTarget)}
          onPaste={colorInput.paste}
          onKeyDown={handleKeyDown}
          onBlur={handleBlur}
          placeholder={
            colors.length > 0 ? "" : folder ? `Search ${basename(folder)}` : "Search this folder"
          }
          aria-label="Search photos"
          aria-description="Type a name, describe a photo, or type a color as a hex code such as #3a74d4. Searches this folder and its subfolders."
          enterKeyHint="search"
          spellCheck={false}
          className={cn(
            "h-8 min-w-0 flex-1 bg-transparent text-[17px] font-medium tracking-[-0.01em] text-foreground outline-none",
            "placeholder:font-normal placeholder:text-muted-foreground/80",
            "[&::-webkit-search-cancel-button]:hidden",
          )}
        />

        <div className="flex min-w-0 shrink items-center gap-x-3 overflow-hidden text-xs whitespace-nowrap text-muted-foreground">
          {error ? (
            <span className="flex items-center gap-1.5 text-destructive">
              <SearchX className="size-3.5" aria-hidden="true" />
              Search didn't work: {error.message}
            </span>
          ) : needsSetup ? (
            <NeedsSetup />
          ) : notSearchable ? (
            <NotSearchable folder={folder} />
          ) : null}
          {colorInput.overflow ? <span>Up to {MAX_SEARCH_COLORS} colors</span> : null}
          {summary ? <span className="text-foreground/80">{summary}</span> : null}
          {notes.length > 0 ? <span>{notes.join(" · ")}</span> : null}
          {outdated && shown ? (
            <button
              type="button"
              onClick={() => useSearchStore.getState().refresh()}
              className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-kova-accent-text transition-colors hover:bg-foreground/[0.07]"
            >
              <RefreshCw className="size-3" aria-hidden="true" />
              Refresh results
            </button>
          ) : null}
        </div>

        {!empty ? (
          <Tip label="Clear search">
            <button
              type="button"
              aria-label="Clear search"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                colorInput.clear();
                inputRef.current?.focus();
              }}
              className="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-[background-color,color,transform] duration-150 ease-out hover:bg-foreground/[0.08] hover:text-foreground active:scale-[0.94] [&_svg]:size-[18px]"
            >
              <X />
            </button>
          </Tip>
        ) : null}

        <span className="sr-only" role="status">
          {!searching && shown && answer
            ? `${summary ?? "No results"} for ${answerKey(answer)}`
            : ""}
        </span>
      </m.div>
    </m.div>
  );
}
