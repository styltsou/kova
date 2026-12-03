import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  CSSProperties,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
  ReactNode,
} from "react";
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Copy,
  ImageOff,
  Info,
  Crop,
  Maximize,
  RotateCcw,
  RotateCw,
  Trash2,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { EditMode } from "@/features/edit/EditMode";
import { useEditStore } from "@/features/edit/edit-store";
import { rotatePhotos, trashPhotos } from "@/features/trash/actions";
import { useToastStore } from "@/features/trash/toast-store";
import { InfoPanel } from "@/features/viewer/InfoPanel";
import { VideoView } from "@/features/viewer/VideoView";
import { ZOOM_STEP, clampOffset, fitScale, formatZoom, zoomAt } from "@/features/viewer/transform";
import type { Point, Size, ViewTransform } from "@/features/viewer/transform";
import { Tip } from "@/components/ui/tooltip";
import { useImageDetails } from "@/hooks/use-image-details";
import { useElementSize } from "@/hooks/use-element-size";
import type { MetadataMap } from "@/hooks/use-metadata";
import { mediaUrl, thumbnailBucket, thumbnailUrl } from "@/lib/urls";
import { cn } from "@/lib/utils";
import { useUIStore } from "@/stores/ui-store";
import { isVideoKind } from "@/types/gallery";
import type { FileEntry } from "@/types/gallery";

const CHROME_HIDE_MS = 2_000;
const PRELOAD_DISTANCE = 2;
const VIDEO_SEEK_SECONDS = 5;
const VIDEOS_LOCKED_MESSAGE = "Videos can't be rotated or edited";

interface ViewerProps {
  path: string;
  images: FileEntry[];
  metadata: MetadataMap | undefined;
}

