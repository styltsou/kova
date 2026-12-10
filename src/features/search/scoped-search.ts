import { useEffect, useRef, useState } from "react";
import { cancelSearch, isApiError, searchNames, searchPhotos } from "@/lib/bindings";
import { formatCount } from "@/lib/format";
import type { ApiError, FileEntry } from "@/types/gallery";
import type { NameFolderHit, NameResults, SearchResults } from "@/types/search";

/**
 * The one photo search, shared by the command palette (every searchable folder) and the field
 * over the grid (one folder and its subfolders): names at once, then photos close in meaning
 * after a pause, ranked together by `rankAnswer` (decided 2026-12-09).
 */

/** Where a search looks: a folder and its subfolders, or (null) every searchable folder. */
export type SearchScope = string | null;

/** Typing pauses this long before the model is asked; names answer at once. */
export const MEANING_DELAY_MS = 300;

/** What a search found so far. */
export interface SearchAnswer {
  /** The text searched, trimmed. */
  query: string;
  names: NameResults | null;
  /** From the model. Until this query's arrive, the previous query's when asked to keep them. */
  photos: SearchResults | null;
  /** The first part that failed, if any; the other part still shows. */
  error: ApiError | null;
  /** Names or the model have not answered yet. */
  searching: boolean;
}

export interface SearchOptions {
  scope: SearchScope;
  nameLimit: number;
  photoLimit: number;
  /** Ask the model too (photo search is set up). */
  meaning: boolean;
  /** The model is asked only from this many characters. */
  minMeaningChars: number;
  /** Ask the model at once rather than after the pause (Enter, Refresh). */
  now?: boolean;
  /** Meaning results to keep showing until this query's arrive. */
  keep?: SearchResults | null;
}

const NO_NAMES: NameResults = { folders: [], files: [] };

/** Request numbers are shared by every search: Rust drops anything older than the newest. */
let lastRequest = 0;

function toApiError(error: unknown): ApiError {
  return isApiError(error)
    ? error
    : { code: "internal", message: error instanceof Error ? error.message : String(error) };
}

/**
 * Search `text` in `options.scope`. `onAnswer` is called once names have answered, and again
 * when the model does. The returned function withdraws the search: nothing is reported after it,
 * and a model search still running is cancelled.
 */
export function startSearch(
  text: string,
  options: SearchOptions,
  onAnswer: (answer: SearchAnswer) => void,
): () => void {
  const query = text.trim();
  const asksModel = options.meaning && query.length >= Math.max(1, options.minMeaningChars);
  let live = true;
  let namesDone = false;
  let photosDone = !asksModel;
  let request: number | null = null;
  let timer: number | undefined;
  let answer: SearchAnswer = {
    query,
    names: null,
    photos: asksModel ? (options.keep ?? null) : null,
    error: null,
    searching: true,
  };

  const update = (patch: Partial<SearchAnswer>) => {
    answer = { ...answer, ...patch, searching: !namesDone || !photosDone };
    // Nothing shows before names: the previous answer stays until then.
    if (live && namesDone) onAnswer(answer);
  };

  if (query === "") {
    namesDone = true;
    photosDone = true;
    update({ names: NO_NAMES, photos: null });
    return () => undefined;
  }

  searchNames(query, options.scope, options.nameLimit).then(
    (names) => {
      namesDone = true;
      update({ names });
    },
    (error: unknown) => {
      namesDone = true;
      update({ names: NO_NAMES, error: answer.error ?? toApiError(error) });
    },
  );

  const askModel = () => {
    lastRequest += 1;
    const sent = lastRequest;
    request = sent;
    searchPhotos(sent, query, options.scope, options.photoLimit).then(
      (photos) => {
        request = null;
        photosDone = true;
        update({ photos });
      },
      (error: unknown) => {
        request = null;
        photosDone = true;
        const apiError = toApiError(error);
        // Superseded by a newer search elsewhere: the photos so far stay, without an error.
        update(apiError.code === "cancelled" ? {} : { error: answer.error ?? apiError });
      },
    );
  };
  if (asksModel) {
    if (options.now) askModel();
    else timer = window.setTimeout(askModel, MEANING_DELAY_MS);
  }

  return () => {
    live = false;
    window.clearTimeout(timer);
    if (request !== null) void cancelSearch(request).catch(() => undefined);
  };
}

/**
 * `startSearch` for a component: searches as `text` changes (when `enabled`). The last answer
 * stays until the next one's names arrive, and its photos until the model answers.
 */
export function useSearch(
  text: string,
  enabled: boolean,
  options: Omit<SearchOptions, "now" | "keep">,
): SearchAnswer | null {
  const query = enabled ? text.trim() : "";
  const [answer, setAnswer] = useState<SearchAnswer | null>(null);
  const kept = useRef<SearchResults | null>(null);
  kept.current = answer?.photos ?? null;
  const { scope, nameLimit, photoLimit, meaning, minMeaningChars } = options;

  useEffect(() => {
    if (!query) return;
    return startSearch(
      query,
      { scope, nameLimit, photoLimit, meaning, minMeaningChars, keep: kept.current },
      setAnswer,
    );
  }, [query, scope, nameLimit, photoLimit, meaning, minMeaningChars]);

  return query ? answer : null;
}

/** How many of each kind a ranking shows. */
export interface RankLimits {
  /** Photos found by name, per strength (strong, then the rest). */
  names: number;
  /** Photos close in meaning (above the model's floor). */
  close: number;
}

export interface Ranked {
  /** Folders whose name matches: strong first. */
  folders: NameFolderHit[];
  /** Names that match strongly, then photos close in meaning, then names that only contain it. */
  photos: FileEntry[];
}

/**
 * The line under "No results available". While photos are still being prepared, that a later
 * search may find more; otherwise the two ways to search again: a file name, or a description in
 * a few words, which matches far better than one word (measured 2026-12-10, see docs/decisions.md).
 */
export function noResultsNote(waiting: number): string {
  return waiting > 0
    ? `${formatCount(waiting, "photo")} ${waiting === 1 ? "is" : "are"} still being prepared, so a later search may find more.`
    : "Try part of a file name, or describe the photo in a few words.";
}

/**
 * One ranking for every search (decided 2026-12-08): names that match strongly (the whole name,
 * its start or a word in it), then photos close in meaning, then names that only contain the
 * text, each photo once. Meaning results below the model's close-match floor are never shown
 * (2026-12-10): when nothing reaches it, the search says so and invites a better description.
 * `show` leaves out files that should not appear (videos when hidden, files known to be gone).
 */
export function rankAnswer(
  answer: Pick<SearchAnswer, "names" | "photos">,
  limits: RankLimits,
  show: (file: FileEntry) => boolean = () => true,
): Ranked {
  const named = (answer.names?.files ?? []).filter(show);
  const found = (answer.photos?.hits ?? []).filter(show);
  const strong = named.filter((hit) => hit.strong).slice(0, limits.names);
  const weak = named.filter((hit) => !hit.strong).slice(0, limits.names);
  const byName = new Set([...strong, ...weak].map((hit) => hit.path));
  const close = found.filter((hit) => hit.close && !byName.has(hit.path)).slice(0, limits.close);
  const folders = answer.names?.folders ?? [];
  return {
    folders: [...folders.filter((hit) => hit.strong), ...folders.filter((hit) => !hit.strong)],
    photos: [...strong, ...close, ...weak],
  };
}
