import * as React from "react";
import { cn } from "cn";
import { Shortcut } from "@/components/ui/kbd";
import { GLASS } from "@/lib/glass";
import { hoverAllowed, onHoverReset } from "@/lib/hover";
import { Tooltip as TooltipPrimitive } from "radix-ui";

function TooltipProvider({
  delayDuration = 0,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Provider>) {
  return (
    <TooltipPrimitive.Provider
      data-slot="tooltip-provider"
      delayDuration={delayDuration}
      {...props}
    />
  );
}

function Tooltip({ ...props }: React.ComponentProps<typeof TooltipPrimitive.Root>) {
  return <TooltipPrimitive.Root data-slot="tooltip" {...props} />;
}

function TooltipTrigger({ ...props }: React.ComponentProps<typeof TooltipPrimitive.Trigger>) {
  return <TooltipPrimitive.Trigger data-slot="tooltip-trigger" {...props} />;
}

function TooltipContent({
  className,
  sideOffset = 8,
  collisionPadding = 8,
  children,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Content>) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Content
        data-slot="tooltip-content"
        sideOffset={sideOffset}
        collisionPadding={collisionPadding}
        className={cn(
          GLASS,
          "z-50 inline-flex w-fit max-w-xs origin-(--radix-tooltip-content-transform-origin) items-center gap-2 rounded-md px-2.5 py-1.5 text-xs select-none duration-150 ease-out data-[side=bottom]:slide-in-from-top-1 data-[side=left]:slide-in-from-right-1 data-[side=right]:slide-in-from-left-1 data-[side=top]:slide-in-from-bottom-1 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 data-instant:animate-none",
          className,
        )}
        {...props}
      >
        {children}
      </TooltipPrimitive.Content>
    </TooltipPrimitive.Portal>
  );
}

/**
 * Replacement for the native `title` attribute: wraps one element (which must accept a ref and
 * props, like a button) in a glass tooltip. With no `label` the child renders untouched.
 */
function Tip({
  label,
  shortcut,
  side = "bottom",
  align,
  children,
}: {
  label: React.ReactNode;
  shortcut?: string;
  side?: React.ComponentProps<typeof TooltipPrimitive.Content>["side"];
  align?: React.ComponentProps<typeof TooltipPrimitive.Content>["align"];
  children: React.ReactElement;
}) {
  const [open, setOpen] = React.useState(false);
  const trigger = React.useRef<HTMLButtonElement>(null);
  const pointerInside = React.useRef(false);
  const keyboardFocused = React.useCallback(
    () =>
      trigger.current === document.activeElement &&
      Boolean(trigger.current?.matches(":focus-visible")),
    [],
  );
  React.useEffect(
    () =>
      onHoverReset(() => {
        pointerInside.current = false;
        if (!keyboardFocused()) setOpen(false);
      }),
    [keyboardFocused],
  );
  if (label == null || label === "") return children;
  return (
    <Tooltip
      open={open}
      onOpenChange={(next) => {
        // A delayed Radix open may arrive after reset. Only a fresh hover or keyboard focus
        // may show it; returning to some other control must not revive the old tooltip.
        if (!next || (hoverAllowed() && pointerInside.current) || keyboardFocused()) setOpen(next);
      }}
    >
      <TooltipTrigger
        ref={trigger}
        asChild
        onPointerMove={(event) => {
          if (event.pointerType !== "touch") pointerInside.current = hoverAllowed();
        }}
        onPointerLeave={() => {
          pointerInside.current = false;
        }}
      >
        {children}
      </TooltipTrigger>
      <TooltipContent side={side} align={align}>
        {label}
        {shortcut ? <Shortcut keys={shortcut} className="-mr-1" /> : null}
      </TooltipContent>
    </Tooltip>
  );
}

export { Tip, Tooltip, TooltipContent, TooltipProvider, TooltipTrigger };
