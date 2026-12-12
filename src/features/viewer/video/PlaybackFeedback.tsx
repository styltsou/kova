import { ChevronsLeft, ChevronsRight, LoaderCircle, Pause, Play, RotateCcw } from "lucide-react";
import { AnimatePresence, useReducedMotion } from "motion/react";
import * as m from "motion/react-m";
import { FLOATING_GLASS } from "@/lib/glass";
import { EASE_OUT } from "@/lib/motion/motion";
import { cn } from "@/lib/utils";
import { ENTER, EXIT } from "@/features/viewer/video/constants";
import { stopPlayerEvent } from "@/features/viewer/video/use-video-controls";
import type { VideoPlayback } from "@/features/viewer/video/use-video-playback";

export function PlaybackFeedback({
  playback,
  controls,
}: {
  playback: VideoPlayback;
  controls: boolean;
}) {
  const reduceMotion = useReducedMotion();
  const { playing, ended, waiting, seekFeedback, togglePlayback } = playback;
  const playLabel = ended ? "Replay" : playing ? "Pause" : "Play";
  const PlayIcon = ended ? RotateCcw : playing ? Pause : Play;

  return (
    <>
      {/* Click anywhere on the picture to play or pause. */}
      <button
        type="button"
        aria-label={`${playLabel} video`}
        onClick={togglePlayback}
        onPointerDown={stopPlayerEvent}
        onDoubleClick={stopPlayerEvent}
        className="absolute inset-0 z-10 cursor-pointer outline-none"
      >
        <span className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2">
          <AnimatePresence initial={false}>
            {!playing && controls ? (
              <m.span
                key="idle"
                data-testid="video-center-play"
                initial={reduceMotion ? false : { opacity: 0, scale: 0.92 }}
                animate={{
                  opacity: 1,
                  scale: 1,
                  transition: reduceMotion ? { duration: 0 } : ENTER,
                }}
                exit={reduceMotion ? undefined : { opacity: 0, scale: 0.94, transition: EXIT }}
                className={cn(
                  FLOATING_GLASS,
                  "flex size-16 items-center justify-center rounded-full text-foreground",
                )}
              >
                <PlayIcon
                  aria-hidden="true"
                  className={cn("size-7", !ended && "fill-current", !ended && "ml-1")}
                />
              </m.span>
            ) : null}
          </AnimatePresence>
        </span>
      </button>
      {waiting && playing ? (
        <div
          data-testid="video-spinner"
          className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center"
        >
          <LoaderCircle aria-hidden="true" className="size-10 animate-spin stroke-[1.5]" />
        </div>
      ) : null}
      <AnimatePresence initial={false}>
        {seekFeedback ? (
          <m.div
            key={seekFeedback.direction}
            data-testid="video-seek-feedback"
            aria-hidden="true"
            initial={reduceMotion ? false : { opacity: 0, scale: 0.93 }}
            animate={{
              opacity: 1,
              scale: 1,
              transition: reduceMotion ? { duration: 0 } : { duration: 0.125, ease: EASE_OUT },
            }}
            exit={{ opacity: 0, transition: EXIT }}
            className={cn(
              FLOATING_GLASS,
              "pointer-events-none absolute top-1/2 z-20 flex -translate-y-1/2 items-center gap-2 rounded-full px-5 py-3 text-foreground",
              seekFeedback.direction === "back" ? "left-[12%]" : "right-[12%]",
            )}
          >
            {seekFeedback.direction === "back" ? (
              <ChevronsLeft className="size-7" />
            ) : (
              <ChevronsRight className="size-7" />
            )}
            <span className="text-xs font-medium tabular-nums">{seekFeedback.seconds}s</span>
          </m.div>
        ) : null}
      </AnimatePresence>
    </>
  );
}
