import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  SkipBack,
  SkipForward,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { Tip } from "@/components/ui/tooltip";
import { IslandButton, NavButton } from "@/features/viewer/controls/buttons";
import { ZOOM_STEP, formatZoom } from "@/features/viewer/transform";
import { FLOATING_GLASS, FLOATING_GLASS_HOVER } from "@/lib/glass";
import { cn } from "@/lib/utils";

/**
 * How far the controls on the right move left while the info card is open. Keep in sync
 * with InfoPanel: w-80 plus its 0.75rem inset.
 */
const INFO_SHIFT = "-translate-x-[20.75rem]";

/** Keep the controls mounted so their fade can reverse without replaying the tile entrance. */
export function ViewerControls({
  editing,
  available,
  isVideo,
  infoOpen,
  ghostChrome,
  backToGrid,
  decoded,
  scale,
  zoomBy,
  resetFit,
  index,
  count,
  step,
}: {
  editing: boolean;
  available: boolean;
  isVideo: boolean;
  infoOpen: boolean;
  ghostChrome: string;
  backToGrid: () => void;
  decoded: boolean;
  scale: number;
  zoomBy: (factor: number) => void;
  resetFit: () => void;
  index: number;
  count: number;
  step: (delta: number) => void;
}) {
  return (
    <div
      inert={editing}
      aria-hidden={editing}
      className={cn(
        "transition-opacity ease-[var(--ease-out)] motion-reduce:transition-none",
        editing ? "opacity-0 duration-100" : "opacity-100 duration-[160ms]",
      )}
    >
      {/* Escape closes the info panel first, so it only means "back" once the panel is shut. */}
      <Tip label="Back to grid" shortcut={infoOpen ? undefined : "Esc"} side="right">
        <button
          type="button"
          aria-label="Back to grid"
          onClick={backToGrid}
          onDoubleClick={(event) => event.stopPropagation()}
          onPointerDown={(event) => event.stopPropagation()}
          className={cn(
            FLOATING_GLASS,
            "absolute top-3 left-3 inline-flex size-9 items-center justify-center rounded-full text-foreground outline-none transition-colors",
            FLOATING_GLASS_HOVER,
            "focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-4",
            ghostChrome,
            "transition-[opacity,background-color]",
          )}
        >
          <ArrowLeft />
        </button>
      </Tip>
      {available && !isVideo ? (
        <div
          role="group"
          aria-label="Zoom"
          onPointerDown={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
          className={cn(
            FLOATING_GLASS,
            "absolute top-3 right-3 flex items-center rounded-full p-1 text-foreground",
            infoOpen ? INFO_SHIFT : "translate-x-0",
            ghostChrome,
            "transition-[opacity,translate]",
          )}
        >
          <IslandButton
            label="Zoom out"
            shortcut="-"
            onClick={() => zoomBy(1 / ZOOM_STEP)}
            disabled={!decoded}
          >
            <ZoomOut />
          </IslandButton>
          <Tip label="Fit to window" shortcut="0">
            <button
              type="button"
              aria-label={`Fit to window, zoom ${formatZoom(scale)}`}
              disabled={!decoded}
              onClick={resetFit}
              className="h-7 w-12 rounded-full text-center text-xs font-medium tabular-nums outline-none transition-colors hover:bg-foreground/10 focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40"
            >
              {formatZoom(scale)}
            </button>
          </Tip>
          <IslandButton
            label="Zoom in"
            shortcut="+"
            onClick={() => zoomBy(ZOOM_STEP)}
            disabled={!decoded}
          >
            <ZoomIn />
          </IslandButton>
        </div>
      ) : null}
      {available && index > 0 ? (
        <NavButton
          side="left"
          label={isVideo ? "Previous file" : "Previous image"}
          shortcut={isVideo ? "PgUp" : undefined}
          onClick={() => step(-1)}
          className={ghostChrome}
        >
          {isVideo ? <SkipBack /> : <ChevronLeft />}
        </NavButton>
      ) : null}
      {available && index < count - 1 ? (
        <NavButton
          side="right"
          label={isVideo ? "Next file" : "Next image"}
          shortcut={isVideo ? "PgDn" : undefined}
          onClick={() => step(1)}
          className={cn(
            ghostChrome,
            infoOpen && INFO_SHIFT,
            "transition-[opacity,translate,background-color]",
          )}
        >
          {isVideo ? <SkipForward /> : <ChevronRight />}
        </NavButton>
      ) : null}
    </div>
  );
}
