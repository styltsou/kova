import { useEffect, useRef, useState } from "react";
import {
  cancelColorSearch,
  colorRank,
  colorSearch,
  colorSearchWaiting,
  isApiError,
} from "@/lib/bindings";
import { wordsToSearch } from "@/features/search/color-query";
import { rankAnswer, startSearch, type SearchAnswer } from "@/features/search/scoped-search";
import { formatCount } from "@/lib/format";
import type { ApiError, FileEntry } from "@/types/gallery";
import { SEARCH_MAX_RESULTS, type ColorResults, type SearchResults } from "@/types/search";

/**
 * The search field's search (color T5, `docs/interaction.md`, AI Search): words, colors, or both.
 * Words search as the palette does (names, then meaning). Colors search the folder and its
 * subfolders on their own and need no AI Search. Both together: the words find and order, the
 * colors filter, keeping the word results that have every color, in the words' order
 * (`t6-design.md`, decided 2026-12-20).
 */

/** The field's share of the shared word ranking: whole pages of each kind. */
export const FIELD_LIMITS = { names: SEARCH_MAX_RESULTS, close: SEARCH_MAX_RESULTS };

/** The search field's own settings: its folder, whole pages, and every query asks the model so a
 * folder search can tell when nothing covers it. */
export function fieldSearchOptions(
  folder: string,
  rest: Pick<FieldSearchOptions, "words" | "now" | "keep">,
): FieldSearchOptions {
  return {
    scope: folder,
    colorFolder: folder,
    meaning: true,
    minMeaningChars: 1,
    nameLimit: FIELD_LIMITS.names,
    photoLimit: FIELD_LIMITS.close,
    colorLimit: SEARCH_MAX_RESULTS,
    ...rest,
  };
}

/**
 * `startFieldSearch` for a component: searches as `text` and `colors` change (when `enabled`).
 * The last answer stays until the next one arrives. The palette uses it.
 */
export function useFieldSearch(
  text: string,
  colors: string[],
  enabled: boolean,
  options: Omit<FieldSearchOptions, "now" | "keep">,
): FieldAnswer | null {
  const query = enabled ? wordsToSearch(text).trim() : "";
  const active = enabled && (query !== "" || colors.length > 0);
  const [answer, setAnswer] = useState<FieldAnswer | null>(null);
  const kept = useRef<SearchResults | null>(null);
  kept.current = answer?.photos ?? null;
  const key = colors.join(",");
  const { scope, colorFolder, words, meaning, minMeaningChars, nameLimit, photoLimit, colorLimit } =
    options;

  useEffect(() => {
    if (!active) return;
    return startFieldSearch(
      query,
      key === "" ? [] : key.split(","),
      {
        scope,
        colorFolder,
        words,
        meaning,
        minMeaningChars,
        nameLimit,
        photoLimit,
        colorLimit,
        now: false,
        keep: kept.current,
      },
      setAnswer,
    );
  }, [
    active,
    query,
    key,
    scope,
    colorFolder,
    words,
    meaning,
    minMeaningChars,
    nameLimit,
    photoLimit,
    colorLimit,
  ]);

  return active ? answer : null;
}

/** What the field's search found so far. */
export interface FieldAnswer extends SearchAnswer {
  /** The colors searched (`#rrggbb`); empty for words alone. */
  colors: string[];
  /** With colors: the photos that have them, best first. Null until color search answers. */
  colored: ColorResults | null;
  /** Words were typed but cannot search here (AI Search not set up, or this folder not covered),
   * so the colors searched on their own. */
  wordsSkipped: boolean;
}

export interface FieldSearchOptions {
  /** Where words look: the field's folder and its subfolders, or (null) every searchable folder. */
  scope: string | null;
  /**
   * Where colors alone look: a folder and its subfolders. Null: no folder is open, so colors
   * alone find nothing. With words, colors filter the words' results wherever they are.
   */
  colorFolder: string | null;
  /** Words can search at all (the field: a model is installed and covers the folder). */
  words: boolean;
  /** Words are also searched by meaning. */
  meaning: boolean;
  /** The model is asked only from this many characters. */
  minMeaningChars: number;
  nameLimit: number;
  photoLimit: number;
  /** Photos colors alone may find. */
  colorLimit: number;
  /** Ask the model at once rather than after the pause. */
  now: boolean;
  /** Meaning results to keep showing until this query's arrive. */
  keep: SearchResults | null;
}

/** Color request numbers: Rust drops any older than the newest. */
let lastColorRequest = 0;

function toApiError(error: unknown): ApiError {
  return isApiError(error)
    ? error
    : { code: "internal", message: error instanceof Error ? error.message : String(error) };
}

