"use client";

import * as React from "react";
import { X } from "lucide-react";
import { cn } from "cn";
import { Dialog as DialogPrimitive } from "radix-ui";
import { ModalMarker } from "@/components/shared/modal-marker";
import { keepOpenOnTitleBar } from "@/lib/modal-title-bar";

const Dialog = DialogPrimitive.Root;

function DialogContent({
  className,
  children,
  showCloseButton = true,
  closeLabel = "Close settings",
  instant = false,
  overlay = "scrim",
  onPointerDownOutside,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  showCloseButton?: boolean;
  closeLabel?: string;
  /** Appear in one frame, for dialogs reached from the keyboard and opened repeatedly. */
  instant?: boolean;
  /**
   * `scrim` dims and blurs the window. `clear` is invisible: it only blocks clicks on the app,
   * and the dialog opens like a plain window. Either way the title bar stays uncovered.
   */
  overlay?: "scrim" | "clear";
}) {
  const clear = overlay === "clear";
  return (
    <DialogPrimitive.Portal>
      {/* The content is nested *inside* the overlay on purpose. WebKitGTK samples the whole
          composited page for `backdrop-filter`, including later siblings, so a sibling dialog's
          white surface was blurred outward into a glow. A descendant is excluded from the
          backdrop, which keeps the blur on the page and the dialog crisp. */}
      <DialogPrimitive.Overlay
        data-slot="dialog-overlay"
        className={cn(
          "fixed inset-x-0 top-(--titlebar-height) bottom-0 z-50",
          !clear && "bg-black/20 backdrop-blur-lg dark:bg-black/50",
          instant || clear
            ? ""
            : "data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0 duration-200 ease-out motion-reduce:animate-none",
        )}
      >
        <ModalMarker />
        <DialogPrimitive.Content
          data-slot="dialog-content"
          onPointerDownOutside={(event) => {
            onPointerDownOutside?.(event);
            keepOpenOnTitleBar(event);
          }}
          className={cn(
            // Centred in the area below the title bar, which the overlay leaves uncovered.
            // The surface is the app canvas itself, lifted by the scrim, ring and shadow rather
            // than by a lighter fill. `popover` reads as a foreign card, especially in dark mode.
            "fixed top-[calc(50%+var(--titlebar-height)/2)] left-1/2 z-50 w-[min(90vw,26rem)] -translate-x-1/2 -translate-y-1/2 rounded-lg bg-background text-foreground ring-1 ring-foreground/10 shadow-[0_18px_50px_-12px_rgb(0_0_0/0.35)] outline-none",
            !instant &&
              !clear &&
              "data-open:animate-in data-open:zoom-in-95 data-closed:animate-out data-closed:zoom-out-95 duration-200 ease-out motion-reduce:animate-none",
            className,
          )}
          {...props}
        >
          {children}
          {showCloseButton ? (
            <DialogPrimitive.Close
              aria-label={closeLabel}
              className="absolute top-2.5 right-2.5 inline-flex size-7 items-center justify-center rounded-md text-muted-foreground outline-none transition-colors hover:bg-foreground/[0.07] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 [&_svg]:size-4"
            >
              <X />
            </DialogPrimitive.Close>
          ) : null}
        </DialogPrimitive.Content>
      </DialogPrimitive.Overlay>
    </DialogPrimitive.Portal>
  );
}

function DialogTitle({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn("text-[13px] leading-5 font-semibold", className)}
      {...props}
    />
  );
}

function DialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn("text-[11px] leading-4 text-muted-foreground", className)}
      {...props}
    />
  );
}

export { Dialog, DialogContent, DialogDescription, DialogTitle };
