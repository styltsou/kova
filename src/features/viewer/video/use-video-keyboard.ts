import { useEffect, type RefObject } from "react";
import type { VideoKeyHandler } from "@/features/viewer/video/types";
import type { VideoPlayback } from "@/features/viewer/video/use-video-playback";
import { SEEK_SECONDS, VOLUME_STEP } from "@/features/viewer/video/constants";

/** Delegation through the ref keeps a single capture-phase listener in the viewer. */
export function useVideoKeyboard(
  keysRef: RefObject<VideoKeyHandler | null> | undefined,
  playback: VideoPlayback,
  toggleFullscreen: () => void,
) {
  const { seekBy, seekTo, togglePlayback, adjustVolume, toggleMuted, flashVolume } = playback;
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
}
