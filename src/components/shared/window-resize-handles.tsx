import { getCurrentWindow } from "@tauri-apps/api/window";
import { isTauri } from "@tauri-apps/api/core";

type ResizeDirection = Parameters<ReturnType<typeof getCurrentWindow>["startResizeDragging"]>[0];

const EDGES: { direction: ResizeDirection; className: string }[] = [
  { direction: "North", className: "inset-x-3 top-0 h-[5px] cursor-n-resize" },
  { direction: "South", className: "inset-x-3 bottom-0 h-[5px] cursor-s-resize" },
  { direction: "East", className: "inset-y-3 right-0 w-[5px] cursor-e-resize" },
  { direction: "West", className: "inset-y-3 left-0 w-[5px] cursor-w-resize" },
  { direction: "NorthEast", className: "right-0 top-0 size-3 cursor-ne-resize" },
  { direction: "NorthWest", className: "left-0 top-0 size-3 cursor-nw-resize" },
  { direction: "SouthEast", className: "right-0 bottom-0 size-3 cursor-se-resize" },
  { direction: "SouthWest", className: "left-0 bottom-0 size-3 cursor-sw-resize" },
];

/** A frameless window has no native edges; these hit areas hand resizing back to the OS. */
export function WindowResizeHandles({ enabled }: { enabled: boolean }) {
  if (!enabled || !isTauri()) return null;

  return (
    <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-[10000]">
      {EDGES.map(({ direction, className }) => (
        <div
          key={direction}
          data-resize-direction={direction}
          className={`pointer-events-auto absolute touch-none select-none ${className}`}
          onMouseDown={(event) => {
            if (event.button !== 0) return;
            event.preventDefault();
            event.stopPropagation();
            void getCurrentWindow()
              .startResizeDragging(direction)
              .catch((error: unknown) => console.warn("Could not start window resize:", error));
          }}
        />
      ))}
    </div>
  );
}
