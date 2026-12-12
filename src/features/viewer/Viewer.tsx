import {
  useCallback,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  CSSProperties,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
  ReactNode,
  Ref,
} from "react";
import { createPortal } from "react-dom";
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Copy,
  Crop,
  ImageOff,
  Info,
  ZoomIn,
  ZoomOut,
  SkipBack,
  SkipForward,
} from "lucide-react";
import { EditMode } from "@/features/edit/EditMode";
import { useEditStore } from "@/features/edit/edit-store";
import { usePaletteStore } from "@/features/palette/palette-store";
import { rotatePhotos, trashPhotos } from "@/features/trash/actions";
import { useToastStore } from "@/features/trash/toast-store";
import { InfoPanel } from "@/features/viewer/InfoPanel";
import { ThumbnailRail } from "@/features/viewer/ThumbnailRail";
import { useViewerTransition } from "@/features/viewer/use-viewer-transition";
import type { VideoKeyHandler } from "@/features/viewer/VideoPlayer";
import { VideoView } from "@/features/viewer/VideoView";
import { ZOOM_STEP, clampOffset, fitScale, formatZoom, zoomAt } from "@/features/viewer/transform";
import type { Point, Size, ViewTransform } from "@/features/viewer/transform";
import { TitleBarButton } from "@/components/shared/title-bar-button";
import { Tip } from "@/components/ui/tooltip";
import { useImageDetails } from "@/hooks/use-image-details";
import { useElementSize } from "@/hooks/use-element-size";
import type { MetadataMap } from "@/hooks/use-metadata";
import { ERROR_GLASS, FLOATING_GLASS, FLOATING_GLASS_HOVER } from "@/lib/glass";
import { mediaUrl, thumbnailBucket, thumbnailUrl } from "@/lib/media/urls";
import { cn } from "@/lib/utils";
import { useUIStore } from "@/stores/ui-store";
import { isVideoKind } from "@/types/gallery";
import type { FileEntry } from "@/types/gallery";

const CHROME_HIDE_MS = 2_000;
const PRELOAD_DISTANCE = 2;
/**
 * How far the controls on the right move left while the info card is open: its width (w-80,
 * 20rem), its inset (right-3, 0.75rem) and a gap of the same 0.75rem. Keep in sync with
 * `InfoPanel`.
 */
