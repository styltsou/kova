import { useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { ExternalLink, VideoOff } from "lucide-react";
import { useToastStore } from "@/features/trash/toast-store";
import { errorMessage, openDefault } from "@/lib/bindings";
import { ERROR_GLASS } from "@/lib/glass";
import { videoUrl } from "@/lib/media/urls";
import { canPlayVideo } from "@/lib/media/video";
import { invalidateVideoBaseUrl, videoBaseUrl } from "@/lib/media/video-server";
import { cn } from "@/lib/utils";
import { VideoPlayer } from "@/features/viewer/video/VideoPlayer";
import type { VideoKeyHandler } from "@/features/viewer/video/types";
import { useUIStore } from "@/stores/ui-store";
import { isVideoKind } from "@/types/gallery";
import type { FileEntry } from "@/types/gallery";

/** How long a video may stay silent after it starts loading before it counts as unplayable. */
export const VIDEO_START_TIMEOUT_MS = 5_000;
/** How long after the first frame a volume Kova did not set is put back to the stored one. */
export const VOLUME_PIN_MS = 2_000;

/**
 * Puts the stored volume and mute on the element when they differ.
 *
 * The sound server remembers a volume per stream role and restores it on every new stream; WebKit
 * then reports that volume as the element's own. Kova's stored volume is the one the user chose
 * with Kova's controls, so it wins. Only those controls write it (see `VideoPlayer`).
 */
function applyStoredVolume(video: HTMLVideoElement) {
  const { videoVolume, videoMuted } = useUIStore.getState();
  if (Math.abs(video.volume - videoVolume) > 0.005) video.volume = videoVolume;
  if (video.muted !== videoMuted) video.muted = videoMuted;
}

interface VideoViewProps {
  entry: FileEntry;
  /** The file's codec from its metadata, if loaded; lets an unplayable file fail at once. */
  codec?: string;
  /** The grid's cached thumbnail, shown until the first frame plays. */
  placeholderSrc: string;
  /** Whether the viewer chrome is visible: the player bar shows and hides with the toolbar. */
  controls: boolean;
  infoOpen?: boolean;
  videoRef: RefObject<HTMLVideoElement | null>;
  /** The player puts its key handler here for the viewer's keyboard handling. */
  keysRef?: RefObject<VideoKeyHandler | null>;
  /** The thumbnail rail lies over the bottom of the video in the window. */
  railBelow?: boolean;
  onInteractionChange?: (active: boolean) => void;
  onControlsChange?: (shown: boolean) => void;
}

/**
 * Plays one video from the private local video server. The thumbnail shows first, the video fades in on its first
 * `playing` event. Mount one per path (key it): unmounting frees the decoder at once.
 */
export function VideoView({
  entry,
  codec,
  placeholderSrc,
  controls,
  infoOpen,
  videoRef,
  keysRef,
  railBelow,
  onInteractionChange,
  onControlsChange,
}: VideoViewProps) {
  const [thumbnailShown, setThumbnailShown] = useState(false);
  const [playing, setPlaying] = useState(false);
  // A decodable first frame. Autoplay with sound may be blocked by the webview; a video that
  // loaded but did not start is shown paused with its controls, never as unplayable.
  const [loaded, setLoaded] = useState(false);
  const [errored, setErrored] = useState(false);
  // The base URL changes whenever the server restarts, so it is asked for per load. A media
  // error gets one retry with a fresh one before the fallback shows.
  const [src, setSrc] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  // The webview already knows it cannot play this codec: skip the wait and the request.
  const unplayable = isVideoKind(entry.kind) && !canPlayVideo(entry.kind, codec);
  const failed = errored || unplayable;
  const shown = playing || loaded;
  const resumed = useRef(false);

  // Volume and mute come from the store. Until shortly after the first frame, a volume change
  // Kova did not make (the sound server restoring its own) is put back.
  const pinVolumeUntil = useRef(Number.POSITIVE_INFINITY);
  useEffect(() => {
    const video = videoRef.current;
    if (video) applyStoredVolume(video);
  }, [videoRef]);

  useEffect(() => {
    if (unplayable) return;
    let cancelled = false;
    videoBaseUrl().then(
      (base) => {
        if (!cancelled) setSrc(videoUrl(base, entry.path, entry.modifiedAtMs));
      },
      () => {
        if (!cancelled) setErrored(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [unplayable, entry.path, entry.modifiedAtMs, attempt]);

  const handleError = () => {
    if (attempt > 0) {
      setErrored(true);
      return;
    }
    invalidateVideoBaseUrl();
    setSrc(null);
    setAttempt(1);
  };

  // No decodable frame after a few seconds: treat it as unplayable.
  useEffect(() => {
    if (shown || failed) return;
    const timer = window.setTimeout(() => setErrored(true), VIDEO_START_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [shown, failed, attempt]);

  // Stepping away or closing: stop, drop the source and reload, so the decoder is freed now.
  useEffect(() => {
    const video = videoRef.current;
    return () => {
      if (!video) return;
      video.pause();
      video.removeAttribute("src");
      video.load();
    };
  }, [videoRef]);

  const openInDefaultApp = () => {
    openDefault(entry.path).catch((error: unknown) => {
      useToastStore.getState().show({ kind: "error", message: errorMessage(error) });
    });
  };

  return (
    <>
      <img
        src={placeholderSrc}
        alt=""
        aria-hidden="true"
        data-testid="viewer-placeholder"
        draggable={false}
        onLoad={() => setThumbnailShown(true)}
        className={cn(
          "pointer-events-none absolute inset-0 size-full object-contain",
          thumbnailShown ? "opacity-100" : "opacity-0",
        )}
      />
      {!failed ? (
        <VideoPlayer
          videoRef={videoRef}
          controls={controls}
          infoOpen={infoOpen}
          keysRef={keysRef}
          railBelow={railBelow}
          onInteractionChange={onInteractionChange}
          onControlsChange={onControlsChange}
        >
          <video
            ref={videoRef}
            src={src ?? undefined}
            aria-label={entry.name}
            autoPlay
            preload="metadata"
            playsInline
            disablePictureInPicture
            onLoadedMetadata={(event) => {
              const { videoResume, setVideoResume } = useUIStore.getState();
              if (resumed.current || videoResume?.path !== entry.path) return;
              resumed.current = true;
              event.currentTarget.currentTime = videoResume.timeMs / 1000;
              setVideoResume(null);
            }}
            onLoadedData={(event) => {
              applyStoredVolume(event.currentTarget);
              setLoaded(true);
            }}
            onPlaying={(event) => {
              applyStoredVolume(event.currentTarget);
              if (pinVolumeUntil.current === Number.POSITIVE_INFINITY) {
                pinVolumeUntil.current = performance.now() + VOLUME_PIN_MS;
              }
              setPlaying(true);
            }}
            onVolumeChange={(event) => {
              if (performance.now() < pinVolumeUntil.current)
                applyStoredVolume(event.currentTarget);
            }}
            onError={handleError}
            onDoubleClick={(event) => event.preventDefault()}
            className={cn(
              "absolute inset-0 size-full bg-transparent object-contain",
              "transition-opacity duration-200 ease-out motion-reduce:transition-none",
              shown ? "opacity-100" : "opacity-0",
            )}
          />
        </VideoPlayer>
      ) : null}
      {failed ? (
        // A red-tinted glass card at the bottom, like the player bar it takes the place of.
        <div
          role="alert"
          className={cn(
            ERROR_GLASS,
            "absolute inset-x-3 bottom-3 mx-auto flex max-w-sm flex-col items-center gap-2 rounded-2xl px-6 py-5 text-center",
          )}
        >
          <span className="flex size-9 items-center justify-center rounded-full bg-destructive/15 text-destructive">
            <VideoOff className="size-4" aria-hidden="true" />
          </span>
          <h2 className="text-sm font-medium">This video can't be played here</h2>
          <button
            type="button"
            onClick={openInDefaultApp}
            onPointerDown={(event) => event.stopPropagation()}
            onDoubleClick={(event) => event.stopPropagation()}
            className="inline-flex h-7 items-center gap-1.5 rounded-md border border-foreground/15 px-2.5 text-xs font-medium transition-colors hover:bg-foreground/10 focus-visible:ring-2 focus-visible:ring-ring outline-none"
          >
            <ExternalLink className="size-3.5" aria-hidden="true" />
            Open in default app
          </button>
        </div>
      ) : null}
    </>
  );
}
