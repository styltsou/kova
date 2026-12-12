import type { Dispatch, RefObject, SetStateAction } from "react";
import { Volume2, VolumeX } from "lucide-react";
import { Tip } from "@/components/ui/tooltip";
import { hoverAllowed } from "@/lib/hover";
import { cn } from "@/lib/utils";
import { BUTTON, CONTROL_ICON } from "@/features/viewer/video/constants";

export function VolumeControl({
  volume,
  muted,
  volumeOpen,
  setVolumeOpen,
  volumeTimer,
  toggleMuted,
  setVolumeTo,
}: {
  volume: number;
  muted: boolean;
  volumeOpen: boolean;
  setVolumeOpen: Dispatch<SetStateAction<boolean>>;
  volumeTimer: RefObject<number | undefined>;
  toggleMuted: () => void;
  setVolumeTo: (volume: number) => void;
}) {
  const silent = muted || volume === 0;
  const volumePercent = silent ? 0 : volume * 100;
  return (
    <div
      className="group/volume ml-1 flex items-center rounded-full transition-colors duration-150 ease-out focus-within:bg-foreground/10 hover:bg-foreground/10 motion-reduce:transition-none"
      onPointerEnter={(event) => {
        if (hoverAllowed() && event.pointerType !== "touch") setVolumeOpen(true);
      }}
      onPointerMove={(event) => {
        if (hoverAllowed() && event.pointerType !== "touch") setVolumeOpen(true);
      }}
      onPointerLeave={() => {
        if (volumeTimer.current === undefined) setVolumeOpen(false);
      }}
    >
      <Tip label={silent ? "Unmute" : "Mute"} shortcut="M" side="top">
        <button
          type="button"
          aria-label={silent ? "Unmute video" : "Mute video"}
          className={cn(BUTTON, "hover:bg-transparent")}
          onClick={(event) => {
            toggleMuted();
            event.currentTarget.blur();
          }}
        >
          {silent ? (
            <VolumeX className={CONTROL_ICON} aria-hidden="true" />
          ) : (
            <Volume2 className={CONTROL_ICON} aria-hidden="true" />
          )}
        </button>
      </Tip>
      <div
        data-testid="video-volume-slider"
        data-open={volumeOpen}
        className={cn(
          "relative h-8 overflow-hidden transition-[width,opacity] duration-150 ease-out group-focus-within/volume:w-20 group-focus-within/volume:opacity-100 motion-reduce:transition-none",
          volumeOpen ? "w-20 opacity-100" : "w-0 opacity-0",
        )}
      >
        <div className="pointer-events-none absolute top-1/2 right-2 left-1 h-1.5 -translate-y-1/2 overflow-hidden rounded-full bg-foreground/15">
          <span
            className="absolute inset-y-0 left-0 rounded-full bg-foreground"
            style={{ width: `${volumePercent}%` }}
          />
        </div>
        <input
          type="range"
          min={0}
          max={1}
          step={0.05}
          value={silent ? 0 : volume}
          onChange={(event) => setVolumeTo(Number(event.currentTarget.value))}
          onPointerUp={(event) => event.currentTarget.blur()}
          onKeyDown={(event) => event.currentTarget.blur()}
          className="absolute top-0 left-1 m-0 h-full w-[calc(100%_-_0.75rem)] cursor-pointer opacity-0"
          aria-label="Video volume"
          aria-valuetext={`${Math.round(volumePercent)}%`}
        />
      </div>
    </div>
  );
}
