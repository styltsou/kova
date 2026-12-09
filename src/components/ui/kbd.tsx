import * as React from "react";
import { ArrowLeft, ArrowRight, ArrowUp } from "lucide-react";
import { cn } from "cn";

function Kbd({
  className,
  size = "default",
  ...props
}: React.ComponentProps<"kbd"> & { size?: "default" | "lg" }) {
  return (
    <kbd
      data-slot="kbd"
      data-size={size}
      className={cn(
        "pointer-events-none inline-flex h-5 w-fit min-w-5 items-center justify-center gap-1 rounded-sm bg-foreground/[0.08] px-1 font-sans text-[11px] font-medium text-foreground/70 ring-1 ring-transparent ring-inset select-none dark:bg-foreground/[0.12] dark:text-foreground/80 dark:ring-foreground/[0.04]",
        size === "lg" && "h-6 min-w-6 rounded-md px-1.5 text-xs",
        className,
      )}
      {...props}
    />
  );
}

function KbdGroup({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="kbd-group"
      className={cn("inline-flex items-center gap-1", className)}
      {...props}
    />
  );
}

/** Arrow keys are drawn as icons: the font's own arrow characters come out thin and small. */
const ARROWS: Record<string, { label: string; icon: typeof ArrowUp }> = {
  "←": { label: "Left arrow", icon: ArrowLeft },
  "→": { label: "Right arrow", icon: ArrowRight },
  "↑": { label: "Up arrow", icon: ArrowUp },
};

/**
 * A shortcut written as space-separated keys ("Ctrl Shift Z"), one keycap each. A bare "or"
 * between keys ("I or Esc") offers either, as plain text rather than a keycap.
 */
function Shortcut({ keys, className }: { keys: string; className?: string }) {
  return (
    <KbdGroup className={className}>
      {keys.split(" ").map((key) => {
        if (key === "or") {
          return (
            <span key="or" className="text-[11px] opacity-70">
              or
            </span>
          );
        }
        const arrow = ARROWS[key];
        return arrow ? (
          <Kbd key={key} aria-label={arrow.label}>
            <arrow.icon aria-hidden="true" className="size-3" />
          </Kbd>
        ) : (
          <Kbd key={key}>{key}</Kbd>
        );
      })}
    </KbdGroup>
  );
}

export { Kbd, KbdGroup, Shortcut };
