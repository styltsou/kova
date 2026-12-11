import { useEffect, useRef, useState } from "react";
import { videoUrl } from "@/lib/media/urls";
import { invalidateVideoBaseUrl, videoBaseUrl } from "@/lib/media/video-server";
import { cn } from "@/lib/utils";

/** How long after mounting the preview may take to start moving before it gives up. */
export const PREVIEW_START_TIMEOUT_MS = 1500;

/** Videos that failed to preview, for this session. The tile keeps its thumbnail. */
const unplayable = new Set<string>();

export function isPreviewUnplayable(path: string): boolean {
  return unplayable.has(path);
}

export function resetUnplayablePreviews(): void {
  unplayable.clear();
}

/** Reads the preview's position in milliseconds, or null while it is not playing yet. */
export type PreviewPositionReader = () => number | null;

interface HoverPreviewProps {
  /** Play now. Until then the preview only loads, hidden, so it can start at once. */
  active?: boolean;
  path: string;
  modifiedAtMs: number;
  /** From the tile's metadata; it keeps the countdown consistent with the resting duration. */
  durationMs?: number;
  /** Told how long is left, in whole seconds (as ms), when that changes; null when it stops. */
  onRemaining: (remainingMs: number | null) => void;
  /** Gives the grid a way to ask where the preview is, for a click that opens the viewer. */
  onReader: (reader: PreviewPositionReader | null) => void;
  /** Nothing played in time, or the video failed. The path is remembered as unplayable. */
  onGiveUp: () => void;
}

/**
 * The muted loop that plays over a video tile's thumbnail. Invisible until its frames are
 * actually moving, so there is no black flash and no frozen first frame. It fills the tile the way the thumbnail does.
 * Unmounting pauses it and drops its source so the decoder is freed at once.
 */
export function HoverPreview({
  active = true,
  path,
  modifiedAtMs,
  durationMs,
  onRemaining,
  onReader,
  onGiveUp,
}: HoverPreviewProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const lineRef = useRef<HTMLSpanElement | null>(null);
  const [src, setSrc] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const playingRef = useRef(false);

  const onRemainingRef = useRef(onRemaining);
  onRemainingRef.current = onRemaining;
  const onGiveUpRef = useRef(onGiveUp);
  onGiveUpRef.current = onGiveUp;
  const onReaderRef = useRef(onReader);
  onReaderRef.current = onReader;

  // Frees the decoder on unmount: pause, drop the source, reload the empty element.
  useEffect(() => {
    const video = videoRef.current;
    onReaderRef.current(() => {
      const element = videoRef.current;
      if (!element || !playingRef.current || element.paused) return null;
      return Math.round(element.currentTime * 1000);
    });
    return () => {
      onReaderRef.current(null);
      onRemainingRef.current(null);
      if (video) {
        video.pause();
        video.removeAttribute("src");
        video.load();
      }
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    videoBaseUrl().then(
      (base) => {
        if (!cancelled) setSrc(videoUrl(base, path, modifiedAtMs));
      },
      () => {
        if (!cancelled) onGiveUpRef.current();
      },
    );
    return () => {
      cancelled = true;
    };
  }, [path, modifiedAtMs]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || src === null || !active) return;
    video.muted = true;
    void Promise.resolve(video.play()).catch(() => undefined);
  }, [src, active]);

  // Reveal the preview only once its frames are moving, not at `playing`: WebKit reports
  // `playing` as soon as `play()` is called with data buffered, before the first frame advances.
  // Until then the tile shows its thumbnail, so a slow start never shows a frozen frame.
  useEffect(() => {
    const video = videoRef.current;
    if (!video || src === null) return;
    let frameHandle: number | undefined;
    const reveal = () => {
      if (playingRef.current) return;
      playingRef.current = true;
      setPlaying(true);
    };
    const onTimeUpdate = () => {
      if (video.currentTime > 0) reveal();
    };
    video.addEventListener("timeupdate", onTimeUpdate);
    // The second presented frame is the earliest sign of motion (timeupdate comes every ~250 ms).
    if (typeof video.requestVideoFrameCallback === "function") {
      let firstMediaTime: number | null = null;
      const onFrame: VideoFrameRequestCallback = (_now, frame) => {
        frameHandle = undefined;
        if (firstMediaTime === null) firstMediaTime = frame.mediaTime;
        else if (frame.mediaTime !== firstMediaTime) {
          reveal();
          return;
        }
        frameHandle = video.requestVideoFrameCallback(onFrame);
      };
      frameHandle = video.requestVideoFrameCallback(onFrame);
    }
    return () => {
      video.removeEventListener("timeupdate", onTimeUpdate);
      if (frameHandle !== undefined) video.cancelVideoFrameCallback(frameHandle);
    };
  }, [src]);

  useEffect(() => {
    if (!active) return;
    const timer = window.setTimeout(() => {
      if (playingRef.current) return;
      unplayable.add(path);
      onGiveUpRef.current();
    }, PREVIEW_START_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [path, active]);

  // The progress line and the countdown follow the video frame by frame, without rendering.
  useEffect(() => {
    if (!playing) return;
    const video = videoRef.current;
    const line = lineRef.current;
    if (!video || !line) return;

    let frame = 0;
    let lastSecond = -1;
    const tick = () => {
      const totalMs =
        durationMs !== undefined && durationMs > 0
          ? durationMs
          : Number.isFinite(video.duration)
            ? video.duration * 1000
            : 0;
      if (totalMs > 0) {
        const elapsedMs = video.currentTime * 1000;
        line.style.transform = `scaleX(${Math.min(1, Math.max(0, elapsedMs / totalMs))})`;
        const seconds = Math.max(0, Math.ceil((totalMs - elapsedMs) / 1000));
        if (seconds !== lastSecond) {
          lastSecond = seconds;
          onRemainingRef.current(seconds * 1000);
        }
      }
      frame = window.requestAnimationFrame(tick);
    };
    tick();
    return () => window.cancelAnimationFrame(frame);
  }, [playing, durationMs]);

  return (
    <>
      <video
        ref={videoRef}
        src={src ?? undefined}
        muted
        playsInline
        preload="auto"
        disablePictureInPicture
        disableRemotePlayback
        aria-hidden="true"
        data-testid="hover-preview"
        // Loops by hand, never with the `loop` attribute: in WebKitGTK 2.52, `pause()` on a looping
        // video blocks the page until GStreamer gives way, seconds for an ordinary clip (52 s for a
        // four-minute one), and every preview is paused as it goes. A seek back to the start
        // after `ended` loops the same and costs nothing (docs/perf.md, 2026-12-09).
        onEnded={(event) => {
          const element = event.currentTarget;
          element.currentTime = 0;
          void Promise.resolve(element.play()).catch(() => undefined);
        }}
        onError={() => {
          // The server may have stopped while idle; the next ask starts it with a new address.
          invalidateVideoBaseUrl();
          unplayable.add(path);
          onGiveUpRef.current();
        }}
        className={cn(
          "pointer-events-none absolute inset-0 size-full object-cover transition-opacity duration-[120ms] ease-out",
          playing ? "opacity-100" : "opacity-0",
        )}
      />
      {playing ? (
        <span
          ref={lineRef}
          aria-hidden="true"
          data-testid="hover-progress"
          className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-0.5 origin-left bg-white/70"
          style={{ transform: "scaleX(0)" }}
        />
      ) : null}
    </>
  );
}
