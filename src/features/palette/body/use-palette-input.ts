import { useState, type RefObject } from "react";
import { usePaletteStore } from "@/features/palette/palette-store";
import type { Mode } from "@/features/palette/types";
import { wordsToSearch } from "@/features/search/color-query";
import { useColorInput } from "@/features/search/use-color-input";

/** The palette's field: the Search/Actions tab, the words, and the color pills. */
export function usePaletteInput({
  inputRef,
  clearStep,
  clearSelection,
}: {
  inputRef: RefObject<HTMLInputElement | null>;
  clearStep: () => void;
  clearSelection: () => void;
}) {
  const [mode, setMode] = useState<Mode>("search");
  const [query, setQuery] = useState("");
  /** Colors typed in the search field, as pills (decided 2026-12-13); the Search tab's only. */
  const [colors, setColors] = useState<string[]>([]);

  const changeMode = (next: Mode) => {
    setMode(next);
    clearSelection();
    // The pills belong to the Search tab: focus on one would be lost with it.
    inputRef.current?.focus();
  };

  const colorInput = useColorInput({
    inputRef,
    text: query,
    colors,
    apply: (text, next) => {
      if (usePaletteStore.getState().busy) return;
      clearStep();
      setQuery(text);
      setColors(next);
      clearSelection();
    },
  });

  return {
    mode,
    changeMode,
    query,
    setQuery,
    colors,
    words: wordsToSearch(query),
    colorInput,
  };
}
