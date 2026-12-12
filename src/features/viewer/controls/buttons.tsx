import type { ReactNode } from "react";
import { Tip } from "@/components/ui/tooltip";
import { FLOATING_GLASS, FLOATING_GLASS_HOVER } from "@/lib/glass";
import { cn } from "@/lib/utils";

/** A round button inside the zoom island. */
export function IslandButton({
  label,
  shortcut,
  onClick,
  disabled,
  children,
}: {
  label: string;
  shortcut?: string;
  onClick: () => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <Tip label={label} shortcut={shortcut}>
      <button
        type="button"
        aria-label={label}
        disabled={disabled}
        onClick={onClick}
        className={cn(
          "inline-flex size-7 items-center justify-center rounded-full text-foreground/70 outline-none transition-colors",
          "hover:bg-foreground/10 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40",
          "[&_svg]:size-4",
        )}
      >
        {children}
      </button>
    </Tip>
  );
}

export function NavButton({
  side,
  label,
  onClick,
  className,
  children,
  shortcut,
}: {
  side: "left" | "right";
  label: string;
  onClick: () => void;
  className?: string;
  children: ReactNode;
  shortcut?: string;
}) {
  return (
    <Tip label={label} shortcut={shortcut} side={side === "left" ? "right" : "left"}>
      <button
        type="button"
        aria-label={label}
        onClick={onClick}
        onDoubleClick={(event) => event.stopPropagation()}
        onPointerDown={(event) => event.stopPropagation()}
        className={cn(
          FLOATING_GLASS,
          "absolute top-1/2 z-20 inline-flex size-10 -translate-y-1/2 items-center justify-center rounded-full text-foreground outline-none transition-colors",
          FLOATING_GLASS_HOVER,
          "focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-5",
          side === "left" ? "left-3" : "right-3",
          className,
        )}
      >
        {children}
      </button>
    </Tip>
  );
}
