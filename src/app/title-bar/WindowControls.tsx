import { Maximize2, Minus, Square, X } from "lucide-react";
import { Tip } from "@/components/ui/tooltip";
import { iconButton } from "@/components/shared/title-bar-button";
import {
  closeWindow,
  inNativeShell,
  minimizeWindow,
  toggleMaximizeWindow,
} from "@/lib/tauri/window";
import { cn } from "@/lib/utils";

/** Minimize, maximize/restore and close; only in the native window. */
export function WindowControls({ maximized }: { maximized: boolean }) {
  if (!inNativeShell()) return null;

  return (
    <div data-window-controls className="ml-1 flex items-center gap-0.5 border-l border-border/60 pl-1.5">
      <Tip label="Minimize">
        <button
          type="button"
          aria-label="Minimize"
          onClick={() => void minimizeWindow()}
          className={iconButton}
        >
          <Minus />
        </button>
      </Tip>
      <Tip label={maximized ? "Restore" : "Maximize"}>
        <button
          type="button"
          aria-label={maximized ? "Restore" : "Maximize"}
          onClick={() => void toggleMaximizeWindow()}
          className={iconButton}
        >
          {maximized ? <Square className="size-3!" /> : <Maximize2 className="size-3.5!" />}
        </button>
      </Tip>
      <Tip label="Close" align="end">
        <button
          type="button"
          aria-label="Close"
          onClick={() => void closeWindow()}
          className={cn(iconButton, "hover:bg-destructive hover:text-white")}
        >
          <X />
        </button>
      </Tip>
    </div>
  );
}
