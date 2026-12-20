import { X } from "lucide-react";
import { useImperativeHandle, useRef, type KeyboardEvent, type Ref } from "react";
import { colorSwatch } from "@/features/search/color-names";
import { cn } from "@/lib/utils";

/** Moves keyboard focus onto the pills from the field. */
export interface ColorPillsHandle {
  focusLast: () => void;
}

interface ColorPillsProps {
  colors: string[];
  /** Remove the color at `index`. */
  onRemove: (index: number) => void;
  /** Back to the field, at the start of the words; `typed` is a character typed on a pill. */
  onLeave: (typed?: string) => void;
  /** Escape on a pill: as in the field. */
  onEscape: () => void;
  /** Down on a pill: on to the results, as from the words (T6b). */
  onDown?: () => void;
  /** Tab on a pill: as from the words. False when the key should do what it would. */
  onTab?: () => boolean;
  ref?: Ref<ColorPillsHandle>;
}

/**
 * The colors typed in the search field, as pills before the words (color T5): a dot of the color
 * and its hex, or for a name (decided 2026-12-13) a dot of its typical shade and the name. They
 * are not in the tab order: Left from the start of the words, or a click, selects one, and Left
 * and Right move between them and back to the words; Down goes on to the results (T6b). Backspace or Delete removes the selected
 * one, and so does the × that opens on it while it is selected (decided 2026-12-13). Keys a pill
 * handles stop here: a focused button is not a text field, so the window's shortcuts (Delete
 * moves photos to the Trash) must not see them.
 */
export function ColorPills({
  colors,
  onRemove,
  onLeave,
  onEscape,
  onDown,
  onTab,
  ref,
}: ColorPillsProps) {
  const pills = useRef<(HTMLButtonElement | null)[]>([]);
  const focus = (index: number) => pills.current[index]?.focus();

  useImperativeHandle(ref, () => ({ focusLast: () => focus(colors.length - 1) }), [colors.length]);

  if (colors.length === 0) return null;

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const plain = !event.ctrlKey && !event.metaKey && !event.altKey;
    const handled = () => {
      event.preventDefault();
      event.stopPropagation();
    };
    if (event.key === "ArrowLeft") {
      handled();
      if (index > 0) focus(index - 1);
    } else if (event.key === "ArrowRight") {
      handled();
      if (index < colors.length - 1) focus(index + 1);
      else onLeave();
    } else if (event.key === "Backspace" || event.key === "Delete") {
      handled();
      // Backspace selects the pill before, Delete the one after; past either end, the words.
      const next = event.key === "Backspace" ? index - 1 : index;
      onRemove(index);
      if (next >= 0 && next < colors.length - 1) {
        // The pills re-render first: focus after this event.
        window.requestAnimationFrame(() => focus(next));
      } else onLeave();
    } else if (event.key === "ArrowDown" && plain && !event.shiftKey && onDown) {
      handled();
      onDown();
    } else if (event.key === "Tab" && plain && !event.shiftKey && onTab) {
      if (onTab()) handled();
    } else if (event.key === "Escape") {
      handled();
      onEscape();
    } else if (plain && event.key.length === 1) {
      // Typing goes on in the words.
      handled();
      onLeave(event.key);
    }
  };

  return (
    <div className="flex shrink-0 items-center gap-1.5" role="list" aria-label="Colors">
      {colors.map((color, index) => (
        <div
          key={color}
          role="listitem"
          className={cn(
            "group/pill flex translate-y-[1.5px] items-center rounded-full bg-foreground/[0.07] text-foreground",
            "transition-[background-color,box-shadow] duration-150 ease-out",
            "focus-within:bg-foreground/[0.12] focus-within:ring-2 focus-within:ring-ring/60",
          )}
        >
          <button
            ref={(node) => {
              pills.current[index] = node;
            }}
            type="button"
            tabIndex={-1}
            aria-label={`Color ${color}`}
            aria-description="Backspace removes it"
            onMouseDown={(event) => {
              // Select the pill without the field's blur finishing a code half typed first.
              event.preventDefault();
              event.currentTarget.focus();
            }}
            onKeyDown={(event) => handleKeyDown(event, index)}
            className="inline-flex h-6 items-center gap-1.5 rounded-full pr-2 pl-1.5 font-mono text-[12px] outline-none group-focus-within/pill:pr-1"
          >
            <span
              aria-hidden="true"
              className="size-3 rounded-full shadow-[inset_0_0_0_1px_rgb(0_0_0/0.18)]"
              style={{ backgroundColor: colorSwatch(color) }}
            />
            {color}
          </button>
          {/* Opens on the selected pill: the grid column grows from nothing, so the pill widens
              rather than jumps. The button keeps the pill selected while it is pressed. */}
          <div className="grid grid-cols-[0fr] transition-[grid-template-columns] duration-150 ease-out group-focus-within/pill:grid-cols-[1fr] motion-reduce:transition-none">
            <div className="overflow-hidden">
              <button
                type="button"
                tabIndex={-1}
                aria-label={`Remove ${color}`}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  onRemove(index);
                  onLeave();
                }}
                className="mr-1 inline-flex size-4 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/[0.12] hover:text-foreground"
              >
                <X className="size-3" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}