/**
 * Search `text` and `colors` in the field's folder. `onAnswer` is called whenever there is more to
 * show. The returned function withdraws the search: nothing is reported after it, and the color
 * search, with its background reading of palettes, is cancelled.
 */
export function startFieldSearch(
  text: string,
  colors: string[],
  options: FieldSearchOptions,
  onAnswer: (answer: FieldAnswer) => void,
): () => void {
  const query = (options.now ? text : wordsToSearch(text)).trim();
  const wordsSkipped = query !== "" && !options.words && colors.length > 0;
  const useWords = query !== "" && options.words;
  const wordSearch = {
    scope: options.scope,
    nameLimit: options.nameLimit,
    photoLimit: options.photoLimit,
    meaning: options.meaning,
    minMeaningChars: options.minMeaningChars,
    now: options.now,
    keep: options.keep,
  };

  if (colors.length === 0) {
    return startSearch(query, wordSearch, (answer) =>
      onAnswer({ ...answer, colors: [], colored: null, wordsSkipped: false }),
    );
  }

  let live = true;
  let sent: number | null = null;
  const empty: FieldAnswer = {
    query,
    names: null,
    photos: null,
    error: null,
    searching: true,
    colors,
    colored: null,
    wordsSkipped,
  };

  /** Ask Rust; the answer is reported unless a newer request or `stop` came first. */
  const ask = (
    call: (request: number) => Promise<ColorResults>,
    base: FieldAnswer,
    wordsSearching: boolean,
  ) => {
    lastColorRequest += 1;
    const request = lastColorRequest;
    sent = request;
    call(request).then(
      (colored) => {
        if (!live || sent !== request) return;
        onAnswer({ ...base, colored, searching: wordsSearching });
      },
      (error: unknown) => {
        if (!live || sent !== request) return;
        const apiError = toApiError(error);
        if (apiError.code === "cancelled") return;
        onAnswer({ ...base, error: base.error ?? apiError, searching: wordsSearching });
      },
    );
  };

  let stopWords: (() => void) | null = null;
  if (useWords) {
    stopWords = startSearch(query, wordSearch, (words) => {
      const base: FieldAnswer = { ...words, colors, colored: null, wordsSkipped: false };
      const photos = rankAnswer(words, {
        names: options.nameLimit,
        close: options.photoLimit,
      }).photos.map((photo) => photo.path);
      ask((request) => colorRank(request, photos, colors), base, words.searching);
    });
  } else if (options.colorFolder !== null) {
    const folder = options.colorFolder;
    ask((request) => colorSearch(request, colors, folder, options.colorLimit), empty, false);
  } else {
    // No folder to look in: nothing to find, and nothing to wait for.
    queueMicrotask(() => {
      if (live) onAnswer({ ...empty, searching: false });
    });
  }

  return () => {
    live = false;
    stopWords?.();
    if (sent !== null) void cancelColorSearch(sent).catch(() => undefined);
  };
}

/** How often the field asks whether palettes are still being read. */
export const WAITING_POLL_MS = 3_000;

/**
 * While the shown color results wait for palettes (`waiting` > 0), ask Rust every few seconds how
 * many still wait, and call `onFewer` once fewer do: results never reshuffle by themselves, but
 * the field offers to refresh them. Returns a function that stops asking.
 */
export function watchColorWaiting(waiting: number, onFewer: () => void): () => void {
  if (waiting <= 0) return () => undefined;
  let live = true;
  const timer = window.setInterval(() => {
    void colorSearchWaiting().then(
      (now) => {
        if (!live || now >= waiting) return;
        live = false;
        window.clearInterval(timer);
        onFewer();
      },
      () => undefined,
    );
  }, WAITING_POLL_MS);
  return () => {
    live = false;
    window.clearInterval(timer);
  };
}

/** The empty state's line for a search with colors. */
export function noColorsNote(answer: FieldAnswer): string {
  // Colors alone with no folder open: nothing was searched.
  if (answer.colored === null && !answer.searching && answer.query === "") {
    return "Open a folder to search it by color.";
  }
  const waiting = answer.colored?.coverage.waiting ?? 0;
  if (waiting > 0) {
    return `Kova is still reading the colors of ${formatCount(waiting, "photo")}. A later search may find more.`;
  }
  return answer.colors.length === 1
    ? "No photo here has this color."
    : "No photo here has these colors.";
}

/** The photos colors found, best first, as the palette lists them. */
export function coloredFiles(answer: FieldAnswer): FileEntry[] {
  return (answer.colored?.hits ?? []).map((hit) => ({
    path: hit.path,
    name: hit.name,
    size: hit.size,
    modifiedAtMs: hit.modifiedAtMs,
    kind: hit.kind,
  }));
}
