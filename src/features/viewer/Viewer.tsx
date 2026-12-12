import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import type { Ref } from "react";
import { Copy } from "lucide-react";
import { EditMode } from "@/features/edit/EditMode";
import { useCropGeometry } from "@/features/edit/preview/use-crop-geometry";
import { InfoPanel } from "@/features/viewer/InfoPanel";
import { ViewerMessage } from "@/features/viewer/ViewerMessage";
import { ViewerControls } from "@/features/viewer/controls/ViewerControls";
import { ViewerTools } from "@/features/viewer/controls/ViewerTools";
import { useViewerChrome } from "@/features/viewer/controls/use-viewer-chrome";
import { useEditSpeed } from "@/features/viewer/controls/use-edit-speed";
import { BlurredBackdrop } from "@/features/viewer/image/BlurredBackdrop";
import { ImageStage } from "@/features/viewer/image/ImageStage";
import { useImageTransform } from "@/features/viewer/image/use-image-transform";
import { useImageGestures } from "@/features/viewer/image/use-image-gestures";
import { useImagePreload } from "@/features/viewer/image/use-image-preload";
import { ThumbnailRail } from "@/features/viewer/navigation/ThumbnailRail";
import { useViewerActions } from "@/features/viewer/navigation/use-viewer-actions";
import { useViewerKeyboard } from "@/features/viewer/navigation/use-viewer-keyboard";
import { useViewerTransition } from "@/features/viewer/use-viewer-transition";
import type { VideoKeyHandler } from "@/features/viewer/video/types";
import { VideoView } from "@/features/viewer/video/VideoView";
import { useImageDetails } from "@/hooks/use-image-details";
import { useElementSize } from "@/hooks/use-element-size";
import type { MetadataMap } from "@/hooks/use-metadata";
import { mediaUrl, thumbnailBucket, thumbnailUrl } from "@/lib/media/urls";
import { cn } from "@/lib/utils";
import { useUIStore } from "@/stores/ui-store";
import { isVideoKind, type FileEntry } from "@/types/gallery";

interface ViewerProps {
  path: string;
  images: FileEntry[];
  metadata: MetadataMap | undefined;
  /**
   * Where in the title bar the photo's tools go (rotate, edit, info, back to grid). Without one
   * (the viewer on its own) they are simply not shown.
   */
  toolsSlot?: HTMLElement | null;
  backToGridRef?: Ref<() => void>;
}

export function ViewerSlot({
  path,
  ...props
}: Omit<ViewerProps, "path"> & { path: string | null }) {
  return path ? <Viewer path={path} {...props} /> : null;
}

