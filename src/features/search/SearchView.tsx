import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
} from "react";
import * as m from "motion/react-m";
import { FolderPlus, Loader2, RefreshCw, Search, SearchX, Sparkles, X } from "lucide-react";
import { Tip } from "@/components/ui/tooltip";
import { GalleryView } from "@/features/grid/GalleryView";
import type { GalleryItem } from "@/features/grid/items";
import { GRID_PADDING } from "@/features/grid/layout/layout";
import type { MetadataMap } from "@/hooks/use-metadata";
import { ColorPills, type ColorPillsHandle } from "@/features/search/ColorPills";
import { takeColors } from "@/features/search/color-query";
import { FIELD_LIMITS, watchColorWaiting, type FieldAnswer } from "@/features/search/field-search";
import { rankAnswer } from "@/features/search/scoped-search";
import { SearchEmptyState } from "@/features/search/SearchEmptyState";
import { resultsShown, useSearchStore } from "@/features/search/search-store";
import { refreshSearchStatus, useSearchStatus } from "@/features/search/use-search-status";
import { useToastStore } from "@/features/trash/toast-store";
import { errorMessage, searchAddFolder } from "@/lib/bindings";
import { basename, formatCount, isPathInside, parentPath, toastName } from "@/lib/format";
import { EASE_OUT } from "@/lib/motion/motion";
import { cn } from "@/lib/utils";
import { useUIStore } from "@/stores/ui-store";
import { isVideoKind } from "@/types/gallery";
import {
  COLOR_SEARCH_MAX_PHOTOS,
  MAX_SEARCH_COLORS,
  SEARCH_MAX_QUERY_CHARS,
  SEARCH_MAX_RESULTS,
  type ColorCoverage,
  type Coverage,
} from "@/types/search";

/**
 * The field's results as grid items. Words alone: the command palette's ranking, matching folders
 * first, then photos in rank order. With colors: the photos that have them, best first (folders
 * have no colors). Photos are captioned with their folder's name.
 */
export function searchMatches(answer: FieldAnswer | null, showVideos: boolean): GalleryItem[] {
  if (!answer) return [];
  if (answer.colors.length > 0) {
    return (answer.colored?.hits ?? [])
      .filter((hit) => showVideos || !isVideoKind(hit.kind))
      .slice(0, SEARCH_MAX_RESULTS)
      .map((hit) => ({
        kind: "image",
        entry: {
          path: hit.path,
          name: hit.name,
          size: hit.size,
          modifiedAtMs: hit.modifiedAtMs,
          kind: hit.kind,
        },
        folder: basename(parentPath(hit.path) ?? hit.path),
      }));
  }
  const ranked = rankAnswer(answer, FIELD_LIMITS, (file) => showVideos || !isVideoKind(file.kind));
  const folders = ranked.folders.map((hit): GalleryItem => ({
    kind: "folder",
    entry: { path: hit.path, name: hit.name, imageCount: null },
  }));
  const photos = ranked.photos.map((file): GalleryItem => ({
    kind: "image",
    entry: {
      path: file.path,
      name: file.name,
      size: file.size,
      modifiedAtMs: file.modifiedAtMs,
      kind: file.kind,
    },
    folder: basename(parentPath(file.path) ?? file.path),
  }));
  return [...folders, ...photos].slice(0, SEARCH_MAX_RESULTS);
}

/** What the results cover, in one short line. Never implies more was searched than was. */
export function coverageNotes(coverage: Coverage): string[] {
  const notes: string[] = [];
  if (coverage.kind === "partial") notes.push("Only part of this folder is searchable");
  if (coverage.waiting > 0) {
    notes.push(`${formatCount(coverage.waiting, "photo")} still being prepared`);
  }
  const unavailable = coverage.folders.filter((folder) => folder.state === "unavailable");
  if (unavailable.length > 0) {
    notes.push(
      unavailable.length === 1
        ? `${basename(unavailable[0]?.path ?? "")} is unavailable`
        : `${unavailable.length} folders are unavailable`,
    );
  }
  if (coverage.unusable > 0) {
    notes.push(`${formatCount(coverage.unusable, "photo")} couldn't be prepared`);
  }
  return notes;
}

