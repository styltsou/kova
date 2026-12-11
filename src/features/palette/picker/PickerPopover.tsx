import { useLayoutEffect, useRef, type CSSProperties } from "react";
import { Check } from "lucide-react";
import { Kbd } from "@/components/ui/kbd";
import { PaletteActionStep } from "@/features/palette/ActionStep";
import { CARD, PICKER_WIDTH, SELECTED_KBD } from "@/features/palette/constants";
import type { ActiveStep, Anchor, PickerRow } from "@/features/palette/types";
import { cn } from "@/lib/utils";

/** A small list beside the row it opened from, numbered for one-key choosing. */
export function PickerPopover({
  title,
  anchor,
  visible,
  leaving,
  rows,
  highlighted,
  onHighlight,
  onChoose,
  step,
  onCancel,
  close,
}: {
  title: string;
  anchor: Anchor;
  visible: boolean;
  /** Closed and on its way out: no longer there for the pointer or assistive tech. */
  leaving: boolean;
  rows: PickerRow[];
  highlighted: string;
  onHighlight: (value: string) => void;
  onChoose: (value: string) => void;
  step: ActiveStep | null;
  onCancel: () => void;
  close: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // Starts over the row's chevron button (24px wide, px-3 in from the row's edge) and hides it,
  // so the popover reads as the button opening up.
  const left = Math.min(
    anchor.right - 40,
    window.innerWidth - anchor.frameLeft - PICKER_WIDTH - 12,
  );
  // A little above the row's top, so the two edges don't line up.
  const wantedTop = anchor.top - 3;

  // Kept inside the window once its height is known.
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const height = element.offsetHeight;
    const top = Math.max(
      12 - anchor.frameTop,
      Math.min(wantedTop, window.innerHeight - anchor.frameTop - height - 12),
    );
    element.style.top = `${top}px`;
    // Grows out of the chevron button it covers (its centre is 24px in from the row's edge),
    // so it spreads towards the bottom right.
    const buttonX = anchor.right - 24 - left;
    element.style.transformOrigin = `${buttonX}px ${anchor.top + anchor.height / 2 - top}px`;
  });

  const style: CSSProperties = { left, top: wantedTop };
  return (
    <div
      ref={ref}
      role="listbox"
      aria-label={title}
      aria-hidden={leaving || undefined}
      data-visible={visible}
      style={style}
      // Clicks here must leave the keyboard in the palette's field.
      onPointerDown={(event) => event.preventDefault()}
      className={cn(
        CARD,
        "absolute z-10 w-60 bg-popover p-1.5 text-popover-foreground",
        leaving && "pointer-events-none",
        "transition-[opacity,scale] duration-150 ease-out",
        "data-[visible=false]:scale-[0.96] data-[visible=false]:opacity-0 data-[visible=false]:duration-100",
        "motion-reduce:data-[visible=false]:scale-100",
      )}
    >
      <p className="px-2.5 pt-1.5 pb-2 text-[14px] font-medium">{title}</p>
      <div className="mx-1 mb-1 h-px bg-border/60" />
      {rows.map((entry, index) => (
        <div key={entry.value}>
          {entry.divided && index > 0 ? <div className="mx-1 my-1 h-px bg-border/60" /> : null}
          {step?.value === entry.value ? (
            <PaletteActionStep step={step.action} back={onCancel} close={close} compact />
          ) : (
            <div
              role="option"
              aria-selected={entry.value === highlighted}
              aria-disabled={entry.disabled || undefined}
              data-selected={entry.value === highlighted}
              onPointerMove={() => {
                if (entry.value !== highlighted) onHighlight(entry.value);
              }}
              onClick={() => onChoose(entry.value)}
              className={cn(
                "group/item flex h-9 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-[14px] select-none data-[selected=true]:bg-foreground/[0.08]",
                SELECTED_KBD,
                entry.disabled && "cursor-default opacity-50",
              )}
            >
              {entry.icon ? <entry.icon aria-hidden="true" className="size-4 shrink-0" /> : null}
              <span className="truncate">{entry.label}</span>
              <span className="ml-auto flex shrink-0 items-center gap-2">
                {entry.current ? <Check aria-label="Current" className="size-4" /> : null}
                {index < 9 ? <Kbd>{index + 1}</Kbd> : null}
              </span>
            </div>
          )}
        </div>
      ))}
      {rows.length === 0 ? (
        <p className="px-2.5 py-3 text-[13px] text-muted-foreground">Nothing found.</p>
      ) : null}
    </div>
  );
}
