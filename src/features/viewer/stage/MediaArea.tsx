import type { RefObject } from "react";
import { ExternalLink } from "lucide-react";

import type { CropGeometry } from "@/features/edit/preview/use-crop-geometry";
import { ViewerMessage } from "@/features/viewer/ViewerMessage";
import { ImageStage } from "@/features/viewer/image/ImageStage";
import { ThumbnailRail } from "@/features/viewer/navigation/ThumbnailRail";
import type { Size, ViewTransform } from "@/features/viewer/transform";
import { VideoView } from "@/features/viewer/video/VideoView";
import type { VideoKeyHandler } from "@/features/viewer/video/types";
import { cn } from "@/lib/utils";
import type { FileEntry, ImageMeta } from "@/types/gallery";

interface MediaAreaProps {
  /** Attaches the media area element, which the stage measures and animates. */
  mediaRef: (node: HTMLDivElement | null) => void;
  railVisible: boolean;
  /** What is being shown. */
  subject: {
    entry: FileEntry | undefined;
    meta: ImageMeta | undefined;
    isVideo: boolean;
    src: string | null;
    failed: boolean;
  };
  /** The photo, when one is shown. */
  photo: {
    edit: CropGeometry | null;
    placeholderSrc: string | null;
    placeholderShown: boolean;
    tileSrc: string | null;
    natural: Size | null;
    current: ViewTransform;
    container: Size;
    onPlaceholderShown: () => void;
    onNatural: (size: Size | null) => void;
    onFailed: () => void;
  };
  /** The video player, when one is shown. */
  video: {
    controls: boolean;
    infoOpen: boolean;
    videoRef: RefObject<HTMLVideoElement | null>;
    keysRef: RefObject<VideoKeyHandler | null>;
    onInteractionChange: (active: boolean) => void;
    railActive: boolean;
    onRailActive: (active: boolean) => void;
  };
  /** The thumbnail rail inside the video player. */
  rail: {
    images: FileEntry[];
    index: number;
    onSelect: (path: string) => void;
  };
  /** Opens the file in the desktop's default app (for files Kova cannot show). */
  onOpenDefault: () => void;
  onClose: () => void;
}

/** The media area: the viewer's messages, the video player, or the photo stage. */
export function MediaArea({
  mediaRef,
  railVisible,
  subject: { entry, meta, isVideo, src, failed },
  photo,
  video,
  rail,
  onOpenDefault,
  onClose,
}: MediaAreaProps) {
  return (
    <div
      ref={mediaRef}
      data-testid="viewer-media-area"
      className={cn("absolute inset-0", railVisible && "top-10")}
    >
      {!entry ? (
        <ViewerMessage
          title="This image is no longer available"
          body="It was moved or deleted while it was open."
          onClose={onClose}
        />
      ) : isVideo ? (
        <VideoView
          key={entry.path}
          entry={entry}
          codec={meta?.codec}
          placeholderSrc={photo.placeholderSrc ?? ""}
          controls={video.controls}
          infoOpen={video.infoOpen}
          videoRef={video.videoRef}
          keysRef={video.keysRef}
          onInteractionChange={video.onInteractionChange}
          rail={
            railVisible ? (
              <ThumbnailRail
                images={rail.images}
                index={rail.index}
                onSelect={rail.onSelect}
                zoomed
                overlay
                onInteractionChange={video.onRailActive}
              />
            ) : undefined
          }
        />
      ) : failed ? (
        <ViewerMessage
          title="This image can't be displayed"
          body={`“${entry.name}” may be damaged or use an encoding Kova can't show yet.`}
          action={{ label: "Open in default app", icon: ExternalLink, onClick: onOpenDefault }}
          onClose={onClose}
        />
      ) : (
        <ImageStage
          src={src}
          name={entry.name}
          edit={photo.edit}
          placeholderSrc={photo.placeholderSrc}
          placeholderShown={photo.placeholderShown}
          tileSrc={photo.tileSrc}
          natural={photo.natural}
          current={photo.current}
          container={photo.container}
          meta={meta}
          onPlaceholderShown={photo.onPlaceholderShown}
          onNatural={photo.onNatural}
          onFailed={photo.onFailed}
        />
      )}
      {entry &&
      !isVideo &&
      !failed &&
      !photo.natural &&
      !photo.placeholderShown &&
      !photo.tileSrc ? (
        <span
          role="status"
          className="pointer-events-none absolute inset-0 flex items-center justify-center text-xs text-muted-foreground"
        >
          Loading image…
        </span>
      ) : null}
    </div>
  );
}
