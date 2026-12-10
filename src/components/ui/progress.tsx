import * as React from "react";
import { cn } from "cn";
import { Progress as ProgressPrimitive } from "radix-ui";

/** A thin bar. `value` is 0–100; leave it out (null) when the total is not known yet. */
function Progress({
  className,
  value,
  ...props
}: React.ComponentProps<typeof ProgressPrimitive.Root>) {
  const shown = typeof value === "number" ? Math.min(100, Math.max(0, value)) : null;
  return (
    <ProgressPrimitive.Root
      data-slot="progress"
      value={value}
      className={cn(
        "relative h-1.5 w-full overflow-hidden rounded-full bg-foreground/[0.08]",
        className,
      )}
      {...props}
    >
      <ProgressPrimitive.Indicator
        data-slot="progress-indicator"
        className={cn(
          "h-full rounded-full bg-kova-accent",
          shown !== null
            ? "w-full transition-transform duration-500 ease-out"
            : "w-1/3 animate-pulse",
        )}
        style={shown !== null ? { transform: `translateX(-${100 - shown}%)` } : undefined}
      />
    </ProgressPrimitive.Root>
  );
}

export { Progress };
