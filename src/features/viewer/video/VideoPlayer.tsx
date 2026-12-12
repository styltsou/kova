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
  rail,
  onInteractionChange,
}: VideoPlayerProps) {
  const playback = useVideoPlayback(videoRef);
  const interaction = useVideoControls(onInteractionChange);
  useVideoKeyboard(keysRef, playback, interaction.toggleFullscreen);
  const { fullscreen, controlsPressed, playerRef } = interaction;
  const controls = chromeVisible || controlsPressed || (!playback.playing && !fullscreen);

  return (
    <div
      ref={playerRef}
      data-testid="video-player"
      // Isolate the player's own layers so the viewer's later toolbar and navigation stay on top.
      className="isolate absolute inset-0 overflow-hidden fullscreen:bg-black"
    >
      {children}
      <PlaybackFeedback playback={playback} controls={controls} />
      {fullscreen && rail ? (
        <div
          data-testid="video-rail-overlay"
          className="pointer-events-none absolute inset-x-0 bottom-0 z-40"
        >
          {rail}
        </div>
      ) : null}
      <VideoControls
        playback={playback}
        interaction={interaction}
        controls={controls}
        infoOpen={infoOpen}
        hasRail={!!rail}
      />
    </div>
  );
}