export function Viewer({ path, images, metadata }: ViewerProps) {
  const openViewer = useUIStore((state) => state.openViewer);
  const closeViewer = useUIStore((state) => state.closeViewer);

  const index = useMemo(() => images.findIndex((image) => image.path === path), [images, path]);
  const entry = index >= 0 ? images[index] : undefined;
  const meta = entry ? metadata?.get(entry.path) : undefined;

  const isVideo = entry !== undefined && isVideoKind(entry.kind);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const editing = useEditStore((state) => state.session?.path === path);
  const [infoOpen, setInfoOpen] = useState(false);
  const details = useImageDetails(entry?.path, entry?.modifiedAtMs ?? 0, infoOpen && !isVideo).data;
  const [chromeVisible, setChromeVisible] = useState(true);
  const [view, setView] = useState<ViewTransform | null>(null);
  const [natural, setNatural] = useState<Size | null>(null);
  const [placeholderShown, setPlaceholderShown] = useState(false);
  const thumbnailSize = useUIStore((state) => state.thumbnailSize);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const [measureRef, container] = useElementSize<HTMLDivElement>();
  const stageRef = useRef<HTMLDivElement | null>(null);
  const setStageRef = useCallback(
    (node: HTMLDivElement | null) => {
      measureRef(node);
      stageRef.current = node;
    },
    [measureRef],
  );

  const src = entry ? mediaUrl(entry.path, entry.modifiedAtMs) : null;
  // The grid's own cached thumbnail (aspect-preserving), shown at full size the instant the viewer
  // opens and replaced once the real image is decoded. Same bucket as the grid, so it is a hit.
  const placeholderSrc = entry
    ? thumbnailUrl(entry.path, entry.modifiedAtMs, thumbnailBucket(thumbnailSize))
    : null;
  const failed = src !== null && failedSrc === src;

  // If the file vanishes while it is being edited there is nothing left to save.
  useEffect(() => {
    if (editing && !entry) useEditStore.getState().cancel();
  }, [editing, entry]);

  // Each image starts fitted. `view === null` means "fit", which follows window resizes.
  useEffect(() => {
    setView(null);
    setNatural(null);
    setPlaceholderShown(false);
    setCopied(false);
  }, [src]);

  const fit = natural ? fitScale(container, natural) : 1;
  const current: ViewTransform = useMemo(() => {
    if (!view || !natural) return { scale: fit, offset: { x: 0, y: 0 } };
    return {
      scale: view.scale,
      offset: clampOffset(view.offset, view.scale, container, natural),
    };
  }, [view, natural, fit, container]);

  // Event handlers registered once read the latest geometry through a ref.
  const geometry = useRef({ current, container, natural, fit });
  geometry.current = { current, container, natural, fit };

  const zoomTo = useCallback((nextScale: number, anchor: Point = { x: 0, y: 0 }) => {
    const { current: transform, container: box, natural: image } = geometry.current;
    if (!image) return;
    setView(zoomAt(transform, nextScale, anchor, box, image));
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

  // Keyboard: Esc/Backspace close, arrows and Page keys step, I toggles info, +/-/0 zoom.
  // Registered in the capture phase and stopped, so the grid's window shortcuts (which
  // re-register as the listing changes) can never see keys the viewer handled.
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      // Edit mode owns the keyboard while it is open.
      if (useEditStore.getState().session) return;
      // The Settings dialog (a portal) owns the keyboard while it is open.
      if (useUIStore.getState().settingsOpen) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      showChrome();

      // Video keys. Everything else (stepping, Delete, I, Esc) keeps its meaning.
      const video = videoRef.current;
      if (video) {
        const handled = (action: () => void) => {
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat || event.key !== " ") action();
        };
        if (event.key === " ") {
          handled(() => {
            if (video.paused) void video.play().catch(() => undefined);
            else video.pause();
          });
          return;
        }
        if (event.shiftKey && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
          handled(() => {
            const delta = event.key === "ArrowLeft" ? -VIDEO_SEEK_SECONDS : VIDEO_SEEK_SECONDS;
            const end = Number.isFinite(video.duration) ? video.duration : Infinity;
            video.currentTime = Math.min(end, Math.max(0, video.currentTime + delta));
          });
          return;
        }
        if (event.key === "m" || event.key === "M") {
          handled(() => {
            video.muted = !video.muted;
            useUIStore.getState().setVideoMuted(video.muted);
          });
          return;
        }
      }

      switch (event.key) {
        case "Escape":
        case "Backspace":
          event.preventDefault();
          event.stopPropagation();
          closeViewer();
          return;
        case "ArrowLeft":
        case "PageUp":
          event.preventDefault();
          event.stopPropagation();
          step(-1);
          return;
        case "ArrowRight":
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
  }, [closeViewer, resetFit, rotateCurrent, showChrome, startEditing, step, trashCurrent, zoomBy]);

  // Vertical scrolling and pinch zoom at the pointer. React's wheel handlers are passive,
  // so listen natively to prevent the webview from handling the gesture.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;

    const handleWheel = (event: WheelEvent) => {
      const { current: transform, natural: image } = geometry.current;
      if (!image || event.deltaY === 0) return;

      event.preventDefault();
      const rect = stage.getBoundingClientRect();
      const anchor = {
        x: event.clientX - rect.left - rect.width / 2,
        y: event.clientY - rect.top - rect.height / 2,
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
    const rect = event.currentTarget.getBoundingClientRect();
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
    "transition-opacity duration-200 ease-out motion-reduce:transition-none",
    chromeVisible ? "opacity-100" : "pointer-events-none opacity-0",
  );

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={entry ? `${editing ? "Editing" : "Viewing"} ${entry.name}` : "Image viewer"}
      className="absolute inset-0 z-40 flex flex-col overflow-hidden bg-background text-foreground animate-in fade-in duration-200 ease-out motion-reduce:animate-none"
    >
      <div
        ref={setStageRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onDoubleClick={handleDoubleClick}
        className={cn(
          "relative min-h-0 flex-1 touch-none select-none overflow-hidden",
          zoomed ? "cursor-grab active:cursor-grabbing" : "cursor-default",
        )}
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
            controls={chromeVisible}
            videoRef={videoRef}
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
                  placeholderShown ? "opacity-100" : "opacity-0",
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
                void decoded.catch(() => undefined).then(() => setNatural(size));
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

        {entry && !isVideo && !failed && !natural && !placeholderShown ? (
          <span
            role="status"
            className="pointer-events-none absolute inset-0 flex items-center justify-center text-xs text-muted-foreground"
          >
            Loading image…
          </span>
        ) : null}

        <div
          className={cn(
            "absolute inset-x-0 top-0 flex h-12 items-center gap-1 bg-gradient-to-b from-background via-background/80 to-transparent px-3",
            ghostChrome,
          )}
        >
          <ToolbarButton label="Back to grid" shortcut="Esc" onClick={closeViewer}>
            <ArrowLeft />
          </ToolbarButton>
          <div className="min-w-0 flex-1 px-2">
            <p className="truncate text-[13px] font-medium" title={entry?.path}>
              {entry?.name ?? "Image unavailable"}
            </p>
          </div>
          {entry ? (
            <span className="px-2 text-xs tabular-nums text-muted-foreground">
              {index + 1} / {images.length}
            </span>
          ) : null}
          {isVideo ? null : (
            <>
              <ToolbarButton
                label="Zoom out"
                onClick={() => zoomBy(1 / ZOOM_STEP)}
                disabled={!natural}
              >
                <ZoomOut />
              </ToolbarButton>
              <span
                className="w-11 text-center text-xs tabular-nums text-muted-foreground"
                aria-label="Zoom level"
              >
                {formatZoom(current.scale)}
              </span>
              <ToolbarButton label="Zoom in" onClick={() => zoomBy(ZOOM_STEP)} disabled={!natural}>
                <ZoomIn />
              </ToolbarButton>
              <ToolbarButton label="Fit to window" onClick={resetFit} disabled={!natural}>
                <Maximize />
              </ToolbarButton>
              <ToolbarButton
                label="Rotate left"
                shortcut="Shift R"
                onClick={() => rotateCurrent(false)}
                disabled={!entry}
              >
                <RotateCcw />
              </ToolbarButton>
              <ToolbarButton
                label="Rotate right"
                shortcut="R"
                onClick={() => rotateCurrent(true)}
                disabled={!entry}
              >
                <RotateCw />
              </ToolbarButton>
              <ToolbarButton
                label="Edit"
                shortcut="E"
                onClick={startEditing}
                disabled={!entry || (!meta && !natural)}
              >
                <Crop />
              </ToolbarButton>
            </>
          )}
          <ToolbarButton
            label="Move to Trash"
            shortcut="Delete"
            onClick={() => void trashCurrent()}
            disabled={!entry}
          >
            <Trash2 />
          </ToolbarButton>
          <ToolbarButton
            label="Image info"
            shortcut="I"
            pressed={infoOpen}
            onClick={() => setInfoOpen((open) => !open)}
          >
            <Info />
          </ToolbarButton>
        </div>

        {entry && index > 0 ? (
          <NavButton
            side="left"
            label="Previous image"
            onClick={() => step(-1)}
            className={ghostChrome}
          >
            <ChevronLeft />
          </NavButton>
        ) : null}
        {entry && index < images.length - 1 ? (
          <NavButton
            side="right"
            label="Next image"
            onClick={() => step(1)}
            className={ghostChrome}
          >
            <ChevronRight />
          </NavButton>
        ) : null}

        <InfoPanel
          open={infoOpen && entry !== undefined}
          entry={entry}
          meta={meta}
          details={details}
          copied={copied}
          onCopyPath={() => void copyPath()}
          copyIcon={<Copy className="size-3.5" aria-hidden="true" />}
        />
      </div>
      {editing && entry ? <EditMode entry={entry} onExit={() => undefined} /> : null}
    </div>
  );
}

function ToolbarButton({
  label,
  shortcut,
  onClick,
  disabled,
  pressed,
  children,
}: {
  label: string;
  shortcut?: string;
  onClick: () => void;
  disabled?: boolean;
  pressed?: boolean;
  children: ReactNode;
}) {
  return (
    <Tip label={label} shortcut={shortcut}>
      <button
        type="button"
        aria-label={label}
        aria-pressed={pressed}
        disabled={disabled}
        onClick={onClick}
        onDoubleClick={(event) => event.stopPropagation()}
        onPointerDown={(event) => event.stopPropagation()}
        className={cn(
          "inline-flex size-8 items-center justify-center rounded-md text-muted-foreground outline-none transition-colors",
          "hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40",
          "aria-pressed:bg-muted aria-pressed:text-foreground [&_svg]:size-4",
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
}: {
  side: "left" | "right";
  label: string;
  onClick: () => void;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Tip label={label} side={side === "left" ? "right" : "left"}>
      <button
        type="button"
        aria-label={label}
        onClick={onClick}
        onDoubleClick={(event) => event.stopPropagation()}
        onPointerDown={(event) => event.stopPropagation()}
        className={cn(
          "absolute top-1/2 inline-flex size-10 -translate-y-1/2 items-center justify-center rounded-full bg-background/80 text-foreground ring-1 ring-border backdrop-blur outline-none",
          "hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-5",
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
    <div
      role="alert"
      className="absolute inset-0 flex flex-col items-center justify-center px-6 text-center"
    >
      <span className="mb-4 flex size-11 items-center justify-center rounded-full bg-muted text-muted-foreground">
        <ImageOff className="size-5" aria-hidden="true" />
      </span>
      <h2 className="text-sm font-medium">{title}</h2>
      <p className="mt-1 max-w-sm text-xs leading-5 text-muted-foreground">{body}</p>
      <button
        type="button"
        onClick={onClose}
        onPointerDown={(event) => event.stopPropagation()}
        onDoubleClick={(event) => event.stopPropagation()}
        className="mt-4 inline-flex h-7 items-center gap-1.5 rounded-md border border-border px-2.5 text-xs font-medium hover:bg-muted"
      >
        <ArrowLeft className="size-3.5" aria-hidden="true" />
        Back to grid
      </button>
    </div>
  );
}
