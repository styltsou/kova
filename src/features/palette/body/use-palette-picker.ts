import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { PICKER_EXIT_MS, THEME_OPTIONS, TYPE_AHEAD_MS } from "@/features/palette/constants";
import { usePaletteStore } from "@/features/palette/palette-store";
import { bestMatch, pickerEntries } from "@/features/palette/picker/picker-entries";
import { usePresence } from "@/features/palette/picker/use-presence";
import type { ActiveStep, Anchor, Mode, Picker } from "@/features/palette/types";
import { applyTheme } from "@/lib/theme";
import { useUIStore } from "@/stores/ui-store";

/**
 * The popover beside a row: Sort by, Change theme, or a folder's or photo's own actions.
 * It takes the keys while open (typing jumps to the best match without filtering, with no
 * field of its own); what it holds outlives it for the exit motion.
 */
export function usePalettePicker({
  listRef,
  frameRef,
  setStep,
  holdFocus,
  then,
  changeMode,
}: {
  listRef: RefObject<HTMLDivElement | null>;
  frameRef: RefObject<HTMLDivElement | null>;
  setStep: (step: ActiveStep | null) => void;
  holdFocus: () => void;
  then: (action: () => void) => () => void;
  changeMode: (mode: Mode) => void;
}) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerState, setPickerState] = useState<Picker>({ kind: "sort" });
  /** Type-ahead: what was typed lately; it lapses after a pause or a move. */
  const pickerQuery = useRef({ text: "", at: 0 });
  const [pickerSelected, setPickerSelected] = useState("");
  const [anchor, setAnchor] = useState<Anchor | null>(null);

  const picker = pickerOpen ? pickerState : null;
  const presence = usePresence(pickerOpen, PICKER_EXIT_MS);
  const pickerRows = pickerEntries(pickerState);
  const pickerHighlighted = pickerRows.some((entry) => entry.value === pickerSelected)
    ? pickerSelected
    : (pickerRows[0]?.value ?? "");

  /** `value`: the row or result it opens from (its cmdk value). */
  const openPicker = (next: Picker, value: string) => {
    const frame = frameRef.current?.getBoundingClientRect();
    const row = [...(listRef.current?.querySelectorAll("[cmdk-item]") ?? [])]
      .find((cell) => cell.getAttribute("data-value") === value)
      ?.getBoundingClientRect();
    if (frame && row) {
      setAnchor({
        top: row.top - frame.top,
        right: row.right - frame.left,
        // A tall card anchors by its top corner, as an action row would.
        height: Math.min(row.height, 36),
        frameLeft: frame.left,
        frameTop: frame.top,
      });
    }
    setPickerState(next);
    pickerQuery.current = { text: "", at: 0 };
    // It opens on the current choice, so the theme preview starts as no change.
    setPickerSelected(pickerEntries(next).find((entry) => entry.current)?.value ?? "");
    setPickerOpen(true);
  };

  const closePicker = () => {
    setPickerOpen(false);
    pickerQuery.current = { text: "", at: 0 };
  };

  /**
   * The theme list previews the highlighted theme on the page itself. Leaving the list or closing
   * puts back the stored theme, which Enter has just set when it chose one.
   */
  const preview =
    picker?.kind === "theme"
      ? THEME_OPTIONS.find((option) => `theme:${option.value}` === pickerHighlighted)?.value
      : undefined;
  useEffect(() => {
    if (!preview) return;
    applyTheme(preview);
    return () => applyTheme(useUIStore.getState().theme);
  }, [preview]);

  const choose = (value: string) => {
    if (usePaletteStore.getState().busy) return;
    const row = pickerRows.find((entry) => entry.value === value);
    if (!row || row.disabled) return;
    if (row.step) {
      setPickerSelected(value);
      setStep({ action: row.step, value, source: "picker" });
      return;
    }
    if (row.opens) holdFocus();
    then(row.run)();
  };

  /** Every key goes to the open picker; the field behind it keeps its text. */
  const pickerKey = (event: KeyboardEvent) => {
    const { key } = event;
    if (key === "Escape") return;
    event.preventDefault();
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const typed = pickerQuery.current;
    const lapsed = event.timeStamp - typed.at > TYPE_AHEAD_MS;
    /** Moves the highlight to the best match, if any; the rows stay as they are. */
    const seek = (text: string) => {
      pickerQuery.current = { text, at: event.timeStamp };
      const match = bestMatch(pickerRows, text);
      if (match) setPickerSelected(match);
    };
    if (key.length > 1 && key !== "Backspace") pickerQuery.current = { text: "", at: 0 };
    const at = pickerRows.findIndex((entry) => entry.value === pickerHighlighted);
    const step = (by: number) =>
      setPickerSelected(pickerRows[(at + by + pickerRows.length) % pickerRows.length]?.value ?? "");
    if (key === "ArrowDown") step(1);
    else if (key === "ArrowUp") step(-1);
    else if (key === "Home") setPickerSelected(pickerRows[0]?.value ?? "");
    else if (key === "End") setPickerSelected(pickerRows[pickerRows.length - 1]?.value ?? "");
    else if (key === "Enter" || key === "ArrowRight") {
      if (pickerHighlighted) choose(pickerHighlighted);
    } else if (key === "ArrowLeft") closePicker();
    else if (key === "Backspace") {
      if (typed.text && !lapsed) seek(typed.text.slice(0, -1));
      else closePicker();
    } else if (key === "Tab") {
      closePicker();
      changeMode("search");
    } else if (/^[1-9]$/.test(key)) {
      const entry = pickerRows[Number(key) - 1];
      if (entry) choose(entry.value);
    } else if (key.length === 1) seek((lapsed ? "" : typed.text) + key);
  };

  return {
    picker,
    pickerState,
    pickerOpen,
    pickerRows,
    pickerHighlighted,
    pickerSelected,
    setPickerSelected,
    presence,
    anchor,
    openPicker,
    closePicker,
    choose,
    pickerKey,
  };
}