export function Viewer({ path, images, metadata, toolsSlot, backToGridRef }: ViewerProps) {
  const openViewer = useUIStore((state) => state.openViewer);
  const closeViewer = useUIStore((state) => state.closeViewer);
  const index = useMemo(() => images.findIndex((image) => image.path === path), [images, path]);
  const entry = index >= 0 ? images[index] : undefined;
  const meta = entry ? metadata?.get(entry.path) : undefined;
  const isVideo = entry !== undefined && isVideoKind(entry.kind);
  const [openedOnVideo] = useState(isVideo);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const videoKeys = useRef<VideoKeyHandler | null>(null);
  const [infoOpen, setInfoOpen] = useState(false);
  const infoOpenRef = useRef(infoOpen);
  infoOpenRef.current = infoOpen;
  const details = useImageDetails(entry?.path, entry?.modifiedAtMs ?? 0, infoOpen && !isVideo).data;
  const [railActive, setRailActive] = useState(false);
  const [playerActive, setPlayerActive] = useState(false);
  const [placeholderShown, setPlaceholderShown] = useState(false);
  const thumbnailSize = useUIStore((state) => state.thumbnailSize);
  const backdrop = useUIStore((state) => state.viewerBackdrop);
  const showThumbnailRail = useUIStore((state) => state.showThumbnailRail);
  // The dock keeps its space even when its controls give way to the edit toolbar.
  const railVisible = showThumbnailRail && images.length > 2 && entry !== undefined;
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [measureRef, container] = useElementSize<HTMLDivElement>();
  const stageRef = useRef<HTMLDivElement | null>(null);
  const mediaAreaRef = useRef<HTMLDivElement | null>(null);
  const setMediaAreaRef = useCallback(
    (node: HTMLDivElement | null) => {
      measureRef(node);
      mediaAreaRef.current = node;
    },
    [measureRef],
  );
  const transform = useImageTransform(container, railVisible, isVideo);
  const { view, setView, natural, setNatural, fit, current, resetFit, zoomBy } = transform;
  const edit = useCropGeometry(
    path,
    container,
    natural,
    transform.overflow,
    transform.editOverhang,
  );
  const editing = edit !== null;
  const src = entry ? mediaUrl(entry.path, entry.modifiedAtMs) : null;
  // Reuse the clicked tile's cached thumbnail until decode, unless the file has changed.
  const preview = useUIStore((state) => state.viewerPreview);
  const tileSrc = preview && preview.modifiedAtMs === entry?.modifiedAtMs ? preview.src : null;
  const placeholderSrc = entry
    ? (tileSrc ?? thumbnailUrl(entry.path, entry.modifiedAtMs, thumbnailBucket(thumbnailSize)))
    : null;
  const failed = src !== null && failedSrc === src;
  // Keep the animated layer, its lifecycle, and the title-bar handoff here, not in ImageStage.
  const backToGrid = useViewerTransition({
    mediaRef: mediaAreaRef,
    src: isVideo || editing || failed ? null : src,
    size: natural ?? meta,
    fromTile: preview !== null,
    atFit: !view,
    close: closeViewer,
  });
  useImperativeHandle(backToGridRef, () => backToGrid);

  // Each image starts fitted. `view === null` means "fit", which follows window resizes.
  useEffect(() => {
    setView(null);
    setNatural(null);
    setPlaceholderShown(false);
    setCopied(false);
  }, [src, setView, setNatural]);

  const { startEditing, rotateCurrent, trashCurrent, step, setSavedCopy } = useViewerActions({
    path,
    entry,
    images,
    index,
    meta,
    natural,
    resetFit: transform.fitForEdit,
    editing,
  });
  const { chromeVisible, showChrome } = useViewerChrome();
  const editSpeed = useEditSpeed(editing);
  const controlsVisible = chromeVisible || playerActive;
  useViewerKeyboard({
    backToGrid,
    infoOpenRef,
    setInfoOpen,
    showChrome,
    videoKeys,
    isVideo,
    step,
    trashCurrent,
    startEditing,
    rotateCurrent,
    zoomBy,
    resetFit,
  });
  const gestures = useImageGestures({ transform, stageRef, mediaAreaRef, showChrome, editing });
  useImagePreload(images, index);

  const copyPath = async () => {
    if (!entry) return;
    try {
      await navigator.clipboard.writeText(entry.path);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  const zoomed = current.scale > fit + 1e-6;
  const ghostChrome = cn(
    "viewer-chrome",
    "transition-opacity ease-[var(--ease-out)] motion-reduce:transition-none",
    isVideo ? "duration-[125ms]" : "duration-200",
    controlsVisible ? "opacity-100" : "pointer-events-none opacity-0",
  );

  return (
    <div
      role="dialog"
      aria-label={entry ? `${editing ? "Editing" : "Viewing"} ${entry.name}` : "Image viewer"}
      className={cn(
        "absolute inset-0 z-40 flex flex-col overflow-hidden text-foreground",
        openedOnVideo && "animate-in fade-in duration-200 ease-out motion-reduce:animate-none",
      )}
    >
      <div className="viewer-background pointer-events-none absolute inset-0 bg-background">
        {backdrop === "blur" && entry && placeholderSrc ? (
          <BlurredBackdrop src={placeholderSrc} />
        ) : null}
      </div>
      <div
        ref={stageRef}
        onPointerDown={gestures.handlePointerDown}
        onPointerMove={gestures.handlePointerMove}
        onPointerUp={gestures.endDrag}
        onPointerCancel={gestures.endDrag}
        onDoubleClick={gestures.handleDoubleClick}
        className={cn(
          "relative min-h-0 flex-1 touch-none select-none",
          // Both zoom and the edit-to-view transition can extend into the dock. Only the
          // outer viewer clips them, including the first frame after leaving edit mode.
          railVisible && !isVideo ? "overflow-visible" : "overflow-hidden",
          zoomed ? "cursor-grab active:cursor-grabbing" : "cursor-default",
        )}
      >
        <div
          ref={setMediaAreaRef}
          data-testid="viewer-media-area"
          className={cn("absolute inset-0", railVisible && "top-10")}
        >
          {!entry ? (
            <ViewerMessage
              title="This image is no longer available"
              body="It was moved or deleted while it was open."
              onClose={closeViewer}
            />
          ) : isVideo ? (
            <VideoView
              key={entry.path}
              entry={entry}
              codec={meta?.codec}
              placeholderSrc={placeholderSrc ?? ""}
              controls={controlsVisible && !railActive}
              infoOpen={infoOpen}
              videoRef={videoRef}
              keysRef={videoKeys}
              onInteractionChange={setPlayerActive}
              rail={
                railVisible ? (
                  <ThumbnailRail
                    images={images}
                    index={index}
                    onSelect={openViewer}
                    zoomed
                    overlay
                    onInteractionChange={setRailActive}
                  />
                ) : undefined
              }
            />
          ) : failed ? (
            <ViewerMessage
              title="This image can't be displayed"
              body="The file may be damaged or use an encoding Kova can't show yet."
              onClose={closeViewer}
            />
          ) : (
            <ImageStage
              src={src}
              name={entry.name}
              edit={edit}
              placeholderSrc={placeholderSrc}
              placeholderShown={placeholderShown}
              tileSrc={tileSrc}
              natural={natural}
              current={current}
              container={container}
              meta={meta}
              onPlaceholderShown={() => setPlaceholderShown(true)}
              onNatural={setNatural}
              onFailed={() => setFailedSrc(src)}
            />
          )}
          {entry && !isVideo && !failed && !natural && !placeholderShown && !tileSrc ? (
            <span
              role="status"
              className="pointer-events-none absolute inset-0 flex items-center justify-center text-xs text-muted-foreground"
            >
              Loading image…
            </span>
          ) : null}
        </div>

        <ViewerControls
          editing={editing}
          available={entry !== undefined}
          isVideo={isVideo}
          infoOpen={infoOpen}
          ghostChrome={ghostChrome}
          backToGrid={backToGrid}
          decoded={natural !== null}
          scale={current.scale}
          zoomBy={zoomBy}
          resetFit={resetFit}
          index={index}
          count={images.length}
          step={step}
        />
        {/*
          NOTE FOR FUTURE AGENTS: do not delete the block below. It is disabled on purpose, not
          dead code. The human (2026-12-06) is leaning towards a viewer with no photo counter, but
          may want it back, so it is kept here ready to restore: uncomment it, and bring back the
          `2 / 14` assertions in `src/App.test.tsx` and the counter lines in
          `docs/interaction.md` (Viewer). It is the glass pill at the bottom centre that shows the
          photo's place in the folder; it rises above the video player bar, and moves over by half of
          `INFO_SHIFT` while the floating info card is open.
        {entry ? (
          <span
            className={cn(
              FLOATING_GLASS,
              "pointer-events-none absolute left-1/2 rounded-full px-4 py-1.5 text-xs leading-4 font-medium tabular-nums text-foreground",
              isVideo ? "bottom-[5.5rem]" : "bottom-4",
              // Centred in what the info card leaves visible (half of `INFO_SHIFT`, 20.75rem).
              infoOpen ? "-translate-x-[calc(50%+10.375rem)]" : "-translate-x-1/2",
              ghostChrome,
              "transition-[opacity,translate]",
            )}
          >
            {index + 1} / {images.length}
          </span>
        ) : null}
        */}
      </div>
      <InfoPanel
        onBackToGrid={backToGrid}
        open={infoOpen && entry !== undefined}
        editing={editing}
        fast={editSpeed}
        entry={entry}
        meta={meta}
        details={details}
        copied={copied}
        onCopyPath={() => void copyPath()}
        copyIcon={<Copy className="size-3.5" aria-hidden="true" />}
      />
      {railVisible ? (
        <ThumbnailRail
          editing={editing}
          images={images}
          index={index}
          onSelect={openViewer}
          zoomed={!isVideo && zoomed && current.scale > fit * 1.005}
          infoOpen={infoOpen}
          fast={editSpeed}
        />
      ) : null}
      {entry && !isVideo ? (
        <EditMode
          key={entry.path}
          path={entry.path}
          geometry={edit}
          onExit={(copyPath) => {
            showChrome();
            if (copyPath) setSavedCopy({ from: entry.path, to: copyPath });
          }}
        />
      ) : null}
      {/* Rotate lives in edit mode; R / Shift+R still quick-rotate here. */}
      <ViewerTools
        toolsSlot={toolsSlot}
        editing={editing}
        isVideo={isVideo}
        canEdit={!!entry && (!!meta || !!natural)}
        startEditing={startEditing}
        infoOpen={infoOpen}
        toggleInfo={() => setInfoOpen((open) => !open)}
      />
    </div>
  );
}
