import { useState } from "react";
import { Maximize, Minimize, Pause, Play, RotateCcw } from "lucide-react";
import { Tip } from "@/components/ui/tooltip";
import { DOCKED_GLASS, FLOATING_GLASS } from "@/lib/glass";
import { cn } from "@/lib/utils";
import { BUTTON, CONTROL_ICON } from "@/features/viewer/video/constants";
import { formatTime } from "@/features/viewer/video/format";
import { SeekBar } from "@/features/viewer/video/SeekBar";
import { VolumeControl } from "@/features/viewer/video/VolumeControl";
import type { VideoPlayback } from "@/features/viewer/video/use-video-playback";
import type { useVideoControls } from "@/features/viewer/video/use-video-controls";

export function VideoControls({
  playback,
  interaction,
  controls,
  infoOpen,
  hasRail,
}: {
  playback: VideoPlayback;
  interaction: ReturnType<typeof useVideoControls>;
  controls: boolean;
  infoOpen: boolean;
  hasRail: boolean;
}) {
  const { playing, ended, duration, currentTime, togglePlayback } = playback;
  const { fullscreen, toggleFullscreen, events } = interaction;
  const [showRemaining, setShowRemaining] = useState(false);
  const floatingBar = hasRail && !fullscreen;
  const playLabel = ended ? "Replay" : playing ? "Pause" : "Play";
  const PlayIcon = ended ? RotateCcw : playing ? Pause : Play;

  return (
    <div
      data-testid="video-controls-area"
      className={cn(
        "pointer-events-none absolute inset-0 transition-[margin-right] duration-200 ease-[var(--ease-out)] motion-reduce:transition-none",
        !fullscreen && infoOpen && "mr-[min(20.75rem,100%)]",
      )}
    >
      <div
        data-testid="video-controls"
        data-visible={controls}
        inert={!controls}
        {...events}
        className={cn(
          "absolute z-30 flex flex-col px-3 py-1 text-foreground",
          floatingBar
            ? [FLOATING_GLASS, "inset-x-3 bottom-0 mx-auto max-w-3xl rounded-xl"]
            : [DOCKED_GLASS, "inset-x-0 bottom-0 rounded-t-xl"],
          // On narrower screens the rail's 24 px reveal area can reach the time and volume.
          fullscreen && hasRail && "max-[80rem]:pb-6",
          "transition-opacity duration-[125ms] ease-[var(--ease-out)] motion-reduce:transition-none",
          controls ? "pointer-events-auto opacity-100" : "pointer-events-none opacity-0",
        )}
      >
        <SeekBar
          duration={duration}
          currentTime={currentTime}
          buffered={playback.buffered}
          seekTo={playback.seekTo}
          startScrub={playback.startScrub}
          seekFeedback={playback.seekFeedback}
        />
        <div className="flex min-w-0 items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-0.5">
            <Tip label={playLabel} shortcut="K" side="top">
              <button
                type="button"
                aria-label={`${playLabel} video`}
                data-testid="video-toggle"
                className={cn(
                  BUTTON,
                  "bg-foreground/10 text-foreground hover:bg-foreground/15 active:bg-foreground/20",
                )}
                onClick={togglePlayback}
              >
                <PlayIcon
                  className={cn(
                    // Filled transport glyphs need less area than outlined controls.
                    ended ? CONTROL_ICON : "size-4 fill-current stroke-0",
                    !playing && !ended && "ml-0.5",
                  )}
                  aria-hidden="true"
                />
              </button>
            </Tip>
            <VolumeControl
              volume={playback.volume}
              muted={playback.muted}
              volumeOpen={playback.volumeOpen}
              setVolumeOpen={playback.setVolumeOpen}
              volumeTimer={playback.volumeTimer}
              toggleMuted={playback.toggleMuted}
              setVolumeTo={playback.setVolumeTo}
            />
            <Tip label={showRemaining ? "Show elapsed" : "Show remaining"} side="top">
              <button
                type="button"
                data-testid="video-time"
                disabled={duration <= 0}
                aria-label={showRemaining ? "Show elapsed time" : "Show remaining time"}
                onClick={() => setShowRemaining((value) => !value)}
                className="inline-flex h-8 shrink-0 cursor-pointer items-center rounded-full px-2 text-xs font-medium text-foreground/80 tabular-nums outline-none transition-colors duration-150 ease-out hover:bg-foreground/10 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:hover:bg-transparent motion-reduce:transition-none"
              >
                {showRemaining
                  ? `-${formatTime(Math.max(0, duration - currentTime))}`
                  : formatTime(currentTime)}
                {` / ${formatTime(duration)}`}
              </button>
            </Tip>
          </div>
          <Tip label={fullscreen ? "Exit full screen" : "Full screen"} shortcut="F" side="top">
            <button
              type="button"
              aria-label={fullscreen ? "Exit full screen" : "Full screen"}
              className={BUTTON}
              onClick={toggleFullscreen}
            >
              {fullscreen ? (
                <Minimize className={cn(CONTROL_ICON, "size-4.5")} aria-hidden="true" />
              ) : (
                <Maximize className={cn(CONTROL_ICON, "size-4.5")} aria-hidden="true" />
              )}
            </button>
          </Tip>
        </div>
      </div>
    </div>
  );
}
