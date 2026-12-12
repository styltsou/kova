import {
  cancelColorSearch,
  colorRank,
  colorSearch,
  colorSearchWaiting,
  isApiError,
} from "@/lib/bindings";
import { rankAnswer, startSearch, type SearchAnswer } from "@/features/search/scoped-search";
import type { ApiError } from "@/types/gallery";
import { SEARCH_MAX_RESULTS, type ColorResults, type SearchResults } from "@/types/search";

/**
 * The search field's search (color T5, `docs/interaction.md`, AI Search): words, colors, or both.
 * Words search as the palette does (names, then meaning). Colors search the folder and its
 * subfolders on their own and need no AI Search. Both together: the words find, the colors choose,
 * keeping the word results that have every color, in color order (`color.md` section 7).
 */

/** The field's share of the shared word ranking: whole pages of each kind. */
export const FIELD_LIMITS = { names: SEARCH_MAX_RESULTS, close: SEARCH_MAX_RESULTS };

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
  /** The folder the field was opened over. */
  folder: string;
  /** Words can search (AI Search is ready and covers this folder). */
  words: boolean;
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
  const query = text.trim();
  const wordsSkipped = query !== "" && !options.words && colors.length > 0;
  const useWords = query !== "" && options.words;
  const wordSearch = {
    scope: options.folder,
    nameLimit: SEARCH_MAX_RESULTS,
    photoLimit: SEARCH_MAX_RESULTS,
    meaning: true,
    // Every query asks the model, so a folder search can tell when nothing covers it.
    minMeaningChars: 1,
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
      const photos = rankAnswer(words, FIELD_LIMITS).photos.map((photo) => photo.path);
      ask((request) => colorRank(request, photos, colors), base, words.searching);
    });
  } else {
    ask(
      (request) => colorSearch(request, colors, options.folder, SEARCH_MAX_RESULTS),
      empty,
      false,
    );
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
