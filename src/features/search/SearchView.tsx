import { useEffect, useMemo, useRef, type KeyboardEvent, type ReactNode } from "react";
import { FolderPlus, Loader2, RefreshCw, Search, SearchX, X } from "lucide-react";
import { SegmentedControl, type SegmentedOption } from "@/components/shared/segmented-control";
import { Tip } from "@/components/ui/tooltip";
import { GalleryView } from "@/features/grid/GalleryView";
import type { GalleryItem } from "@/features/grid/items";
import type { MetadataMap } from "@/hooks/use-metadata";
import { useSearchStore, type SearchScope } from "@/features/search/search-store";
import { refreshSearchStatus, useSearchStatus } from "@/features/search/use-search-status";
import { useToastStore } from "@/features/trash/toast-store";
import { errorMessage, searchAddFolder } from "@/lib/bindings";
import { basename, formatCount, isPathInside, parentPath } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useUIStore } from "@/stores/ui-store";
import { isVideoKind } from "@/types/gallery";
import {
  SEARCH_MAX_QUERY_CHARS,
  SEARCH_MAX_RESULTS,
  type Coverage,
  type SearchHit,
} from "@/types/search";

const SCOPE_OPTIONS: readonly SegmentedOption<SearchScope>[] = [
  { value: "folder", label: "This folder and subfolders" },
  { value: "all", label: "All searchable folders" },
];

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

interface SearchViewProps {
  items: GalleryItem[];
  metadata: MetadataMap | undefined;
  onOpenFolder: (path: string) => void;
  onOpenFolderDialog: () => void;
  onVisiblePathsChange: (paths: string[]) => void;
}

