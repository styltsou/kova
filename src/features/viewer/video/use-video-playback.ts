import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { onHoverReset } from "@/lib/hover";
import { useUIStore } from "@/stores/ui-store";
import { createVideoVisibilityPlayback } from "@/features/viewer/video/video-visibility";
import {
  BUFFERING_SPINNER_DELAY_MS,
  SEEK_FEEDBACK_MS,
  UNMUTE_VOLUME,
  VOLUME_FEEDBACK_MS,
} from "@/features/viewer/video/constants";
import { clamp } from "@/features/viewer/video/format";

/** The seconds moved by key presses in a row, shown on the playhead. */
export interface SeekFeedback {
  direction: "back" | "forward";
  seconds: number;
}

/**
 * The element is authoritative. Seek queue, scrubbing, buffering and visibility stay in one
 * lifecycle: splitting those refs would risk resuming a paused or replaced video.
 */
export function useVideoPlayback(videoRef: RefObject<HTMLVideoElement | null>) {
  const waitingTimer = useRef<number | undefined>(undefined);
  const seekTimer = useRef<number | undefined>(undefined);
  const volumeTimer = useRef<number | undefined>(undefined);
  const visibility = useRef<ReturnType<typeof createVideoVisibilityPlayback> | null>(null);
  /** Only one seek runs at a time; the newest waiting seek wins. */
  const queuedSeek = useRef<number | null>(null);
  /**
   * A playing video pauses for the drag: seeking during playback flashes black frames with
   * WebKitGTK hardware decoders (docs/perf.md, 2026-12-09). The bar still shows it as playing.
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
  const [volumeOpen, setVolumeOpen] = useState(false);
  useEffect(
    () =>
      onHoverReset(() => {
        setVolumeOpen(false);
        window.clearTimeout(volumeTimer.current);
        volumeTimer.current = undefined;
      }),
    [],
  );
  const [seekFeedback, setSeekFeedback] = useState<SeekFeedback | null>(null);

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
     * WebKitGTK 2.52 sends `waiting` during a seek and then often neither `canplay` nor
     * `playing` once playback carries on. Time moving on is what ends that wait.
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
    // Show the requested position, not the keyframes the element passes on the way.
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

  return {
    playing,
    ended,
    waiting,
    duration,
    currentTime,
    buffered,
    volume,
    muted,
    volumeOpen,
    setVolumeOpen,
    volumeTimer,
    seekFeedback,
    togglePlayback,
    seekTo,
    seekBy,
    flashVolume,
    setVolumeTo,
    toggleMuted,
    adjustVolume,
    startScrub,
  };
}

export type VideoPlayback = ReturnType<typeof useVideoPlayback>;
