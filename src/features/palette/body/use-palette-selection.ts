import { useState, type RefObject } from "react";

/** The highlighted row, whether arrows (not the pointer) drive it, and bringing it into view. */
export function usePaletteSelection(listRef: RefObject<HTMLDivElement | null>) {
  const [selected, setSelected] = useState("");
  /** Arrow keys are moving the highlight, so a parked pointer must not take it. */
  const [keyboardNav, setKeyboardNav] = useState(false);

  /** cmdk only scrolls for its own arrow handling, so the grid brings its highlight into view. */
  const highlight = (value: string) => {
    setSelected(value);
    const cells = listRef.current?.querySelectorAll("[cmdk-item]") ?? [];
    [...cells]
      .find((cell) => cell.getAttribute("data-value") === value)
      ?.scrollIntoView({ block: "nearest" });
  };

  return { selected, setSelected, keyboardNav, setKeyboardNav, highlight };
}
