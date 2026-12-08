import type { ReactNode } from "react";
import { Tip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

export const plainIconButton = cn(
  "inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none transition-colors",
  "hover:bg-foreground/[0.07] hover:text-foreground active:bg-foreground/[0.12]",
  "focus-visible:ring-2 focus-visible:ring-ring/60 disabled:pointer-events-none disabled:opacity-35",
  "[&_svg]:size-4",
);
// Open menus highlight their trigger; the sidebar toggle shows its state in its icon instead.
export const iconButton = cn(
  plainIconButton,
  "aria-expanded:bg-foreground/[0.07] aria-expanded:text-foreground",
);

/** A plain icon button for the title bar, with a tooltip. `pressed` makes it a toggle. */
export function TitleBarButton({
  label,
  shortcut,
  onClick,
  disabled,
  pressed,
  keepFocus,
  children,
}: {
  label: string;
  shortcut?: string;
  onClick: () => void;
  disabled?: boolean;
  pressed?: boolean;
  /** Clicking leaves keyboard focus where it was (a toggle for a field it closes). */
  keepFocus?: boolean;
  children: ReactNode;
}) {
  return (
    <Tip label={label} shortcut={shortcut}>
      <button
        type="button"
        aria-label={label}
        aria-pressed={pressed}
        disabled={disabled}
        onClick={onClick}
        onMouseDown={keepFocus ? (event) => event.preventDefault() : undefined}
        className={cn(iconButton, "aria-pressed:bg-foreground/[0.07] aria-pressed:text-foreground")}
      >
        {children}
      </button>
    </Tip>
  );
}
