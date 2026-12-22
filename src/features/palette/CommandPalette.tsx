import { useRef } from "react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { ModalMarker } from "@/components/shared/modal-marker";
import { PaletteBody } from "@/features/palette/PaletteBody";
import { usePaletteStore } from "@/features/palette/palette-store";
import type { CommandPaletteProps } from "@/features/palette/types";
import { keepOpenOnTitleBar } from "@/lib/modal-title-bar";

/** Ctrl+K: folders and photos on one tab, app actions on the other. */
export function CommandPalette(props: CommandPaletteProps) {
  const open = usePaletteStore((state) => state.open);
  const setOpen = usePaletteStore((state) => state.setOpen);

  /** The command just run put the keyboard somewhere itself; closing must not take it back. */
  const keepFocus = useRef(false);
  /** Escape backs out of the current step or picker before closing the palette. */
  const escapeHandler = useRef<() => boolean>(() => false);

  // No open or close animation: it is a keyboard surface, used constantly.
  return (
    <DialogPrimitive.Root open={open} onOpenChange={setOpen}>
      <DialogPrimitive.Portal>
        {/* Content sits inside the overlay: WebKitGTK would blur a sibling into it. The overlay
            leaves the title bar uncovered, like every modal's. */}
        <DialogPrimitive.Overlay className="fixed inset-x-0 top-(--titlebar-height) bottom-0 z-50 bg-background/55 backdrop-blur-lg">
          <ModalMarker />
          <DialogPrimitive.Content
            onPointerDownOutside={keepOpenOnTitleBar}
            aria-describedby={undefined}
            onEscapeKeyDown={(event) => {
              if (escapeHandler.current()) event.preventDefault();
            }}
            onCloseAutoFocus={(event) => {
              if (keepFocus.current) event.preventDefault();
              keepFocus.current = false;
            }}
            className="fixed top-[8vh] left-1/2 z-50 w-[min(42rem,calc(100%-2rem))] -translate-x-1/2 outline-none"
          >
            <PaletteBody
              {...props}
              close={() => setOpen(false)}
              holdFocus={() => {
                keepFocus.current = true;
              }}
              onEscape={(handler) => {
                escapeHandler.current = handler;
              }}
            />
          </DialogPrimitive.Content>
        </DialogPrimitive.Overlay>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
