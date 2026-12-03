import { useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { ExternalLink, VideoOff } from "lucide-react";
import { useToastStore } from "@/features/trash/toast-store";
import { errorMessage, openDefault } from "@/lib/bindings";
import { videoUrl } from "@/lib/urls";
import { canPlayVideo } from "@/lib/video";
import { invalidateVideoBaseUrl, videoBaseUrl } from "@/lib/video-server";
import { cn } from "@/lib/utils";
import { VideoPlayer } from "@/features/viewer/VideoPlayer";
import type { VideoKeyHandler } from "@/features/viewer/VideoPlayer";
import { useUIStore } from "@/stores/ui-store";
import { isVideoKind } from "@/types/gallery";
import type { FileEntry } from "@/types/gallery";

/** How long a video may stay silent after it starts loading before it counts as unplayable. */
export const VIDEO_START_TIMEOUT_MS = 5_000;

interface VideoViewProps {
  entry: FileEntry;
  /** The file's codec from its metadata, if loaded; lets an unplayable file fail at once. */
  codec?: string;
  /** The grid's cached thumbnail, shown until the first frame plays. */
  placeholderSrc: string;
  /** Whether the viewer chrome is visible: the player bar shows and hides with the toolbar. */
  controls: boolean;
  videoRef: RefObject<HTMLVideoElement | null>;
  /** The player puts its key handler here for the viewer's keyboard handling. */
  keysRef?: RefObject<VideoKeyHandler | null>;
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
  videoRef,
  keysRef,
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

  // Volume and mute come from the store and go back to it.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const { videoVolume, videoMuted } = useUIStore.getState();
    video.volume = videoVolume;
    video.muted = videoMuted;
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
        <VideoPlayer videoRef={videoRef} controls={controls} keysRef={keysRef}>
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
            onLoadedData={() => setLoaded(true)}
            onPlaying={() => setPlaying(true)}
            onVolumeChange={(event) => {
              const { setVideoVolume, setVideoMuted } = useUIStore.getState();
              setVideoVolume(event.currentTarget.volume);
              setVideoMuted(event.currentTarget.muted);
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
        <div
          role="alert"
          className="absolute inset-x-0 bottom-0 flex flex-col items-center gap-2 bg-gradient-to-t from-background via-background/90 to-transparent px-6 pb-8 pt-16 text-center"
        >
          <span className="flex size-9 items-center justify-center rounded-full bg-muted text-muted-foreground">
            <VideoOff className="size-4" aria-hidden="true" />
          </span>
          <h2 className="text-sm font-medium">This video can't be played here</h2>
          <button
            type="button"
            onClick={openInDefaultApp}
            onPointerDown={(event) => event.stopPropagation()}
            onDoubleClick={(event) => event.stopPropagation()}
            className="inline-flex h-7 items-center gap-1.5 rounded-md border border-border px-2.5 text-xs font-medium hover:bg-muted"
          >
            <ExternalLink className="size-3.5" aria-hidden="true" />
            Open in default app
          </button>
        </div>
      ) : null}
    </>
  );
}
