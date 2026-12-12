import { useCallback, useEffect, useRef, useState } from "react";
import type { ChangeEvent, ReactNode, RefObject } from "react";
import {
  ChevronsLeft,
  ChevronsRight,
  LoaderCircle,
  Maximize,
  Minimize,
  Pause,
  Play,
  RotateCcw,
  Volume2,
  VolumeX,
} from "lucide-react";
import { AnimatePresence, useReducedMotion } from "motion/react";
import * as m from "motion/react-m";
import { Tip } from "@/components/ui/tooltip";
import { DOCKED_GLASS, FLOATING_GLASS, GLASS } from "@/lib/glass";
import { EASE_OUT } from "@/lib/motion/motion";
import { cn } from "@/lib/utils";
import { hoverAllowed, onHoverReset } from "@/lib/hover";
import { useUIStore } from "@/stores/ui-store";
import { createVideoVisibilityPlayback } from "@/features/viewer/video-visibility";

/** A spinner only shows after this long, so brief stalls never flash it. */
export const BUFFERING_SPINNER_DELAY_MS = 180;
export const SEEK_FEEDBACK_MS = 420;
export const VOLUME_FEEDBACK_MS = 1_400;
const SEEK_SECONDS = 5;
const VOLUME_STEP = 0.1;
/** Volume restored when unmuting a video whose stored volume is 0. */
const UNMUTE_VOLUME = 0.75;

const ENTER = { duration: 0.18, ease: EASE_OUT };
const EXIT = { duration: 0.12, ease: EASE_OUT };

/** Handles a viewer key for the player. Returns true when the key was used. */
export type VideoKeyHandler = (event: KeyboardEvent) => boolean;

interface VideoPlayerProps {
  videoRef: RefObject<HTMLVideoElement | null>;
  /** The viewer's chrome state: the bar shows and hides with the toolbar. */
  controls: boolean;
  infoOpen?: boolean;
  /** The viewer fills this with the player's key handler. */
  keysRef?: RefObject<VideoKeyHandler | null>;
  /** The `<video>` element, rendered inside the element that goes fullscreen. */
  children: ReactNode;
  /** Only the player subtree is visible in fullscreen; otherwise Viewer owns the rail. */
  rail?: ReactNode;
  onInteractionChange?: (active: boolean) => void;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const whole = Math.floor(seconds);
  const hours = Math.floor(whole / 3_600);
  const minutes = Math.floor((whole % 3_600) / 60);
  const rest = String(whole % 60).padStart(2, "0");
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
}

const BUTTON =
  "inline-flex size-8 shrink-0 items-center justify-center rounded-full text-foreground/85 outline-none transition-colors duration-150 ease-out hover:bg-foreground/10 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring active:bg-foreground/15 motion-reduce:transition-none";

const CONTROL_ICON = "size-5 stroke-[1.75]";

/**
 * Kova's own player controls over a `<video>` (ported from mnemee's native player): centre play
 * button, scrubber with buffered range and hover time, times, volume, fullscreen, a delayed
 * buffering spinner and brief seek and volume feedback. Playback state lives in the element;
 * volume and mute reach the UI store through the element's `volumechange` (see `VideoView`).
 */
