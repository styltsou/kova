import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { AnimatePresence, useReducedMotion } from "motion/react";
import * as m from "motion/react-m";
import { GLASS } from "@/lib/glass";
import { EASE_OUT } from "@/lib/motion/motion";
import { cn } from "@/lib/utils";
import { hoverAllowed, onHoverReset } from "@/lib/hover";
import { EXIT } from "@/features/viewer/video/constants";
import { clamp, formatTime } from "@/features/viewer/video/format";
import type { SeekFeedback } from "@/features/viewer/video/use-video-playback";

export function SeekBar({
  duration,
  currentTime,
  buffered,
  seekTo,
  startScrub,
  seekFeedback = null,
}: {
  duration: number;
  currentTime: number;
  buffered: number;
  seekTo: (seconds: number) => void;
  startScrub: () => void;
  seekFeedback?: SeekFeedback | null;
}) {
  const [hover, setHover] = useState<{ seconds: number; percent: number } | null>(null);
  useEffect(() => onHoverReset(() => setHover(null)), []);
  const progress = duration > 0 ? (currentTime / duration) * 100 : 0;
  const bufferedPercent = duration > 0 ? (buffered / duration) * 100 : 0;

  return (
    <div className="group/progress relative flex h-4 min-w-0 items-center">
      {hover ? (
        <div
          aria-hidden="true"
          data-testid="video-hover-time"
          className={cn(
            GLASS,
            "pointer-events-none absolute bottom-full z-40 mb-2 -translate-x-1/2 rounded-md px-2 py-1 text-xs font-medium tabular-nums",
          )}
          style={{ left: `${clamp(hover.percent, 0, 100)}%` }}
        >
          {formatTime(hover.seconds)}
        </div>
      ) : null}
      <div className="pointer-events-none absolute inset-x-0 h-0.75 overflow-hidden rounded-full bg-foreground/15 transition-[height] duration-150 ease-out group-focus-within/progress:h-1.25 group-hover/progress:h-1.25 motion-reduce:transition-none">
        <span
          data-testid="video-buffered"
          className="absolute inset-y-0 left-0 bg-foreground/25"
          style={{ width: `${clamp(bufferedPercent, 0, 100)}%` }}
        />
        <span
          className="absolute inset-y-0 left-0 bg-foreground"
          style={{ width: `${clamp(progress, 0, 100)}%` }}
        />
      </div>
      <span
        className={cn(
          "pointer-events-none absolute size-2.5 -translate-x-1/2 rounded-full bg-foreground opacity-0 shadow transition-opacity duration-150 ease-out",
          // The seek count takes the playhead's place while it shows.
          !seekFeedback &&
            "group-focus-within/progress:opacity-100 group-hover/progress:opacity-100",
        )}
        style={{ left: `${clamp(progress, 0, 100)}%` }}
      />
      <SeekCount feedback={seekFeedback} progress={progress} />
      <input
        type="range"
        min={0}
        max={Math.max(duration, 0.01)}
        step="any"
        value={Math.min(currentTime, duration || 0.01)}
        disabled={duration <= 0}
        onChange={(event) => seekTo(Number(event.currentTarget.value))}
        onPointerDown={(event) => {
          if (event.button === 0) startScrub();
        }}
        onPointerMove={(event) => {
          if (!hoverAllowed() || event.pointerType === "touch" || duration <= 0) return;
          const bounds = event.currentTarget.getBoundingClientRect();
          const percent = clamp(((event.clientX - bounds.left) / bounds.width) * 100, 0, 100);
          setHover({ seconds: (percent / 100) * duration, percent });
        }}
        onPointerLeave={() => setHover(null)}
        onPointerUp={(event) => event.currentTarget.blur()}
        onKeyDown={(event) => event.currentTarget.blur()}
        className="absolute inset-0 m-0 size-full cursor-pointer opacity-0"
        aria-label="Video progress"
        aria-valuetext={`${formatTime(currentTime)} of ${formatTime(duration)}`}
      />
    </div>
  );
}

/**
 * A key seek turns the playhead into a small pill with the seconds moved so far: +5, +10, −5.
 * Near either end it stays inside the track rather than spilling past the bar's corners.
 */
function SeekCount({ feedback, progress }: { feedback: SeekFeedback | null; progress: number }) {
  const reduceMotion = useReducedMotion();
  const pill = useRef<HTMLSpanElement>(null);
  const [half, setHalf] = useState(0);
  const label = feedback
    ? `${feedback.direction === "back" ? "\u2212" : "+"}${feedback.seconds}`
    : null;
  useLayoutEffect(() => {
    if (label && pill.current) setHalf(pill.current.offsetWidth / 2);
  }, [label]);

  return (
    <AnimatePresence initial={false}>
      {feedback ? (
        <m.span
          ref={pill}
          key={feedback.direction}
          data-testid="video-seek-feedback"
          aria-hidden="true"
          initial={reduceMotion ? false : { opacity: 0, scale: 0.5 }}
          animate={{
            opacity: 1,
            scale: 1,
            transition: reduceMotion ? { duration: 0 } : { duration: 0.125, ease: EASE_OUT },
          }}
          exit={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.5, transition: EXIT }}
          className="pointer-events-none absolute top-1/2 flex h-5 min-w-5 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-foreground px-1.5 text-[11px] leading-none font-semibold text-background tabular-nums shadow"
          style={{
            left: `clamp(${half}px, ${clamp(progress, 0, 100)}%, calc(100% - ${half}px))`,
          }}
        >
          {label}
        </m.span>
      ) : null}
    </AnimatePresence>
  );
}
