import { useEffect, useState } from "react";
import { GLASS } from "@/lib/glass";
import { cn } from "@/lib/utils";
import { hoverAllowed, onHoverReset } from "@/lib/hover";
import { clamp, formatTime } from "@/features/viewer/video/format";

export function SeekBar({
  duration,
  currentTime,
  buffered,
  seekTo,
  startScrub,
}: {
  duration: number;
  currentTime: number;
  buffered: number;
  seekTo: (seconds: number) => void;
  startScrub: () => void;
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
        className="pointer-events-none absolute size-2.5 -translate-x-1/2 rounded-full bg-foreground opacity-0 shadow transition-opacity duration-150 ease-out group-focus-within/progress:opacity-100 group-hover/progress:opacity-100"
        style={{ left: `${clamp(progress, 0, 100)}%` }}
      />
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
