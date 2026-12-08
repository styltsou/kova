import { useEffect, useState } from "react";
import { errorMessage, searchNames } from "@/lib/bindings";
import type { NameResults } from "@/types/search";

export const PALETTE_NAME_LIMIT = 24;

interface Answer {
  query: string;
  results: NameResults | null;
  error: string | null;
}

/**
 * Photos and folders whose name matches what is typed, across every searchable folder. It needs
 * no model and Rust answers from memory, so it runs on every change, without the pause photo
 * search waits for. Only the answer for the current text is shown.
 */
export function usePaletteNames(text: string, enabled: boolean) {
  const query = enabled ? text.trim() : "";
  const [answer, setAnswer] = useState<Answer | null>(null);

  useEffect(() => {
    if (!query) return;
    let live = true;
    searchNames(query, PALETTE_NAME_LIMIT).then(
      (results) => {
        if (live) setAnswer({ query, results, error: null });
      },
      (error: unknown) => {
        if (live) setAnswer({ query, results: null, error: errorMessage(error) });
      },
    );
    return () => {
      live = false;
    };
  }, [query]);

  const current = query && answer?.query === query ? answer : null;
  return {
    results: current?.results ?? null,
    error: current?.error ?? null,
    /** The answer for the current text has not arrived yet. */
    pending: query !== "" && current === null,
  };
}
