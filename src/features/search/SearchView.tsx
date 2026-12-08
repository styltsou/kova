import { useEffect, useMemo, useRef, type FocusEvent, type KeyboardEvent } from "react";
import * as m from "motion/react-m";
import { AnimatePresence } from "motion/react";
import { FolderPlus, Loader2, RefreshCw, Search, SearchX, X } from "lucide-react";
import { Tip } from "@/components/ui/tooltip";
import { GalleryView } from "@/features/grid/GalleryView";
import type { GalleryItem } from "@/features/grid/items";
import { GRID_PADDING } from "@/features/grid/layout";
import type { MetadataMap } from "@/hooks/use-metadata";
import { resultsShown, useSearchStore } from "@/features/search/search-store";
import { refreshSearchStatus, useSearchStatus } from "@/features/search/use-search-status";
import { useToastStore } from "@/features/trash/toast-store";
import { errorMessage, searchAddFolder } from "@/lib/bindings";
import { basename, formatCount, isPathInside, parentPath, toastName } from "@/lib/format";
import { EASE_OUT } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { useUIStore } from "@/stores/ui-store";
import { isVideoKind } from "@/types/gallery";
import {
  SEARCH_MAX_QUERY_CHARS,
  SEARCH_MAX_RESULTS,
  type Coverage,
  type SearchHit,
} from "@/types/search";

