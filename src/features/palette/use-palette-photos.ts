import { useEffect, useState } from "react";
import { useSearchStore } from "@/features/search/search-store";
import { cancelSearch, errorMessage, isApiError, searchPhotos } from "@/lib/bindings";
import type { SearchResults } from "@/types/search";

export const PALETTE_PHOTO_LIMIT = 12;
export const PALETTE_SEARCH_DELAY_MS = 300;
const MIN_QUERY_CHARS = 2;

interface Answer {
  query: string;
  results: SearchResults | null;
  error: string | null;
}

/**
 * Photos matching what is typed, across every searchable folder, a short pause after typing
 * stops. The last answer stays on screen while the next one is on its way.
 */
export function usePalettePhotos(text: string, enabled: boolean) {
  const query = enabled ? text.trim() : "";
  const wanted = query.length >= MIN_QUERY_CHARS ? query : "";
  const [answer, setAnswer] = useState<Answer | null>(null);

  useEffect(() => {
    if (!wanted) return;
    let request: number | null = null;
    let live = true;
    const timer = window.setTimeout(() => {
      const sent = useSearchStore.getState().claimRequest();
      request = sent;
      searchPhotos(sent, wanted, null, PALETTE_PHOTO_LIMIT).then(
        (results) => {
          request = null;
          if (live) setAnswer({ query: wanted, results, error: null });
        },
        (error: unknown) => {
          request = null;
          if (!live || (isApiError(error) && error.code === "cancelled")) return;
          setAnswer({ query: wanted, results: null, error: errorMessage(error) });
        },
      );
    }, PALETTE_SEARCH_DELAY_MS);
    return () => {
      live = false;
      window.clearTimeout(timer);
      if (request !== null) void cancelSearch(request).catch(() => undefined);
    };
  }, [wanted]);

  const shown = wanted ? answer : null;
  return {
    results: shown?.results ?? null,
    error: shown && shown.query === wanted ? shown.error : null,
    searching: wanted !== "" && answer?.query !== wanted,
  };
}
