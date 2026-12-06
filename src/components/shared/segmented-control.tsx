import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { LucideIcon } from "lucide-react";
import { Tip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

export interface SegmentedOption<T extends string> {
  value: T;
  /** Visible text for the label variant, accessible name for the icon variant. */
  label: string;
  icon?: LucideIcon;
  /** Shown in the tooltip of an icon option, e.g. "Ctrl 1". */
  shortcut?: string;
}

interface SegmentedControlProps<T extends string> {
  value: T;
  options: readonly SegmentedOption<T>[];
  onValueChange: (value: T) => void;
  ariaLabel: string;
  variant?: "icon" | "label";
  /** Stretch the options evenly across the track's width (settings-style choice). */
  fill?: boolean;
  /**
   * `pill`: round options and thumb on a bare track, for sitting inside a round glass surface
   * (edit mode's crop bar). The default keeps the title bar's rounded rectangles and ring.
   */
  shape?: "default" | "pill";
  className?: string;
}

/** `rounded-sm` is 6px in this theme; the thumb matches the options, not the 8px track. */
const THUMB_RADIUS = 6;

/**
 * A two-or-more option switcher with one thumb that slides between options.
 *
 * The thumb is drawn as an active-coloured copy of the whole control, clipped to the active
 * option's rectangle. The copy is the layer that slides: its text and its fill change together,
 * so a label's colour flips exactly where the thumb's edge crosses it. No JS animation: the
 * clip-path is transitioned by CSS.
 *
 * The hairline ring lives on the track, not the thumb, so the thumb is just a surface step
 * (lighter in light mode, darker in dark mode) and never reads as a second button.
 */
export function SegmentedControl<T extends string>({
  value,
  options,
  onValueChange,
  ariaLabel,
  variant = "icon",
  fill = false,
  shape = "default",
  className,
}: SegmentedControlProps<T>) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const buttons = useRef(new Map<T, HTMLButtonElement>());
  const [thumbClip, setThumbClip] = useState<string | null>(null);
  const isIcon = variant === "icon";
  const pill = shape === "pill";

  const setButton = useCallback((optionValue: T, node: HTMLButtonElement | null) => {
    if (node) buttons.current.set(optionValue, node);
    else buttons.current.delete(optionValue);
  }, []);

  const measure = useCallback(() => {
    const track = trackRef.current;
    const button = buttons.current.get(value);
    if (!track || !button) return;

    // Use layout coordinates: getBoundingClientRect() includes transforms, so during the dialog's
    // zoom-in entrance its scaled viewport values do not match clip-path's unscaled local space.
    const top = button.offsetTop;
    const left = button.offsetLeft;
    const right = track.clientWidth - left - button.offsetWidth;
    const bottom = track.clientHeight - top - button.offsetHeight;

    const radius = pill ? button.offsetHeight / 2 : THUMB_RADIUS;
    const clip = `inset(${top}px ${right}px ${bottom}px ${left}px round ${radius}px)`;
    setThumbClip((previous) => (previous === clip ? previous : clip));
  }, [pill, value]);

  useLayoutEffect(() => {
    measure();

    const track = trackRef.current;
    if (!track) return;
    const observer = new ResizeObserver(measure);
    observer.observe(track);
    for (const button of buttons.current.values()) observer.observe(button);
    return () => observer.disconnect();
  }, [measure]);

  return (
    <div
      ref={trackRef}
      role="group"
      aria-label={ariaLabel}
      className={cn(
        "relative inline-flex shrink-0 items-center gap-0.5 p-0.5",
        pill ? "rounded-full" : "rounded-md bg-foreground/[0.05] ring-1 ring-border",
        className,
      )}
    >
      {options.map((option) => {
        const Icon = option.icon;
        const button = (
          <button
            key={option.value}
            ref={(node) => setButton(option.value, node)}
            type="button"
            aria-label={isIcon ? option.label : undefined}
            aria-pressed={option.value === value}
            onClick={() => onValueChange(option.value)}
            className={cn(
              "relative inline-flex h-7 items-center justify-center text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:z-20 focus-visible:ring-2 focus-visible:ring-ring/60",
              pill ? "rounded-full" : "rounded-sm",
              option.value === value && "text-foreground",
              fill ? "min-w-0 flex-1" : "shrink-0",
              isIcon ? "size-7 [&_svg]:size-3.5" : "px-2.5 text-[12px]",
            )}
          >
            {isIcon && Icon ? <Icon /> : option.label}
          </button>
        );

        return isIcon ? (
          <Tip key={option.value} label={option.label} shortcut={option.shortcut}>
            {button}
          </Tip>
        ) : (
          button
        );
      })}

      {thumbClip ? (
        <div
          aria-hidden="true"
          // The active-coloured copy of the control. Clipped to the thumb, it is the thumb.
          // On glass (pill) a background-coloured thumb would vanish; a tint shows on any surface.
          className={cn(
            "pointer-events-none absolute inset-0 z-10 transition-[clip-path] duration-[160ms] ease-in-out",
            pill ? "bg-foreground/10" : "bg-background",
          )}
          style={{ clipPath: thumbClip }}
        >
          <div className="flex h-full items-center gap-0.5 p-0.5 text-foreground">
            {options.map((option) => {
              const Icon = option.icon;
              return (
                <span
                  key={option.value}
                  className={cn(
                    "inline-flex h-7 items-center justify-center",
                    fill ? "min-w-0 flex-1" : "shrink-0",
                    isIcon ? "size-7 [&_svg]:size-3.5" : "px-2.5 text-[12px]",
                  )}
                >
                  {isIcon && Icon ? <Icon /> : option.label}
                </span>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}