/** What color results cover, in short notes beside the field. */
export function colorCoverageNotes(coverage: ColorCoverage): string[] {
  const notes: string[] = [];
  if (coverage.waiting > 0) {
    notes.push(`Reading colors of ${formatCount(coverage.waiting, "photo")}`);
  }
  if (coverage.truncated) {
    notes.push(
      `Only the first ${COLOR_SEARCH_MAX_PHOTOS.toLocaleString("en-US")} photos were searched`,
    );
  }
  return notes;
}

/** The results' own key: each search starts at the top. */
export function answerKey(answer: FieldAnswer): string {
  return [...answer.colors, answer.query].join(" ");
}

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
  const pillsRef = useRef<ColorPillsHandle | null>(null);
  /** Where the cursor goes once the field shows the words just set. */
  const cursorRef = useRef<number | null>(null);
  /** The next change comes from a paste: every code in it is finished. */
  const pastedRef = useRef(false);
  /** A sixth color was typed and stayed text. */
  const [overflow, setOverflow] = useState(false);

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
    input.select();
  }, [focusField]);

  useLayoutEffect(() => {
    const cursor = cursorRef.current;
    if (cursor === null) return;
    cursorRef.current = null;
    inputRef.current?.setSelectionRange(cursor, cursor);
  }, [draft, colors]);

  // While palettes are read, offer to refresh once fewer photos wait than these results saw.
  const waiting = answer?.colored?.coverage.waiting ?? 0;
  useEffect(() => {
    if (outdated) return;
    return watchColorWaiting(waiting, () => useSearchStore.getState().markOutdated());
  }, [answer, waiting, outdated]);

  /** Set the words and colors, putting the cursor at `cursor` in the words. */
  const change = (text: string, nextColors: string[], cursor: number | null) => {
    cursorRef.current = cursor;
    if (nextColors.length < MAX_SEARCH_COLORS) setOverflow(false);
    edit(text, nextColors);
  };

  /** Finish every code in the field (Enter, leaving it): finished codes become pills. */
  const finishCodes = (input: HTMLInputElement) => {
    const taken = takeColors(input.value, input.selectionStart ?? input.value.length, colors, true);
    setOverflow(taken.overflow);
    if (taken.text !== input.value) {
      cursorRef.current = taken.cursor;
      useSearchStore.setState({ draft: taken.text, colors: taken.colors });
    }
    return taken;
  };

  const handleChange = (input: HTMLInputElement) => {
    const finishAll = pastedRef.current;
    pastedRef.current = false;
    const taken = takeColors(
      input.value,
      input.selectionStart ?? input.value.length,
      colors,
      finishAll,
    );
    setOverflow(taken.overflow);
    change(taken.text, taken.colors, taken.text !== input.value ? taken.cursor : null);
  };

  /** Back from the pills to the start of the words, with a character typed there. */
  const leavePills = (typed?: string) => {
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    if (typed) change(typed + draft, colors, typed.length);
    else input.setSelectionRange(0, 0);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const atStart = input.selectionStart === 0 && input.selectionEnd === 0;
    if (event.key === "Enter") {
      event.preventDefault();
      finishCodes(input);
      submit();
      return;
    }
    if (atStart && colors.length > 0 && event.key === "Backspace") {
      // The last pill becomes text again, the cursor after it.
      event.preventDefault();
      const last = colors[colors.length - 1] ?? "";
      change(draft === "" ? last : `${last} ${draft}`, colors.slice(0, -1), last.length);
      return;
    }
    if (atStart && colors.length > 0 && event.key === "ArrowLeft") {
      event.preventDefault();
      pillsRef.current?.focusLast();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      leave();
      return;
    }
    if (event.key === "ArrowDown") {
      const grid = document.querySelector<HTMLElement>(
        '[role="region"][aria-labelledby="gallery-heading"]',
      );
      if (!grid || !firstPath) return;
      event.preventDefault();
      useUIStore.getState().setFocusedPath(firstPath);
      grid.focus();
    }
  };

  // An empty field closes when focus moves elsewhere in the window: nothing was searched, so
  // nothing is lost. Switching to another window keeps it.
  const handleBlur = (event: FocusEvent<HTMLInputElement>) => {
    const taken = finishCodes(event.currentTarget);
    if (taken.text !== event.currentTarget.value) useSearchStore.getState().submit();
    if (!document.hasFocus()) return;
    if (taken.text.trim() !== "" || taken.colors.length > 0) return;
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
          ref={pillsRef}
          colors={colors}
          onRemove={(index) =>
            change(
              draft,
              colors.filter((_, at) => at !== index),
              null,
            )
          }
          onLeave={leavePills}
          onEscape={() => leave()}
        />
        <input
          ref={inputRef}
          type="search"
          value={draft}
          maxLength={SEARCH_MAX_QUERY_CHARS}
          onChange={(event) => handleChange(event.currentTarget)}
          onPaste={() => {
            pastedRef.current = true;
          }}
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
          {overflow ? <span>Up to {MAX_SEARCH_COLORS} colors</span> : null}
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
                setOverflow(false);
                edit("", []);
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

/** Words typed without AI Search: said beside the field, with a way to set it up. Colors in the
 * field still search. */
function NeedsSetup() {
  return (
    <span className="flex items-center gap-1.5">
      Set up AI Search to search by words
      <button
        type="button"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => useSearchStore.getState().setSetupOpen(true)}
        className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-kova-accent-text transition-colors hover:bg-foreground/[0.07]"
      >
        <Sparkles className="size-3" aria-hidden="true" />
        Set up AI Search
      </button>
    </span>
  );
}

