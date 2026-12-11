import * as React from "react";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp } from "lucide-react";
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
  "↓": { label: "Down arrow", icon: ArrowDown },
};

/**
 * A shortcut written as space-separated keys ("Ctrl Shift Z"), one keycap each. A bare "or"
 * between keys ("I or Esc") offers either, as plain text rather than a keycap.
 *
 * `plain` writes it as muted text instead ("Ctrl+Shift+Z"), as desktop menus do: menus list many
 * shortcuts down one edge, where keycaps would read as a second column. Arrow keys keep their
 * drawn icons there too, for the same reason the keycap form draws them.
 */
function Shortcut({
  keys,
  className,
  variant = "keycaps",
}: {
  keys: string;
  className?: string;
  variant?: "keycaps" | "plain";
}) {
  if (variant === "plain") {
    const parts = keys.split(" ");
    return (
      <span
        data-slot="shortcut"
        // Always the same muted grey, on every row and when the row is highlighted: menus
        // brighten their items' children on focus, so the colour is forced here.
        className={cn("text-xs tracking-wide text-muted-foreground/80! tabular-nums", className)}
      >
        {parts.map((key, index) => {
          // Text stays in fragments under this span, not wrapped per token: a span boundary
          // eats a leading space ("Ctrl +" would announce as "Ctrl+").
          if (key === "or")
            return <React.Fragment key={index}>{index === 0 ? "or" : " or"}</React.Fragment>;
          // "Ctrl++" is hard to read: a plus or minus key gets a space instead of a joining "+".
          const separator =
            index === 0 || parts[index - 1] === "or"
              ? index === 0
                ? ""
                : " "
              : key === "+" || key === "−"
                ? " "
                : "+";
          const arrow = ARROWS[key];
          return arrow ? (
            <React.Fragment key={index}>
              {separator}
              <span role="img" aria-label={arrow.label}>
                <arrow.icon aria-hidden="true" className="inline-block size-3.5 align-[-2px]" />
              </span>
            </React.Fragment>
          ) : (
            <React.Fragment key={index}>
              {separator}
              {key}
            </React.Fragment>
          );
        })}
      </span>
    );
  }
  return (
    <KbdGroup className={className}>
      {keys.split(" ").map((key, index) => {
        if (key === "or") {
          return (
            <span key={index} className="text-[11px] opacity-70">
              or
            </span>
          );
        }
        const arrow = ARROWS[key];
        return arrow ? (
          <Kbd key={index} aria-label={arrow.label}>
            <arrow.icon aria-hidden="true" className="size-3" />
          </Kbd>
        ) : (
          <Kbd key={index}>{key}</Kbd>
        );
      })}
    </KbdGroup>
  );
}

export { Kbd, KbdGroup, Shortcut };