/** The search surface: a compact heading above the results, in place of the folder's grid. */
export function SearchView({
  items,
  metadata,
  onOpenFolder,
  onOpenFolderDialog,
  onVisiblePathsChange,
}: SearchViewProps) {
  const phase = useSearchStore((state) => state.phase);
  const results = useSearchStore((state) => state.results);
  const error = useSearchStore((state) => state.error);
  const request = useSearchStore((state) => state.request);
  const folder = useSearchStore((state) => state.folder);
  const scope = useSearchStore((state) => state.scope);
  const status = useSearchStatus().data;
  const listed = useMemo(() => status?.folders.map((entry) => entry.path) ?? [], [status]);
  const folderSearchable =
    folder !== null &&
    listed.some((root) => isPathInside(folder, root) || isPathInside(root, folder));

  let body;
  if (phase === "error" && error) {
    body = (
      <Message icon={<SearchX />} title="Search didn't work" tone="error">
        {error.message}
      </Message>
    );
  } else if (phase === "searching" && !results) {
    body = (
      <Message icon={<Loader2 className="animate-spin" />} title="Searching…">
        The first search after a while loads the search model, which takes a few seconds.
      </Message>
    );
  } else if (!results) {
    body =
      scope === "folder" && !folderSearchable && status ? (
        <NotSearchable folder={folder} />
      ) : (
        <Message icon={<Search />} title="Describe what you're looking for">
          For example “a dog on a beach” or “receipt from a restaurant”. Press Enter to search.
        </Message>
      );
  } else if (results.coverage.kind === "none" && scope === "folder") {
    body = <NotSearchable folder={folder} />;
  } else if (results.hits.length === 0 && items.length === 0) {
    const waiting = results.coverage.waiting;
    body = (
      <Message icon={<SearchX />} title="No results available">
        {waiting > 0
          ? `${formatCount(waiting, "photo")} are still being prepared, so a later search may find more.`
          : "Try describing it differently, or search all searchable folders."}
      </Message>
    );
  } else {
    body = (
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

  return (
    <section className="flex min-h-0 flex-1 flex-col" aria-label="Photo search">
      <SearchHeading key={folder ?? ""} />
      <div className="flex min-h-0 flex-1 flex-col" aria-busy={phase === "searching"}>
        {body}
      </div>
      <span className="sr-only" role="status">
        {phase === "done" && results
          ? `${formatCount(results.hits.length, "match", "matches")} for ${results.query}`
          : ""}
      </span>
      {/* Keeps request numbers visible to tests and debugging without showing them. */}
      <span hidden data-search-request={request} />
    </section>
  );
}

function SearchHeading() {
  const draft = useSearchStore((state) => state.draft);
  const setDraft = useSearchStore((state) => state.setDraft);
  const submit = useSearchStore((state) => state.submit);
  const leave = useSearchStore((state) => state.leave);
  const scope = useSearchStore((state) => state.scope);
  const setScope = useSearchStore((state) => state.setScope);
  const folder = useSearchStore((state) => state.folder);
  const phase = useSearchStore((state) => state.phase);
  const results = useSearchStore((state) => state.results);
  const outdated = useSearchStore((state) => state.outdated);
  const focusField = useSearchStore((state) => state.focusField);
  const inputRef = useRef<HTMLInputElement | null>(null);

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
      // Text first, then the search itself (approved 2026-12-07).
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
      const first = useSearchStore.getState().results?.hits[0]?.path;
      if (!grid || !first) return;
      event.preventDefault();
      useUIStore.getState().setFocusedPath(first);
      grid.focus();
    }
  };

  const summary = results
    ? results.hits.length >= SEARCH_MAX_RESULTS
      ? `Top ${SEARCH_MAX_RESULTS} matches`
      : formatCount(results.hits.length, "match", "matches")
    : null;
  const notes = results ? coverageNotes(results.coverage) : [];

  return (
    <div className="flex flex-col gap-2 border-b border-border/60 px-2.5 pt-2.5 pb-2">
      <div className="flex items-center gap-1.5">
        <label className="relative flex min-w-0 flex-1 items-center">
          <Search
            className="pointer-events-none absolute left-2.5 size-4 text-muted-foreground"
            aria-hidden="true"
          />
          <input
            ref={inputRef}
            type="search"
            value={draft}
            maxLength={SEARCH_MAX_QUERY_CHARS}
            onChange={(event) => setDraft(event.currentTarget.value)}
            onKeyDown={handleKeyDown}
            placeholder="Describe a photo, then press Enter"
            aria-label="Search photos"
            enterKeyHint="search"
            spellCheck={false}
            className={cn(
              "h-8 w-full min-w-0 rounded-lg border border-input bg-transparent pr-8 pl-8 text-[13px] outline-none transition-colors",
              "placeholder:text-muted-foreground focus-visible:border-kova-accent/70 focus-visible:ring-2 focus-visible:ring-kova-accent/25",
              "[&::-webkit-search-cancel-button]:hidden",
            )}
          />
          {phase === "searching" ? (
            <Loader2
              className="absolute right-2.5 size-3.5 animate-spin text-muted-foreground"
              aria-label="Searching"
            />
          ) : draft !== "" ? (
            <Tip label="Clear">
              <button
                type="button"
                aria-label="Clear search text"
                onClick={() => {
                  setDraft("");
                  inputRef.current?.focus();
                }}
                className="absolute right-1.5 inline-flex size-5 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/[0.08] hover:text-foreground [&_svg]:size-3.5"
              >
                <X />
              </button>
            </Tip>
          ) : null}
        </label>
        <Tip label="Close search" shortcut="Esc">
          <button
            type="button"
            aria-label="Close search"
            onClick={() => leave()}
            className="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/[0.07] hover:text-foreground [&_svg]:size-4"
          >
            <X />
          </button>
        </Tip>
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted-foreground">
        <SegmentedControl
          ariaLabel="Search in"
          value={scope}
          options={SCOPE_OPTIONS}
          onValueChange={setScope}
          variant="label"
        />
        {scope === "folder" && folder ? (
          <span className="min-w-0 truncate" title={folder}>
            in {basename(folder)}
          </span>
        ) : null}
        {summary ? <span className="text-foreground/80">{summary}</span> : null}
        {notes.length > 0 ? <span>{notes.join(" · ")}</span> : null}
        {outdated && results ? (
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
    </div>
  );
}

function NotSearchable({ folder }: { folder: string | null }) {
  const add = async () => {
    if (!folder) return;
    try {
      await searchAddFolder(folder);
      refreshSearchStatus();
      useToastStore.getState().show({
        kind: "info",
        message: `Preparing ${basename(folder)} for search. Results appear as photos are ready.`,
      });
      useSearchStore.getState().refresh();
    } catch (error) {
      useToastStore.getState().show({ kind: "error", message: errorMessage(error) });
    }
  };
  return (
    <Message icon={<FolderPlus />} title="This folder isn't searchable yet">
      <span className="block">
        Kova only searches the folders you choose. {folder ? basename(folder) : "This folder"} is
        not one of them.
      </span>
      <span className="mt-3 flex justify-center gap-2">
        <button
          type="button"
          onClick={() => void add()}
          className="inline-flex h-7 items-center gap-1.5 rounded-md bg-primary px-2.5 text-xs font-medium text-primary-foreground hover:bg-primary/85"
        >
          <FolderPlus className="size-3.5" aria-hidden="true" />
          Add this folder to search
        </button>
        <button
          type="button"
          onClick={() => useSearchStore.getState().setScope("all")}
          className="inline-flex h-7 items-center rounded-md border border-border px-2.5 text-xs font-medium hover:bg-muted"
        >
          Search all searchable folders
        </button>
      </span>
    </Message>
  );
}

function Message({
  icon,
  title,
  tone = "neutral",
  children,
}: {
  icon: ReactNode;
  title: string;
  tone?: "neutral" | "error";
  children: ReactNode;
}) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center px-6 pb-16 text-center">
      <span
        className={cn(
          "mb-4 flex size-11 items-center justify-center rounded-full [&_svg]:size-5",
          tone === "error"
            ? "bg-destructive/10 text-destructive"
            : "bg-muted text-muted-foreground",
        )}
        aria-hidden="true"
      >
        {icon}
      </span>
      <h2 className="text-sm font-medium">{title}</h2>
      <div className="mt-1 max-w-sm text-xs leading-5 text-muted-foreground">{children}</div>
    </div>
  );
}
