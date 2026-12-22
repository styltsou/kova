import { useEffect } from "react";
import { PlaybackFeedback } from "@/features/viewer/video/PlaybackFeedback";
import { VideoControls } from "@/features/viewer/video/VideoControls";
import { useVideoPlayback } from "@/features/viewer/video/use-video-playback";
import { useVideoControls } from "@/features/viewer/video/use-video-controls";
import { useVideoKeyboard } from "@/features/viewer/video/use-video-keyboard";
import type { VideoPlayerProps } from "@/features/viewer/video/types";

/**
 * Kova's own controls over a `<video>`. Playback state lives in the element; only Kova's
 * volume controls save the volume/mute preference (see VideoView).
 */
export function VideoPlayer({
  videoRef,
  controls: chromeVisible,
  infoOpen = false,
  keysRef,
  children,
  railBelow = false,
  onInteractionChange,
  onControlsChange,
}: VideoPlayerProps) {
  const playback = useVideoPlayback(videoRef);
  const interaction = useVideoControls(onInteractionChange);
  useVideoKeyboard(keysRef, playback, interaction.toggleFullscreen);
  const { fullscreen, controlsPressed, playerRef } = interaction;
  const controls = chromeVisible || controlsPressed || (!playback.playing && !fullscreen);
  useEffect(() => onControlsChange?.(controls), [controls, onControlsChange]);
  // Without a player (a video that cannot play, or a photo) the rail is simply shown.
  useEffect(() => () => onControlsChange?.(true), [onControlsChange]);

  return (
    <div
      ref={playerRef}
      data-testid="video-player"
      // Isolate the player's own layers so the viewer's later toolbar and navigation stay on top.
      className="isolate absolute inset-0 overflow-hidden fullscreen:bg-black"
    >
      {children}
      <PlaybackFeedback playback={playback} controls={controls} />
      <VideoControls
        playback={playback}
        interaction={interaction}
        controls={controls}
        infoOpen={infoOpen}
        railBelow={railBelow}
      />
    </div>
  );
}
