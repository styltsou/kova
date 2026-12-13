import { useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import type { ColorPillsHandle } from "@/features/search/ColorPills";
import { takeColors } from "@/features/search/color-query";
import { MAX_SEARCH_COLORS } from "@/types/search";

/**
 * Typing colors into a text field (color T5, `docs/interaction.md`, AI Search): the search field
 * over the grid and the command palette's field share this. It owns what the typing does around
 * the text: hex codes becoming pills, Backspace and Left at the start of the words, paste, and the
 * cursor staying put when a code leaves the text. The owner keeps the words and the colors and
 * says how to set them.
 */
export interface ColorInputOptions {
  inputRef: RefObject<HTMLInputElement | null>;
  /** The words in the field. */
  text: string;
  colors: string[];
  /**
   * Set the words and colors (and search them, as the owner does when either changes). `now`: the
   * search should not wait for a pause, since a code just became a pill (Enter, leaving the field).
   */
  apply: (text: string, colors: string[], now?: boolean) => void;
}

export function useColorInput({ inputRef, text, colors, apply }: ColorInputOptions) {
  const pillsRef = useRef<ColorPillsHandle | null>(null);
  /** Where the cursor goes once the field shows the words just set. */
  const cursorRef = useRef<number | null>(null);
  /** The next change comes from a paste: every code in it is finished. */
  const pastedRef = useRef(false);
  /** A sixth color was typed and stayed text. */
  const [overflow, setOverflow] = useState(false);

  useLayoutEffect(() => {
    const cursor = cursorRef.current;
    if (cursor === null) return;
    cursorRef.current = null;
    inputRef.current?.setSelectionRange(cursor, cursor);
  }, [inputRef, text, colors]);

  /** Set the words and colors, putting the cursor at `cursor` in the words. */
  const set = (nextText: string, nextColors: string[], cursor: number | null, now?: boolean) => {
    cursorRef.current = cursor;
    if (nextColors.length < MAX_SEARCH_COLORS) setOverflow(false);
    apply(nextText, nextColors, now);
  };

  /**
   * Take the codes in `input` that are finished (all of them with `all`). True when one was.
   * `typed`: the text just changed, so the owner is told even when no code was taken; otherwise
   * nothing happens unless one was (leaving the field must not disturb its owner).
   */
  const take = (input: HTMLInputElement, all: boolean, typed: boolean, now?: boolean): boolean => {
    const taken = takeColors(input.value, input.selectionStart ?? input.value.length, colors, all);
    const changed = taken.text !== input.value;
    if (taken.overflow || typed || changed) setOverflow(taken.overflow);
    if (typed || changed) set(taken.text, taken.colors, changed ? taken.cursor : null, now);
    return changed;
  };

  return {
    pillsRef,
    overflow,
    /** The input's text changed. */
    change: (input: HTMLInputElement) => {
      const all = pastedRef.current;
      pastedRef.current = false;
      take(input, all, true);
    },
    /** The next text change is a paste. */
    paste: () => {
      pastedRef.current = true;
    },
    /** Enter or leaving the field: every code in it is finished. True when one became a pill. */
    finish: (input: HTMLInputElement) => take(input, true, false, true),
    /**
     * Keys at the start of the words that belong to the pills. True when handled: the last pill
     * becomes text again on Backspace, and Left selects it.
     */
    key: (event: KeyboardEvent<HTMLInputElement>): boolean => {
      const input = event.currentTarget;
      const atStart = input.selectionStart === 0 && input.selectionEnd === 0;
      if (!atStart || colors.length === 0) return false;
      if (event.key === "Backspace") {
        event.preventDefault();
        // A name goes back as the code that made it: `#blue`.
        const color = colors[colors.length - 1] ?? "";
        const last = color.startsWith("#") ? color : `#${color}`;
        set(text === "" ? last : `${last} ${text}`, colors.slice(0, -1), last.length);
        return true;
      }
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        pillsRef.current?.focusLast();
        return true;
      }
      return false;
    },
    /** Back from the pills to the start of the words, with a character typed there. */
    leavePills: (typed?: string) => {
      const input = inputRef.current;
      if (!input) return;
      input.focus();
      if (typed) set(typed + text, colors, typed.length);
      else input.setSelectionRange(0, 0);
    },
    remove: (index: number) =>
      set(
        text,
        colors.filter((_, at) => at !== index),
        null,
      ),
    /** Drop the words and the colors. */
    clear: () => {
      setOverflow(false);
      apply("", []);
    },
  };
}