const INFO_SHIFT = "-translate-x-[20.75rem]";
const VIDEOS_LOCKED_MESSAGE = "Videos can't be rotated or edited";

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

  const editing = useEditStore((state) => state.session?.path === path);
  const [infoOpen, setInfoOpen] = useState(false);
  const infoOpenRef = useRef(infoOpen);
  infoOpenRef.current = infoOpen;
  const details = useImageDetails(entry?.path, entry?.modifiedAtMs ?? 0, infoOpen && !isVideo).data;
  const [chromeVisible, setChromeVisible] = useState(true);
  const [railActive, setRailActive] = useState(false);
  const [playerActive, setPlayerActive] = useState(false);
  const controlsVisible = chromeVisible || playerActive;
  const [view, setView] = useState<ViewTransform | null>(null);
  const [natural, setNatural] = useState<Size | null>(null);
  const [placeholderShown, setPlaceholderShown] = useState(false);
  const thumbnailSize = useUIStore((state) => state.thumbnailSize);
  const backdrop = useUIStore((state) => state.viewerBackdrop);
  const showThumbnailRail = useUIStore((state) => state.showThumbnailRail);
  const railVisible = showThumbnailRail && images.length > 2 && !editing && entry !== undefined;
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

  const src = entry ? mediaUrl(entry.path, entry.modifiedAtMs) : null;
  // Reuse the clicked tile's cached thumbnail until decode, unless the file has changed.
  const preview = useUIStore((state) => state.viewerPreview);
  const tileSrc = preview && preview.modifiedAtMs === entry?.modifiedAtMs ? preview.src : null;
  const placeholderSrc = entry
    ? (tileSrc ?? thumbnailUrl(entry.path, entry.modifiedAtMs, thumbnailBucket(thumbnailSize)))
    : null;
  const failed = src !== null && failedSrc === src;
  const backToGrid = useViewerTransition({
    mediaRef: mediaAreaRef,
    src: isVideo || editing || failed ? null : src,
    size: natural ?? meta,
    fromTile: preview !== null,
    atFit: !view,
    close: closeViewer,
  });
  useImperativeHandle(backToGridRef, () => backToGrid);

  // If the file vanishes while it is being edited there is nothing left to save.
  useEffect(() => {
    if (editing && !entry) useEditStore.getState().cancel();
  }, [editing, entry]);

  // After Save as copy the viewer moves to the copy, once the refreshed listing contains it.
  // Stepping elsewhere in the meantime wins.
  const [savedCopy, setSavedCopy] = useState<{ from: string; to: string } | null>(null);
  useEffect(() => {
    if (!savedCopy) return;
    if (path === savedCopy.from && !images.some((image) => image.path === savedCopy.to)) return;
    setSavedCopy(null);
    if (path === savedCopy.from) openViewer(savedCopy.to);
  }, [savedCopy, path, images, openViewer]);

  // Each image starts fitted. `view === null` means "fit", which follows window resizes.
  useEffect(() => {
    setView(null);
    setNatural(null);
    setPlaceholderShown(false);
    setCopied(false);
  }, [src]);

  const fit = natural ? fitScale(container, natural) : 1;
  // Keep the fitted rectangle stable; zoomed photos may paint and pan into its chrome insets.
  const overflow = useMemo(
    () => (railVisible && !isVideo ? { top: 40, bottom: 84 } : { top: 0, bottom: 0 }),
    [railVisible, isVideo],
  );
  const current: ViewTransform = useMemo(() => {
    if (!view || !natural) return { scale: fit, offset: { x: 0, y: 0 } };
    return {
      scale: view.scale,
      offset: clampOffset(view.offset, view.scale, container, natural, overflow),
    };
  }, [view, natural, fit, container, overflow]);

  // Event handlers registered once read the latest geometry through a ref.
  const geometry = useRef({ current, container, natural, fit, overflow });
  geometry.current = { current, container, natural, fit, overflow };

  const zoomTo = useCallback((nextScale: number, anchor: Point = { x: 0, y: 0 }) => {
    const {
      current: transform,
      container: box,
      natural: image,
      overflow: insets,
    } = geometry.current;
    if (!image) return;
    setView(zoomAt(transform, nextScale, anchor, box, image, insets));
  }, []);

  const zoomBy = useCallback(
    (factor: number, anchor?: Point) => {
      zoomTo(geometry.current.current.scale * factor, anchor);
    },
    [zoomTo],
  );

  const resetFit = useCallback(() => setView(null), []);

  // Editing needs the upright size: the metadata's if it has loaded, else the decoded image's.
  const startEditing = useCallback(() => {
    if (!entry) return;
    if (isVideoKind(entry.kind)) {
      useToastStore.getState().show({ kind: "info", message: VIDEOS_LOCKED_MESSAGE });
      return;
    }
    if (entry.kind === "gif") {
      useToastStore.getState().show({ kind: "info", message: "GIF images can't be edited yet" });
      return;
    }
    const size = meta ? { width: meta.width, height: meta.height } : natural;
    if (!size) return;
    setView(null);
    useEditStore.getState().begin({
      path: entry.path,
      modifiedAtMs: entry.modifiedAtMs,
      width: size.width,
      height: size.height,
    });
  }, [entry, meta, natural]);

  // Quick rotate: the same safe replace as a normal edit, undoable with Ctrl+Z.
  const rotateCurrent = useCallback(
    (clockwise: boolean) => {
      if (!entry) return;
      if (isVideoKind(entry.kind)) {
        useToastStore.getState().show({ kind: "info", message: VIDEOS_LOCKED_MESSAGE });
        return;
      }
      if (entry.kind === "gif") {
        useToastStore.getState().show({ kind: "info", message: "GIF images can't be edited yet" });
        return;
      }
      void rotatePhotos([entry.path], clockwise);
    },
    [entry],
  );

  // Move the current photo to the Trash and carry on with a neighbour (next, else previous),
  // or return to the grid when it was the last one. If the move fails the photo comes back.
  const trashCurrent = useCallback(async () => {
    if (!entry) return;
    const neighbour = images[index + 1] ?? images[index - 1];
    if (neighbour) openViewer(neighbour.path);
    else closeViewer();

    const outcome = await trashPhotos([entry.path]);
    if (outcome.trashed.length === 0) openViewer(entry.path);
  }, [closeViewer, entry, images, index, openViewer]);

  // Recent photos get where this visit started and where it ended, not every photo stepped past.
  const visited = useRef<FileEntry | null>(null);
  useEffect(() => {
    if (!entry) return;
    if (!visited.current) useUIStore.getState().recordPhotoOpened(entry);
    visited.current = entry;
  }, [entry]);
  useEffect(
    () => () => {
      if (visited.current) useUIStore.getState().recordPhotoOpened(visited.current);
    },
    [],
  );

  // The command palette asks the viewer to edit or trash the open photo. Editing waits for the
  // photo's size.
  const command = usePaletteStore((state) => state.viewerCommand);
  const sized = meta !== undefined || natural !== null;
  useEffect(() => {
    if (!command || command.path !== entry?.path) return;
    if (command.kind === "edit" && !sized) return;
    usePaletteStore.getState().requestViewer(null);
    if (command.kind === "edit") startEditing();
    else void trashCurrent();
  }, [command, entry?.path, sized, startEditing, trashCurrent]);

  const step = useCallback(
    (delta: number) => {
      const next = images[index + delta];
      if (next) openViewer(next.path);
    },
    [images, index, openViewer],
  );

  // Show the chrome on activity, hide it after two idle seconds.
  const hideTimer = useRef<number | null>(null);
  const showChrome = useCallback(() => {
    setChromeVisible(true);
    if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => setChromeVisible(false), CHROME_HIDE_MS);
  }, []);

  useEffect(() => {
    showChrome();
    return () => {
      if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
    };
  }, [showChrome]);

  const returnToGrid = useEffectEvent(backToGrid);
  // Keyboard: Esc closes the info panel, then the viewer; Backspace closes; arrows and Page keys step, I toggles info, +/-/0 zoom.
  // Registered in the capture phase and stopped, so the grid's window shortcuts (which
  // re-register as the listing changes) can never see keys the viewer handled.
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      // Edit mode owns the keyboard while it is open.
      if (useEditStore.getState().session) return;
      // The Settings dialog (a portal) owns the keyboard while it is open.
      // So do the keyboard shortcuts dialog and the command palette.
      if (
        useUIStore.getState().settingsOpen ||
        useUIStore.getState().shortcutsOpen ||
        usePaletteStore.getState().open
      )
        return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key === "Backspace" || event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (event.key === "Escape" && infoOpenRef.current) {
          showChrome();
          setInfoOpen(false);
        } else {
          // Don't wake hidden controls just to fade them back out.
          returnToGrid();
        }
        return;
      }
      showChrome();

      // Video keys (Space/K, arrows, J/L, up/down, M, F, Home) belong to the player.
      // Everything else (stepping, Delete, I, Esc) keeps its meaning.
      if (videoKeys.current?.(event)) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }

      switch (event.key) {
        case "ArrowLeft":
          if (isVideo) {
            event.preventDefault();
            event.stopPropagation();
            return;
          }
          event.preventDefault();
          event.stopPropagation();
          step(-1);
          return;
        case "PageUp":
          event.preventDefault();
          event.stopPropagation();
          step(-1);
          return;
        case "ArrowRight":
          if (isVideo) {
            event.preventDefault();
            event.stopPropagation();
            return;
          }
          event.preventDefault();
          event.stopPropagation();
          step(1);
          return;
        case "PageDown":
          event.preventDefault();
          event.stopPropagation();
          step(1);
          return;
        case "Delete":
          event.preventDefault();
          event.stopPropagation();
          void trashCurrent();
          return;
        case "e":
        case "E":
          event.preventDefault();
          event.stopPropagation();
          startEditing();
          return;
        case "r":
        case "R":
          event.preventDefault();
          event.stopPropagation();
          rotateCurrent(!event.shiftKey);
          return;
        case "i":
        case "I":
          event.preventDefault();
          event.stopPropagation();
          setInfoOpen((open) => !open);
          return;
        case "+":
        case "=":
          event.preventDefault();
          event.stopPropagation();
          zoomBy(ZOOM_STEP);
          return;
        case "-":
          event.preventDefault();
          event.stopPropagation();
          zoomBy(1 / ZOOM_STEP);
          return;
        case "0":
          event.preventDefault();
          event.stopPropagation();
          resetFit();
          return;
        default:
      }
    };

    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [resetFit, rotateCurrent, showChrome, startEditing, step, trashCurrent, zoomBy, isVideo]);

  // Vertical scrolling and pinch zoom at the pointer. React's wheel handlers are passive,
  // so listen natively to prevent the webview from handling the gesture.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;

    const handleWheel = (event: WheelEvent) => {
      const { current: transform, natural: image, overflow: insets } = geometry.current;
      if (!image || event.deltaY === 0) return;

      event.preventDefault();
      // The stage stays still even if this wheel event interrupts the photo's entrance.
      const rect = stage.getBoundingClientRect();
      const anchor = {
        x: event.clientX - rect.left - rect.width / 2,
        y: event.clientY - rect.top - (rect.height + insets.top) / 2,
      };
      zoomTo(transform.scale * Math.exp(-event.deltaY * 0.0025), anchor);
    };

    stage.addEventListener("wheel", handleWheel, { passive: false });
    return () => stage.removeEventListener("wheel", handleWheel);
  }, [zoomTo]);

  // Preload two neighbours in each direction. Holding the elements keeps the decoded
  // images alive while they are near the current one.
  const preloaded = useRef(new Map<string, HTMLImageElement>());
  useEffect(() => {
    const wanted = new Map<string, string>();
    for (let offset = -PRELOAD_DISTANCE; offset <= PRELOAD_DISTANCE; offset += 1) {
      if (offset === 0) continue;
      const neighbour = images[index + offset];
      if (neighbour && !isVideoKind(neighbour.kind))
        wanted.set(neighbour.path, mediaUrl(neighbour.path, neighbour.modifiedAtMs));
    }

    for (const key of [...preloaded.current.keys()]) {
      if (!wanted.has(key)) preloaded.current.delete(key);
    }
    for (const [key, url] of wanted) {
      if (preloaded.current.has(key)) continue;
      const image = new Image();
      image.decoding = "async";
      image.src = url;
      // Decode ahead too, so stepping lands on pixels that are ready to paint.
      if (typeof image.decode === "function") void image.decode().catch(() => undefined);
      preloaded.current.set(key, image);
    }
  }, [images, index]);

  useEffect(() => {
    const cache = preloaded.current;
    return () => cache.clear();
  }, []);

  // Dragging pans the zoomed image.
  const drag = useRef<{ pointer: number; start: Point; origin: Point } | null>(null);

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !natural) return;
    drag.current = {
      pointer: event.pointerId,
      start: { x: event.clientX, y: event.clientY },
      origin: current.offset,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    showChrome();
    const active = drag.current;
    if (!active || active.pointer !== event.pointerId || !natural) return;
    if (current.scale <= fit + 1e-6) return;

    setView({
      scale: current.scale,
      offset: clampOffset(
        {
          x: active.origin.x + event.clientX - active.start.x,
          y: active.origin.y + event.clientY - active.start.y,
        },
        current.scale,
        container,
        natural,
        overflow,
      ),
    });
  };

  const endDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointer === event.pointerId) {
      drag.current = null;
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    }
  };

  // Opening on a single click means the second click of a double-click lands on the viewer;
  // ignore it so a double-click on a tile does not also zoom the image.
  const openedAt = useRef(Date.now());

  const handleDoubleClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (!natural || Date.now() - openedAt.current < 500) return;
    if (view) {
      resetFit();
      return;
    }
    if (fit >= 1) return;
    const rect = (mediaAreaRef.current ?? event.currentTarget).getBoundingClientRect();
    zoomTo(1, {
      x: event.clientX - rect.left - rect.width / 2,
      y: event.clientY - rect.top - rect.height / 2,
    });
  };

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
  // Where the full image will land when fitted, so the placeholder does not jump on the swap.
  const placeholderStyle: CSSProperties | undefined = meta
    ? (() => {
        const scale = fitScale(container, { width: meta.width, height: meta.height });
        const width = meta.width * scale;
        const height = meta.height * scale;
        return { width, height, marginLeft: -width / 2, marginTop: -height / 2 };
      })()
    : undefined;

  const imageStyle = natural
    ? ({
        width: natural.width,
        height: natural.height,
        marginLeft: -natural.width / 2,
        marginTop: -natural.height / 2,
        transform: `translate(${current.offset.x}px, ${current.offset.y}px) scale(${current.scale})`,
        // Keep the transparency checkerboard a constant on-screen size at any zoom.
        "--checker": `${16 / current.scale}px`,
      } as CSSProperties)
    : undefined;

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
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onDoubleClick={handleDoubleClick}
        className={cn(
          "relative min-h-0 flex-1 touch-none select-none",
          railVisible && zoomed && !isVideo ? "overflow-visible" : "overflow-hidden",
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
            <>
              {!natural && placeholderSrc ? (
                <img
                  key={placeholderSrc}
                  src={placeholderSrc}
                  alt=""
                  aria-hidden="true"
                  data-testid="viewer-placeholder"
                  draggable={false}
                  onLoad={() => setPlaceholderShown(true)}
                  style={placeholderStyle}
                  className={cn(
                    "pointer-events-none absolute",
                    placeholderStyle
                      ? "left-1/2 top-1/2 max-w-none"
                      : "inset-0 size-full object-contain",
                    placeholderShown || tileSrc ? "opacity-100" : "opacity-0",
                  )}
                />
              ) : null}
              <img
                key={src}
                src={src ?? undefined}
                alt={entry.name}
                draggable={false}
                decoding="async"
                onLoad={(event) => {
                  // Reveal only once decoded, so the swap from the placeholder is a single frame
                  // with no blank or half-painted image in between.
                  const image = event.currentTarget;
                  const size = { width: image.naturalWidth, height: image.naturalHeight };
                  const decoded =
                    typeof image.decode === "function" ? image.decode() : Promise.resolve();
                  void decoded
                    .catch(() => undefined)
                    .then(() => {
                      if (image.isConnected) setNatural(size);
                    });
                }}
                onError={() => setFailedSrc(src)}
                style={imageStyle}
                className={cn(
                  "absolute left-1/2 top-1/2 max-w-none origin-center will-change-transform",
                  "bg-[length:var(--checker)_var(--checker)] [background-image:conic-gradient(color-mix(in_oklab,currentColor_7%,transparent)_25%,transparent_0_50%,color-mix(in_oklab,currentColor_7%,transparent)_0_75%,transparent_0)]",
                  natural ? "opacity-100" : "opacity-0",
                )}
              />
            </>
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

        {/* Floating controls, in glass over the photo; they hide with the pointer, like the
            video bar. */}
        {/* Escape closes the info panel first, so it only means "back" once the panel is shut. */}
        <Tip label="Back to grid" shortcut={infoOpen ? undefined : "Esc"} side="right">
          <button
            type="button"
            aria-label="Back to grid"
            onClick={backToGrid}
            onDoubleClick={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
            className={cn(
              FLOATING_GLASS,
              "absolute top-3 left-3 inline-flex size-9 items-center justify-center rounded-full text-foreground outline-none transition-colors",
              FLOATING_GLASS_HOVER,
              "focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-4",
              ghostChrome,
              "transition-[opacity,background-color]",
            )}
          >
            <ArrowLeft />
          </button>
        </Tip>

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

        {entry && !isVideo ? (
          <div
            role="group"
            aria-label="Zoom"
            onPointerDown={(event) => event.stopPropagation()}
            onDoubleClick={(event) => event.stopPropagation()}
            className={cn(
              FLOATING_GLASS,
              "absolute top-3 right-3 flex items-center rounded-full p-1 text-foreground",
              infoOpen ? INFO_SHIFT : "translate-x-0",
              ghostChrome,
              // After `ghostChrome`, so it also animates the move out of the info panel's way
              // (w-80) while that is open.
              "transition-[opacity,translate]",
            )}
          >
            <IslandButton
              label="Zoom out"
              shortcut="-"
              onClick={() => zoomBy(1 / ZOOM_STEP)}
              disabled={!natural}
            >
              <ZoomOut />
            </IslandButton>
            <Tip label="Fit to window" shortcut="0">
              <button
                type="button"
                aria-label={`Fit to window, zoom ${formatZoom(current.scale)}`}
                disabled={!natural}
                onClick={resetFit}
                className="h-7 w-12 rounded-full text-center text-xs font-medium tabular-nums outline-none transition-colors hover:bg-foreground/10 focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40"
              >
                {formatZoom(current.scale)}
              </button>
            </Tip>
            <IslandButton
              label="Zoom in"
              shortcut="+"
              onClick={() => zoomBy(ZOOM_STEP)}
              disabled={!natural}
            >
              <ZoomIn />
            </IslandButton>
          </div>
        ) : null}

        {entry && index > 0 ? (
          <NavButton
            side="left"
            label={isVideo ? "Previous file" : "Previous image"}
            shortcut={isVideo ? "PgUp" : undefined}
            onClick={() => step(-1)}
            className={ghostChrome}
          >
            {isVideo ? <SkipBack /> : <ChevronLeft />}
          </NavButton>
        ) : null}
        {entry && index < images.length - 1 ? (
          <NavButton
            side="right"
            label={isVideo ? "Next file" : "Next image"}
            shortcut={isVideo ? "PgDn" : undefined}
            onClick={() => step(1)}
            className={cn(
              ghostChrome,
              // Out from under the info card, with the zoom island.
              infoOpen && INFO_SHIFT,
              "transition-[opacity,translate,background-color]",
            )}
          >
            {isVideo ? <SkipForward /> : <ChevronRight />}
          </NavButton>
        ) : null}
      </div>
      <InfoPanel
        onBackToGrid={backToGrid}
        open={infoOpen && entry !== undefined}
        entry={entry}
        meta={meta}
        details={details}
        copied={copied}
        onCopyPath={() => void copyPath()}
        copyIcon={<Copy className="size-3.5" aria-hidden="true" />}
      />
      {railVisible ? (
        <ThumbnailRail
          images={images}
          index={index}
          onSelect={openViewer}
          zoomed={!isVideo && zoomed && current.scale > fit * 1.005}
          infoOpen={infoOpen}
        />
      ) : null}
      {editing && entry ? (
        <EditMode
          entry={entry}
          onExit={(copyPath) => {
            if (copyPath) setSavedCopy({ from: entry.path, to: copyPath });
          }}
        />
      ) : null}

      {/* The photo's tools live in the title bar, which is about this photo while it is open.
          Rotate is not among them: it lives in edit mode, and R / Shift+R still quick-rotate here.
          Edit mode brings its own controls, so these step aside for it. */}
      {toolsSlot && !editing
        ? createPortal(
            <>
              {isVideo ? null : (
                <>
                  <TitleBarButton
                    label="Edit"
                    shortcut="E"
                    onClick={startEditing}
                    disabled={!entry || (!meta && !natural)}
                  >
                    <Crop />
                  </TitleBarButton>
                </>
              )}
              <TitleBarButton
                label="Image info"
                shortcut={infoOpen ? "I or Esc" : "I"}
                pressed={infoOpen}
                onClick={() => setInfoOpen((open) => !open)}
              >
                <Info />
              </TitleBarButton>
            </>,
            toolsSlot,
          )
        : null}
    </div>
  );
}

/** A round button inside the zoom island. */
/**
 * The "Blurred photo" viewer background: the grid's cached thumbnail (never the full image),
 * stretched to cover the viewer, heavily blurred and veiled with the canvas colour so the photo
 * and the glass controls stay the focus. It is a static layer: zooming and panning the photo do
 * not repaint it, so the blur is rasterised once per photo. The `src` is swapped in place rather
 * than remounted, so stepping between photos keeps the previous backdrop until the next is ready.
 */
function BlurredBackdrop({ src }: { src: string }) {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  if (failed === src) return null;
  return (
    <div
      aria-hidden="true"
      data-testid="viewer-backdrop"
      className="pointer-events-none absolute inset-0 overflow-hidden [contain:strict]"
    >
      <img
        src={src}
        alt=""
        draggable={false}
        decoding="async"
        onLoad={() => setLoaded(true)}
        onError={() => setFailed(src)}
        className={cn(
          "absolute inset-0 size-full scale-125 object-cover [filter:blur(48px)_saturate(1.35)]",
          "transition-opacity duration-300 ease-out motion-reduce:transition-none",
          loaded ? "opacity-100" : "opacity-0",
        )}
      />
      <div className="absolute inset-0 bg-background/45" />
    </div>
  );
}

function IslandButton({
  label,
  shortcut,
  onClick,
  disabled,
  children,
}: {
  label: string;
  shortcut?: string;
  onClick: () => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <Tip label={label} shortcut={shortcut}>
      <button
        type="button"
        aria-label={label}
        disabled={disabled}
        onClick={onClick}
        className={cn(
          "inline-flex size-7 items-center justify-center rounded-full text-foreground/70 outline-none transition-colors",
          "hover:bg-foreground/10 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40",
          "[&_svg]:size-4",
        )}
      >
        {children}
      </button>
    </Tip>
  );
}

function NavButton({
  side,
  label,
  onClick,
  className,
  children,
  shortcut,
}: {
  side: "left" | "right";
  label: string;
  onClick: () => void;
  className?: string;
  children: ReactNode;
  shortcut?: string;
}) {
  return (
    <Tip label={label} shortcut={shortcut} side={side === "left" ? "right" : "left"}>
      <button
        type="button"
        aria-label={label}
        onClick={onClick}
        onDoubleClick={(event) => event.stopPropagation()}
        onPointerDown={(event) => event.stopPropagation()}
        className={cn(
          FLOATING_GLASS,
          "absolute top-1/2 z-20 inline-flex size-10 -translate-y-1/2 items-center justify-center rounded-full text-foreground outline-none transition-colors",
          FLOATING_GLASS_HOVER,
          "focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-5",
          side === "left" ? "left-3" : "right-3",
          className,
        )}
      >
        {children}
      </button>
    </Tip>
  );
}

function ViewerMessage({
  title,
  body,
  onClose,
}: {
  title: string;
  body: string;
  onClose: () => void;
}) {
  return (
    <div role="alert" className="absolute inset-0 flex items-center justify-center px-6">
      <div
        className={cn(
          ERROR_GLASS,
          "flex max-w-sm flex-col items-center rounded-2xl px-8 py-7 text-center",
        )}
      >
        <span className="mb-4 flex size-11 items-center justify-center rounded-full bg-destructive/15 text-destructive">
          <ImageOff className="size-5" aria-hidden="true" />
        </span>
        <h2 className="text-sm font-medium">{title}</h2>
        <p className="mt-1 text-xs leading-5 text-muted-foreground">{body}</p>
        <button
          type="button"
          onClick={onClose}
          onPointerDown={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
          className="mt-4 inline-flex h-7 items-center gap-1.5 rounded-md border border-foreground/15 px-2.5 text-xs font-medium outline-none transition-colors hover:bg-foreground/10 focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ArrowLeft className="size-3.5" aria-hidden="true" />
          Back to grid
        </button>
      </div>
    </div>
  );
}