/** Search results as grid items, in rank order, captioned with their folder's name. */
export function searchItems(hits: readonly SearchHit[], showVideos: boolean): GalleryItem[] {
  return hits
    .filter((hit) => showVideos || !isVideoKind(hit.kind))
    .map((hit): GalleryItem => ({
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

/** The field opening, and closing (quicker: the system answering, not the user deciding). */
const ENTER_S = 0.15;
const EXIT_S = 0.1;

/** The end slot swapping between the spinner and Clear: a short fade with a hint of scale. */
const SLOT_MOTION = {
  initial: { opacity: 0, scale: 0.8 },
  animate: { opacity: 1, scale: 1, transition: { duration: 0.14, ease: EASE_OUT } },
  exit: { opacity: 0, scale: 0.8, transition: { duration: 0.1, ease: EASE_OUT } },
} as const;

/**
 * The search field over the grid: a line of text at its top left rather than a boxed input, with
 * what the search found beside it. The grid below is the folder's until results arrive.
 */
export function SearchBar({ firstPath }: { firstPath: string | null }) {
  const draft = useSearchStore((state) => state.draft);
  const setDraft = useSearchStore((state) => state.setDraft);
  const submit = useSearchStore((state) => state.submit);
  const leave = useSearchStore((state) => state.leave);
  const folder = useSearchStore((state) => state.folder);
  const phase = useSearchStore((state) => state.phase);
  const results = useSearchStore((state) => state.results);
  const error = useSearchStore((state) => state.error);
  const outdated = useSearchStore((state) => state.outdated);
  const request = useSearchStore((state) => state.request);
  const focusField = useSearchStore((state) => state.focusField);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const status = useSearchStatus().data;
  const listed = useMemo(() => status?.folders.map((entry) => entry.path) ?? [], [status]);
  const notSearchable =
    (status !== undefined &&
      folder !== null &&
      !listed.some((root) => isPathInside(folder, root) || isPathInside(root, folder))) ||
    results?.coverage.kind === "none";
  const shown = resultsShown({ results });

  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, [focusField]);

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      submit();
      return;
    }
    if (event.key === "Escape") {
      // Text (and its results) first, then the field itself.
      event.preventDefault();
      event.stopPropagation();
      if (draft !== "") setDraft("");
      else leave();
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
    if (!document.hasFocus()) return;
    if (event.currentTarget.value.trim() !== "") return;
    const state = useSearchStore.getState();
    if (state.results !== null || state.phase === "searching") return;
    leave();
  };

  const summary =
    shown && results
      ? results.hits.length >= SEARCH_MAX_RESULTS
        ? `Top ${SEARCH_MAX_RESULTS} matches`
        : formatCount(results.hits.length, "match", "matches")
      : null;
  const notes = shown && results ? coverageNotes(results.coverage) : [];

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
        aria-label="Photo search"
        aria-busy={phase === "searching"}
        initial={{ opacity: 0, y: -6, filter: "blur(3px)" }}
        animate={{
          opacity: 1,
          y: 0,
          filter: "blur(0px)",
          transition: {
            y: { duration: ENTER_S, ease: EASE_OUT },
            filter: { duration: ENTER_S, ease: EASE_OUT },
            opacity: { duration: ENTER_S - 0.03, delay: 0.03, ease: EASE_OUT },
          },
        }}
        exit={{
          opacity: 0,
          y: -6,
          filter: "blur(3px)",
          transition: {
            y: { duration: EXIT_S, ease: EASE_OUT },
            filter: { duration: EXIT_S, ease: EASE_OUT },
            opacity: { duration: EXIT_S - 0.04, ease: EASE_OUT },
          },
        }}
        className="flex h-[52px] items-center gap-3 pt-3.5 pb-1.5"
        style={{ paddingInline: GRID_PADDING + 2 }}
      >
        {/* The icon takes the text's colour: the placeholder's while empty, the text's once typed.
            It sits 1.5px low: the lens centres above the lowercase letters otherwise (measured
            with Geist at 17px in a 36px row). */}
        <Search
          className={cn(
            "size-5 shrink-0 translate-y-[1.5px] transition-colors duration-150",
            draft === "" ? "text-muted-foreground/80" : "text-foreground",
          )}
          aria-hidden="true"
        />
        <input
          ref={inputRef}
          type="search"
          value={draft}
          maxLength={SEARCH_MAX_QUERY_CHARS}
          onChange={(event) => setDraft(event.currentTarget.value)}
          onKeyDown={handleKeyDown}
          onBlur={handleBlur}
          placeholder={folder ? `Search ${basename(folder)}` : "Search this folder"}
          aria-label="Search photos"
          aria-description="Describe a photo, then press Enter. Searches this folder and its subfolders."
          enterKeyHint="search"
          spellCheck={false}
          className={cn(
            "h-9 min-w-0 flex-1 bg-transparent text-[17px] font-medium tracking-[-0.01em] text-foreground outline-none",
            "placeholder:font-normal placeholder:text-muted-foreground/80",
            "[&::-webkit-search-cancel-button]:hidden",
          )}
        />

        <div className="flex min-w-0 shrink items-center gap-x-3 overflow-hidden text-xs whitespace-nowrap text-muted-foreground">
          {phase === "error" && error ? (
            <span className="flex items-center gap-1.5 text-destructive">
              <SearchX className="size-3.5" aria-hidden="true" />
              Search didn't work: {error.message}
            </span>
          ) : notSearchable ? (
            <NotSearchable folder={folder} />
          ) : null}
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

        {/* The far right: a spinner while searching, else Clear once there is text. */}
        <span className="relative flex size-7 shrink-0 items-center justify-center">
          <AnimatePresence initial={false}>
            {phase === "searching" ? (
              <m.span
                key="spinner"
                {...SLOT_MOTION}
                className="absolute inset-0 flex items-center justify-center"
              >
                <Loader2
                  className="size-[18px] animate-spin text-muted-foreground"
                  aria-label="Searching"
                />
              </m.span>
            ) : draft !== "" ? (
              <m.span key="clear" {...SLOT_MOTION} className="absolute inset-0">
                <Tip label="Clear" shortcut="Esc">
                  <button
                    type="button"
                    aria-label="Clear search"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => {
                      setDraft("");
                      inputRef.current?.focus();
                    }}
                    className="inline-flex size-7 items-center justify-center rounded-full text-muted-foreground transition-[background-color,color,transform] duration-150 ease-out hover:bg-foreground/[0.08] hover:text-foreground active:scale-[0.94] [&_svg]:size-[18px]"
                  >
                    <X />
                  </button>
                </Tip>
              </m.span>
            ) : null}
          </AnimatePresence>
        </span>

        <span className="sr-only" role="status">
          {phase === "done" && shown && results
            ? `${formatCount(results.hits.length, "match", "matches")} for ${results.query}`
            : ""}
        </span>
        {/* Keeps request numbers visible to tests and debugging without showing them. */}
        <span hidden data-search-request={request} />
      </m.div>
    </m.div>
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
        Add this folder to search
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
  const results = useSearchStore((state) => state.results);
  if (!results) return null;

  if (items.length === 0) {
    const waiting = results.coverage.waiting;
    return (
      <div className="flex flex-1 flex-col items-center justify-center px-6 pb-16 text-center">
        <h2 className="text-sm font-medium">No results available</h2>
        <p className="mt-1 max-w-sm text-xs leading-5 text-muted-foreground">
          {waiting > 0
            ? `${formatCount(waiting, "photo")} are still being prepared, so a later search may find more.`
            : "Try describing it differently."}
        </p>
      </div>
    );
  }

  return (
    <GalleryView
      folderPath={String(results.request)}
      items={items}
      metadata={metadata}
      isLoading={false}
      error={null}
      onRetry={() => useSearchStore.getState().refresh()}
      onOpenFolder={onOpenFolder}
      onOpenFolderDialog={onOpenFolderDialog}
      search
      onVisiblePathsChange={onVisiblePathsChange}
    />
  );
}