export function VideoPlayer({
  videoRef,
  controls: chromeVisible,
  infoOpen = false,
  keysRef,
  children,
  rail,
  onInteractionChange,
}: VideoPlayerProps) {
  const reduceMotion = useReducedMotion();
  const playerRef = useRef<HTMLDivElement>(null);
  const controlsHovered = useRef(false);
  const [controlsPressed, setControlsPressed] = useState(false);
  useEffect(() => () => onInteractionChange?.(false), [onInteractionChange]);
  const waitingTimer = useRef<number | undefined>(undefined);
  const seekTimer = useRef<number | undefined>(undefined);
  const volumeTimer = useRef<number | undefined>(undefined);
  const visibility = useRef<ReturnType<typeof createVideoVisibilityPlayback> | null>(null);
  /**
   * The newest seek asked for while another was still running. Only one seek runs at a time: a
   * flood of them (dragging the scrubber, a held J or L) makes the decoder restart from a keyframe
   * for each, and the picture stutters back and forth instead of following.
   */
  const queuedSeek = useRef<number | null>(null);
  /**
   * Set while the pointer drags the scrubber. A playing video is paused for the drag: seeking a
   * playing video shows a black frame at every seek with WebKitGTK's hardware decoders, and the
   * picture runs on and jumps back whenever the pointer rests (docs/perf.md, 2026-12-09). The bar
   * keeps showing it as playing.
   */
  const scrub = useRef<{ resume: boolean; finish: () => void } | null>(null);
  /** Play again once the seeks in flight are done: the drag that paused it has ended. */
  const resumeAfterSeek = useRef(false);

  const [playing, setPlaying] = useState(false);
  const [ended, setEnded] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [duration, setDuration] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [buffered, setBuffered] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [volumeOpen, setVolumeOpen] = useState(false);
  const [showRemaining, setShowRemaining] = useState(false);
  const [hover, setHover] = useState<{ seconds: number; percent: number } | null>(null);
  useEffect(
    () =>
      onHoverReset(() => {
        setHover(null);
        setVolumeOpen(false);
        window.clearTimeout(volumeTimer.current);
        volumeTimer.current = undefined;
      }),
    [],
  );
  const [seekFeedback, setSeekFeedback] = useState<{
    direction: "back" | "forward";
    seconds: number;
  } | null>(null);

  const clearWaiting = useCallback(() => {
    window.clearTimeout(waitingTimer.current);
    waitingTimer.current = undefined;
    setWaiting(false);
  }, []);

  // Mirror the element's state.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const readDuration = () => setDuration(Number.isFinite(video.duration) ? video.duration : 0);
    const readBuffered = () =>
      setBuffered(video.buffered.length > 0 ? video.buffered.end(video.buffered.length - 1) : 0);
    const readVolume = () => {
      setVolume(video.volume);
      setMuted(video.muted);
    };
    /**
     * Where the video stood when it said it was waiting, while it still is. WebKitGTK 2.52 sends
     * `waiting` during a seek and then, often, neither `canplay` nor `playing` once playback carries
     * on (its readyState stays at HAVE_CURRENT_DATA), so time moving on is what ends the wait.
     */
    let waitingAt: number | null = null;
    const endWaiting = () => {
      waitingAt = null;
      clearWaiting();
    };
    const moved = () => waitingAt !== null && !video.seeking && video.currentTime !== waitingAt;
    const onPlay = () => {
      setPlaying(true);
      setEnded(false);
      endWaiting();
    };
    const onPause = () => {
      endWaiting();
      // Paused for a drag on the scrubber: it still counts as playing.
      if (scrub.current?.resume || resumeAfterSeek.current) return;
      setPlaying(false);
    };
    const onEnded = () => {
      setPlaying(false);
      setEnded(true);
      setCurrentTime(Number.isFinite(video.duration) ? video.duration : video.currentTime);
    };
    // While a drag or a queued seek is under way the bar shows where it is going, not the keyframes
    // the element passes through on the way.
    const onTime = () => {
      if (moved()) endWaiting();
      if (scrub.current || queuedSeek.current) return;
      setCurrentTime(video.currentTime);
    };
    const onSeeked = () => {
      // Waiting on from here: the time jumped, which is not playback moving on.
      if (waitingAt !== null) waitingAt = video.currentTime;
      const next = queuedSeek.current;
      if (next !== null) {
        queuedSeek.current = null;
        video.currentTime = next;
        return;
      }
      if (resumeAfterSeek.current) {
        resumeAfterSeek.current = false;
        void video.play().catch(() => undefined);
      }
      onTime();
    };
    // A new source drops any seek meant for the old one.
    const onEmptied = () => {
      queuedSeek.current = null;
      resumeAfterSeek.current = false;
    };
    const onWaiting = () => {
      // A paused video is not waiting to play (WebKitGTK says so during seeks while paused).
      if (video.paused) return;
      waitingAt = video.currentTime;
      window.clearTimeout(waitingTimer.current);
      waitingTimer.current = window.setTimeout(() => {
        waitingTimer.current = undefined;
        if (moved()) endWaiting();
        else setWaiting(true);
      }, BUFFERING_SPINNER_DELAY_MS);
    };
    const events: [string, () => void][] = [
      ["loadedmetadata", readDuration],
      ["durationchange", readDuration],
      ["timeupdate", onTime],
      ["seeked", onSeeked],
      ["emptied", onEmptied],
      ["progress", readBuffered],
      ["loadeddata", readBuffered],
      ["volumechange", readVolume],
      ["play", onPlay],
      ["playing", endWaiting],
      ["canplay", endWaiting],
      ["pause", onPause],
      ["ended", onEnded],
      ["waiting", onWaiting],
      ["error", endWaiting],
    ];
    for (const [name, handler] of events) video.addEventListener(name, handler);
    readDuration();
    readVolume();
    setPlaying(!video.paused && !video.ended);
    return () => {
      for (const [name, handler] of events) video.removeEventListener(name, handler);
      window.clearTimeout(waitingTimer.current);
    };
  }, [videoRef, clearWaiting]);

  // Pause when the window is hidden, carry on when it returns.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const playback = createVideoVisibilityPlayback({
      isPlaying: () => !video.paused && !video.ended,
      pause: () => video.pause(),
      play: () => {
        void video.play().catch(() => undefined);
      },
    });
    visibility.current = playback;
    video.addEventListener("play", playback.pauseWhenHidden);
    video.addEventListener("ended", playback.cancelResume);
    video.addEventListener("error", playback.cancelResume);
    video.addEventListener("emptied", playback.cancelResume);
    return () => {
      playback.dispose();
      visibility.current = null;
      video.removeEventListener("play", playback.pauseWhenHidden);
      video.removeEventListener("ended", playback.cancelResume);
      video.removeEventListener("error", playback.cancelResume);
      video.removeEventListener("emptied", playback.cancelResume);
    };
  }, [videoRef]);

  useEffect(() => {
    const update = () => {
      // Entering fullscreen can move the bar without sending a pointerleave.
      controlsHovered.current = false;
      onInteractionChange?.(false);
      setFullscreen(document.fullscreenElement === playerRef.current);
    };
    document.addEventListener("fullscreenchange", update);
    return () => document.removeEventListener("fullscreenchange", update);
  }, [onInteractionChange]);

  // A stationary pointer can rest on the fullscreen bar, but a held slider is still in use.
  useEffect(() => {
    if (!controlsPressed) return;
    const release = () => setControlsPressed(false);
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
    window.addEventListener("blur", release);
    return () => {
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
      window.removeEventListener("blur", release);
    };
  }, [controlsPressed]);

  useEffect(
    () => () => {
      window.clearTimeout(seekTimer.current);
      window.clearTimeout(volumeTimer.current);
      if (scrub.current) {
        window.removeEventListener("pointerup", scrub.current.finish);
        window.removeEventListener("pointercancel", scrub.current.finish);
        scrub.current = null;
      }
    },
    [],
  );

  const togglePlayback = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    visibility.current?.cancelResume();
    // Just let go of the scrubber, still shown as playing: this is a pause.
    if (resumeAfterSeek.current) {
      resumeAfterSeek.current = false;
      setPlaying(false);
      return;
    }
    if (video.paused || video.ended) {
      if (video.ended) video.currentTime = 0;
      void video.play().catch(() => undefined);
    } else {
      video.pause();
    }
  }, [videoRef]);

  /** Seeks now, or once the seek in flight has finished. */
  const seekTo = useCallback(
    (seconds: number) => {
      const video = videoRef.current;
      if (!video) return;
      const end = Number.isFinite(video.duration) ? video.duration : Infinity;
      const next = clamp(seconds, 0, end);
      setCurrentTime(next);
      if (video.seeking) {
        queuedSeek.current = next;
        return;
      }
      queuedSeek.current = null;
      video.currentTime = next;
    },
    [videoRef],
  );

  const seekBy = useCallback(
    (seconds: number) => {
      const video = videoRef.current;
      if (!video) return;
      // From where the last key press is taking it, so quick presses add up.
      seekTo((queuedSeek.current ?? video.currentTime) + seconds);
      const direction = seconds < 0 ? "back" : "forward";
      setSeekFeedback((previous) => ({
        direction,
        seconds: (previous?.direction === direction ? previous.seconds : 0) + Math.abs(seconds),
      }));
      window.clearTimeout(seekTimer.current);
      seekTimer.current = window.setTimeout(() => setSeekFeedback(null), SEEK_FEEDBACK_MS);
    },
    [videoRef, seekTo],
  );

  const flashVolume = useCallback(() => {
    setVolumeOpen(true);
    window.clearTimeout(volumeTimer.current);
    volumeTimer.current = window.setTimeout(() => {
      volumeTimer.current = undefined;
      setVolumeOpen(false);
    }, VOLUME_FEEDBACK_MS);
  }, []);

  const setVolumeTo = useCallback(
    (next: number) => {
      const video = videoRef.current;
      if (!video) return;
      const value = clamp(Math.round(next * 100) / 100, 0, 1);
      video.volume = value;
      video.muted = value === 0;
      // Only Kova's own controls save the volume (see VideoView).
      const { setVideoVolume, setVideoMuted } = useUIStore.getState();
      setVideoVolume(value);
      setVideoMuted(value === 0);
    },
    [videoRef],
  );

  const toggleMuted = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    const next = !video.muted;
    video.muted = next;
    if (!next && video.volume === 0) video.volume = UNMUTE_VOLUME;
    const { setVideoVolume, setVideoMuted } = useUIStore.getState();
    setVideoMuted(next);
    setVideoVolume(video.volume);
  }, [videoRef]);

  const adjustVolume = useCallback(
    (delta: number) => {
      const video = videoRef.current;
      if (!video) return;
      const current = video.muted ? 0 : video.volume;
      setVolumeTo(Math.round((current + delta) * 10) / 10);
    },
    [videoRef, setVolumeTo],
  );

  const toggleFullscreen = useCallback(() => {
    const player = playerRef.current;
    if (!player) return;
    if (document.fullscreenElement === player)
      void document.exitFullscreen().catch(() => undefined);
    else void player.requestFullscreen().catch(() => undefined);
  }, []);

  // Left/Right seek videos; Page keys remain file navigation in the viewer.
  useEffect(() => {
    if (!keysRef) return;
    const handle: VideoKeyHandler = (event) => {
      const key = event.key.toLowerCase();
      const once = (action: () => void) => {
        if (!event.repeat) action();
        return true;
      };
      switch (key) {
        case " ":
        case "k":
          return once(togglePlayback);
        case "j":
        case "arrowleft":
          seekBy(-SEEK_SECONDS);
          return true;
        case "l":
        case "arrowright":
          seekBy(SEEK_SECONDS);
          return true;
        case "arrowup":
          adjustVolume(VOLUME_STEP);
          flashVolume();
          return true;
        case "arrowdown":
          adjustVolume(-VOLUME_STEP);
          flashVolume();
          return true;
        case "m":
          return once(() => {
            toggleMuted();
            flashVolume();
          });
        case "f":
          return once(toggleFullscreen);
        case "home":
          seekTo(0);
          return true;
        default:
          return false;
      }
    };
    keysRef.current = handle;
    return () => {
      if (keysRef.current === handle) keysRef.current = null;
    };
  }, [
    keysRef,
    seekBy,
    seekTo,
    togglePlayback,
    adjustVolume,
    toggleMuted,
    toggleFullscreen,
    flashVolume,
  ]);

  // A drag pauses a playing video and plays it again once the last seek has landed.
  const startScrub = () => {
    const video = videoRef.current;
    if (scrub.current || !video) return;
    const finish = () => {
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      const resume = scrub.current?.resume ?? false;
      scrub.current = null;
      if (!resume) return;
      if (video.seeking || queuedSeek.current !== null) resumeAfterSeek.current = true;
      else void video.play().catch(() => undefined);
    };
    const resume = !video.paused && !video.ended;
    scrub.current = { resume, finish };
    resumeAfterSeek.current = false;
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
    if (resume) {
      visibility.current?.cancelResume();
      video.pause();
    }
  };

  const handleScrub = (event: ChangeEvent<HTMLInputElement>) => {
    seekTo(Number(event.currentTarget.value));
  };

  const handleVolumeInput = (event: ChangeEvent<HTMLInputElement>) => {
    setVolumeTo(Number(event.currentTarget.value));
  };

  const progress = duration > 0 ? (currentTime / duration) * 100 : 0;
  const bufferedPercent = duration > 0 ? (buffered / duration) * 100 : 0;
  const silent = muted || volume === 0;
  const volumePercent = silent ? 0 : volume * 100;
  const playLabel = ended ? "Replay" : playing ? "Pause" : "Play";
  const controls = chromeVisible || controlsPressed || (!playing && !fullscreen);
  const floatingBar = rail && !fullscreen;
  const PlayIcon = ended ? RotateCcw : playing ? Pause : Play;
  const stop = (event: { stopPropagation: () => void }) => event.stopPropagation();

  return (
    <div
      ref={playerRef}
      data-testid="video-player"
      // `isolate` keeps the player's own layers (click surface z-10 … tooltips z-40) inside it,
      // so the viewer's toolbar and previous/next buttons, later in the DOM, stay on top.
      className="isolate absolute inset-0 overflow-hidden fullscreen:bg-black"
    >
      {children}

      {/* Click anywhere on the picture to play or pause. */}
      <button
        type="button"
        aria-label={`${playLabel} video`}
        onClick={togglePlayback}
        onPointerDown={stop}
        onDoubleClick={stop}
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

      {fullscreen && rail ? (
        <div
          data-testid="video-rail-overlay"
          className="pointer-events-none absolute inset-x-0 bottom-0 z-40"
        >
          {rail}
        </div>
      ) : null}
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
          onPointerDown={(event) => {
            stop(event);
            setControlsPressed(true);
          }}
          onDoubleClick={stop}
          onPointerEnter={() => {
            if (fullscreen) return;
            controlsHovered.current = true;
            onInteractionChange?.(true);
          }}
          onPointerLeave={(event) => {
            controlsHovered.current = false;
            if (
              !event.currentTarget.contains(document.activeElement) ||
              !document.activeElement?.matches(":focus-visible")
            )
              onInteractionChange?.(false);
          }}
          onFocusCapture={(event) => {
            if (!controlsPressed && event.target.matches(":focus-visible"))
              onInteractionChange?.(true);
          }}
          onBlurCapture={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget))
              onInteractionChange?.(controlsHovered.current);
          }}
          className={cn(
            "absolute z-30 flex flex-col px-3 py-1 text-foreground",
            floatingBar
              ? [FLOATING_GLASS, "inset-x-3 bottom-0 mx-auto max-w-3xl rounded-xl"]
              : [DOCKED_GLASS, "inset-x-0 bottom-0 rounded-t-xl"],
            // On narrower screens the rail's 24 px reveal area can reach the time and volume.
            fullscreen && rail && "max-[80rem]:pb-6",
            "transition-opacity duration-[125ms] ease-[var(--ease-out)] motion-reduce:transition-none",
            controls ? "pointer-events-auto opacity-100" : "pointer-events-none opacity-0",
          )}
        >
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
              onChange={handleScrub}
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
                      // Filled transport glyphs need less area than the outlined controls to
                      // carry the same visual weight. A stroke also makes Pause's bars too heavy.
                      ended ? CONTROL_ICON : "size-4 fill-current stroke-0",
                      !playing && !ended && "ml-0.5",
                    )}
                    aria-hidden="true"
                  />
                </button>
              </Tip>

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
                    onChange={handleVolumeInput}
                    onPointerUp={(event) => event.currentTarget.blur()}
                    onKeyDown={(event) => event.currentTarget.blur()}
                    className="absolute top-0 left-1 m-0 h-full w-[calc(100%_-_0.75rem)] cursor-pointer opacity-0"
                    aria-label="Video volume"
                    aria-valuetext={`${Math.round(volumePercent)}%`}
                  />
                </div>
              </div>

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
    </div>
  );
}
