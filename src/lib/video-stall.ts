import { useEffect } from "react";
import type { RefObject } from "react";

/** How long after `playing` a muted video's clock must have moved. */
export const STALL_CHECK_MS = 300;
/** Restarts tried per stall before giving up (the clock moving resets the count). */
export const STALL_MAX_RESTARTS = 3;

/** Videos being restarted right now: their `pause` event is not the user's. */
const restarting = new WeakSet<HTMLMediaElement>();

/** True while `useMutedStallRecovery` is restarting this element; ignore its pause. */
export function isRestartingStall(video: HTMLMediaElement): boolean {
  return restarting.has(video);
}

/**
 * Works around a WebKitGTK race that freezes a muted video on its first frame.
 *
 * WebKitGTK pauses the pipeline of a muted video that is not visible in the viewport, and when it
 * becomes visible again restores the state it saw. A re-render right after `play()` (revealing
 * the video, say) can make the element look invisible for a moment while the pipeline is still
 * moving from PAUSED to PLAYING; WebKit then restores PAUSED. The element keeps saying it is
 * playing, but `currentTime` never moves. Unmuted videos are not affected.
 *
 * After each `playing`, if a muted video has data but its clock has not moved, pause and play it
 * again: `play()` asks the pipeline for PLAYING explicitly.
 */
export function useMutedStallRecovery(videoRef: RefObject<HTMLVideoElement | null>): void {
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    let timer: number | undefined;
    let restarts = 0;

    const check = (startedAt: number) => {
      timer = undefined;
      const stalled =
        !video.paused &&
        video.muted &&
        video.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA &&
        video.currentTime === startedAt;
      if (!stalled) {
        restarts = 0;
        return;
      }
      if (restarts >= STALL_MAX_RESTARTS) return;
      restarts += 1;
      restarting.add(video);
      video.pause();
      // `play` fires `playing` again, which arms the next check.
      void Promise.resolve(video.play())
        .catch(() => undefined)
        .finally(() => restarting.delete(video));
    };

    const arm = () => {
      window.clearTimeout(timer);
      const startedAt = video.currentTime;
      timer = window.setTimeout(() => check(startedAt), STALL_CHECK_MS);
    };

    video.addEventListener("playing", arm);
    return () => {
      window.clearTimeout(timer);
      video.removeEventListener("playing", arm);
      restarting.delete(video);
    };
  }, [videoRef]);
}
