import * as React from "react";
import { cn } from "cn";
import { Shortcut } from "@/components/ui/kbd";
import { GLASS } from "@/lib/glass";
import { hoverAllowed, onHoverReset } from "@/lib/hover";
import { Tooltip as TooltipPrimitive, Slot } from "radix-ui";
import { CursorTooltipProvider, useCursorTooltip } from "@/components/shared/cursor-tooltip";

function TooltipProvider({
  delayDuration = 0,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Provider>) {
  return (
    <CursorTooltipProvider delay={delayDuration} skipDelay={props.skipDelayDuration ?? 300}>
      <TooltipPrimitive.Provider
        data-slot="tooltip-provider"
        delayDuration={delayDuration}
        {...props}
      />
    </CursorTooltipProvider>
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
          "z-50 inline-flex w-fit max-w-xs origin-(--radix-tooltip-content-transform-origin) items-center gap-2 rounded-md px-2.5 py-1.5 text-xs select-none duration-150 ease-out data-[side=bottom]:slide-in-from-top-1 data-[side=left]:slide-in-from-right-1 data-[side=right]:slide-in-from-left-1 data-[side=top]:slide-in-from-bottom-1 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 data-[state=instant-open]:animate-none",
          className,
        )}
        {...props}
      >
        {children}
      </TooltipPrimitive.Content>
    </TooltipPrimitive.Portal>
  );
}

interface TipProps {
  label: React.ReactNode;
  shortcut?: string;
  side?: React.ComponentProps<typeof TooltipPrimitive.Content>["side"];
  align?: React.ComponentProps<typeof TooltipPrimitive.Content>["align"];
  followCursor?: boolean;
  children: React.ReactElement;
}

/** Pointer labels share a persistent surface; keyboard focus uses the accessible Radix tip. */
function CursorTip(props: TipProps) {
  const cursor = useCursorTooltip();
  const trigger = React.useRef<HTMLElement>(null);
  React.useEffect(() => {
    const owner = trigger.current;
    return () => {
      if (owner) cursor?.dismiss(owner);
    };
  }, [cursor]);
  return (
    <AnchoredTip {...props} keyboardOnly>
      <Slot.Root
        ref={trigger}
        onPointerMove={(event: React.PointerEvent<HTMLElement>) => {
          if (event.pointerType === "touch" || event.buttons !== 0) {
            cursor?.dismiss();
            return;
          }
          cursor?.enter({
            owner: event.currentTarget,
            label: props.label,
            x: event.clientX,
            y: event.clientY,
          });
          event.preventDefault();
        }}
        onPointerLeave={(event: React.PointerEvent<HTMLElement>) =>
          cursor?.leave(event.currentTarget)
        }
        onFocus={() => cursor?.dismiss()}
      >
        {props.children}
      </Slot.Root>
    </AnchoredTip>
  );
}

function Tip(props: TipProps) {
  if (props.label == null || props.label === "") return props.children;
  return props.followCursor ? <CursorTip {...props} /> : <AnchoredTip {...props} />;
}

function AnchoredTip({
  label,
  shortcut,
  side = "bottom",
  align,
  children,
  keyboardOnly = false,
}: TipProps & { keyboardOnly?: boolean }) {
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
  return (
    <Tooltip
      open={open}
      onOpenChange={(next) => {
        if (
          !next ||
          (!keyboardOnly && hoverAllowed() && pointerInside.current) ||
          keyboardFocused()
        )
          setOpen(next);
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
      <TooltipContent
        side={side}
        align={align}
        style={keyboardOnly ? { animation: "none" } : undefined}
      >
        {label}
        {shortcut ? <Shortcut keys={shortcut} className="-mr-1" /> : null}
      </TooltipContent>
    </Tooltip>
  );
}

export { Tip, Tooltip, TooltipContent, TooltipProvider, TooltipTrigger };