/** A folder no searchable folder covers: said beside the field, with a way to add it. */
function NotSearchable({ folder }: { folder: string | null }) {
  const add = async () => {
    if (!folder) return;
    try {
      await searchAddFolder(folder);
      refreshSearchStatus();
      useToastStore.getState().show({
        kind: "info",
        message: `Preparing ${toastName(basename(folder))} for search. Results appear as photos are ready.`,
      });
      useSearchStore.getState().refresh();
    } catch (error) {
      useToastStore.getState().show({ kind: "error", message: errorMessage(error) });
    }
  };
  return (
    <span className="flex items-center gap-1.5">
      This folder isn't searchable yet
      <button
        type="button"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => void add()}
        className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-kova-accent-text transition-colors hover:bg-foreground/[0.07]"
      >
        <FolderPlus className="size-3" aria-hidden="true" />
        Add this folder to AI Search
      </button>
    </span>
  );
}

interface SearchResultsProps {
  items: GalleryItem[];
  metadata: MetadataMap | undefined;
  onOpenFolder: (path: string) => void;
  onOpenFolderDialog: () => void;
  onVisiblePathsChange: (paths: string[]) => void;
}

/** The results, in the grid's place: the same tiles, in rank order. */
export function SearchResultsView({
  items,
  metadata,
  onOpenFolder,
  onOpenFolderDialog,
  onVisiblePathsChange,
}: SearchResultsProps) {
  const answer = useSearchStore((state) => state.answer);
  if (!answer) return null;

  if (items.length === 0) {
    return (
      <SearchEmptyState
        waiting={answer.photos?.coverage.waiting ?? 0}
        note={answer.colors.length > 0 ? noColorsNote(answer) : undefined}
        className="flex-1 justify-center px-6 pb-16"
      />
    );
  }

  return (
    <GalleryView
      folderPath={answerKey(answer)}
      items={items}
      metadata={metadata}
      isLoading={false}
      error={null}
      onRetry={() => useSearchStore.getState().refresh()}
      onOpenFolder={onOpenFolder}
      onOpenFolderDialog={onOpenFolderDialog}
      search
      fixedTopGutter
      onVisiblePathsChange={onVisiblePathsChange}
    />
  );
}

/** The empty state's line for a search with colors. */
export function noColorsNote(answer: FieldAnswer): string {
  const waiting = answer.colored?.coverage.waiting ?? 0;
  if (waiting > 0) {
    return `Kova is still reading the colors of ${formatCount(waiting, "photo")}. A later search may find more.`;
  }
  return answer.colors.length === 1
    ? "No photo here has this color."
    : "No photo here has these colors.";
}
