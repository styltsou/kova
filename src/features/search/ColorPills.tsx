import { useImperativeHandle, useRef, type KeyboardEvent, type Ref } from "react";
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
  ref?: Ref<ColorPillsHandle>;
}

/**
 * The colors typed in the search field, as pills before the words (color T5): a dot of the color
 * and its hex. They are not in the tab order: Left from the start of the words, or a click,
 * selects one, and Left and Right move between them and back to the words. Backspace or Delete
 * removes the selected one.
 */
export function ColorPills({ colors, onRemove, onLeave, onEscape, ref }: ColorPillsProps) {
  const pills = useRef<(HTMLButtonElement | null)[]>([]);
  const focus = (index: number) => pills.current[index]?.focus();

  useImperativeHandle(ref, () => ({ focusLast: () => focus(colors.length - 1) }), [colors.length]);

  if (colors.length === 0) return null;

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const plain = !event.ctrlKey && !event.metaKey && !event.altKey;
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      if (index > 0) focus(index - 1);
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      if (index < colors.length - 1) focus(index + 1);
      else onLeave();
    } else if (event.key === "Backspace" || event.key === "Delete") {
      event.preventDefault();
      // Backspace selects the pill before, Delete the one after; past either end, the words.
      const next = event.key === "Backspace" ? index - 1 : index;
      onRemove(index);
      if (next >= 0 && next < colors.length - 1) {
        // The pills re-render first: focus after this event.
        window.requestAnimationFrame(() => focus(next));
      } else onLeave();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onEscape();
    } else if (plain && event.key.length === 1) {
      // Typing goes on in the words.
      event.preventDefault();
      onLeave(event.key);
    }
  };

  return (
    <div className="flex shrink-0 items-center gap-1.5" role="list" aria-label="Colors">
      {colors.map((color, index) => (
        <div key={color} role="listitem" className="flex">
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
            className={cn(
              "inline-flex h-6 translate-y-[1.5px] items-center gap-1.5 rounded-full bg-foreground/[0.07] pr-2 pl-1.5 font-mono text-[12px] text-foreground outline-none",
              "transition-[background-color,box-shadow] duration-150 ease-out",
              "focus:bg-foreground/[0.12] focus:ring-2 focus:ring-ring/60",
            )}
          >
            <span
              aria-hidden="true"
              className="size-3 rounded-full shadow-[inset_0_0_0_1px_rgb(0_0_0/0.18)]"
              style={{ backgroundColor: color }}
            />
            {color}
          </button>
        </div>
      ))}
    </div>
  );
}
