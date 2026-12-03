import { useCallback, useEffect, useRef, useState } from "react";
import type { MouseEvent } from "react";
import { Film, ImageOff, Play } from "lucide-react";
import { formatDuration } from "@/lib/format";
import { thumbnailUrl, thumbnailBucket } from "@/lib/urls";
import { HoverPreview } from "@/features/grid/HoverPreview";
import type { PreviewPositionReader } from "@/features/grid/HoverPreview";
import { SelectionCheck } from "@/features/grid/SelectionCheck";
import { cn } from "@/lib/utils";
import { isVideoKind, type FileEntry, type ImageMeta } from "@/types/gallery";

/**
 * Delays before retrying a thumbnail that failed. When you scroll fast, Rust drops queued
 * thumbnail jobs for tiles that have left the screen; a tile still mounted (or mounted again)
 * can receive that drop as an error. Its retry is not dropped, because by then it is reported
 * as visible. A thumbnail that fails every time shows "Preview unavailable".
 */
export const THUMBNAIL_RETRY_DELAYS_MS = [400, 1500] as const;

interface ImageTileProps {
  entry: FileEntry;
  meta: ImageMeta | undefined;
  tileSize: number;
  /** Shorter side of the tile when it is not square (masonry); picks the thumbnail bucket. */
  bucketSize?: number;
  index: number;
  selected: boolean;
  selectionMode: boolean;
  focused: boolean;
  /** Relative folder to name in the hover caption (ungrouped All photos). */
  captionFolder?: string;
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
  /** A video tile the grid has chosen to play. Only one tile is previewing at a time. */
  previewing?: boolean;
  /** The grid is loading this tile's preview, hidden, so it can start the moment it plays. */
  preloading?: boolean;
  /** Hands the grid a way to read the preview's position (null when it goes away). */
  onPreviewReader?: (reader: PreviewPositionReader | null) => void;
  /** The preview gave up; the grid stops previewing this tile. */
  onPreviewEnd?: () => void;
}

export function ImageTile({
  entry,
  meta,
  tileSize,
  bucketSize,
  index,
  selected,
  selectionMode,
  focused,
  captionFolder,
  onClick,
  previewing = false,
  preloading = false,
  onPreviewReader,
  onPreviewEnd,
}: ImageTileProps) {
  const video = isVideoKind(entry.kind);
  const src = thumbnailUrl(entry.path, entry.modifiedAtMs, thumbnailBucket(bucketSize ?? tileSize));
  // The state remembers which URL it belongs to, so a new URL starts unloaded without a reset
  // effect. A reset effect raced the browser: a cached thumbnail can fire `load` before the
  // effect runs, and the effect then hid a loaded image for good (seen when scrolling back).
  const [status, setStatus] = useState<{ src: string; value: "loaded" | "failed" } | null>(null);
  const loaded = status?.src === src && status.value === "loaded";
  const failed = status?.src === src && status.value === "failed";
  const [retry, setRetry] = useState<{ src: string; count: number } | null>(null);
  const retries = retry?.src === src ? retry.count : 0;
  // The query only makes the webview request again; Rust ignores it.
  const imgSrc = retries > 0 ? `${src}&retry=${retries}` : src;
  const retryTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(retryTimer.current), []);

  // Time left while the preview plays; the duration pill counts down to it.
  const [remainingMs, setRemainingMs] = useState<number | null>(null);
  const previewOn = video && previewing && !failed;
  // Mounted while loading too; it plays and shows only once the grid says so.
  const previewMounted = video && (previewing || preloading) && !failed;

  const imgRef = useCallback(
    (img: HTMLImageElement | null) => {
      if (img?.complete && img.naturalWidth > 0) setStatus({ src, value: "loaded" });
    },
    [src],
  );

  const handleError = () => {
    const delay = THUMBNAIL_RETRY_DELAYS_MS[retries];
    if (delay === undefined) {
      setStatus({ src, value: "failed" });
      return;
    }
    window.clearTimeout(retryTimer.current);
    retryTimer.current = window.setTimeout(() => setRetry({ src, count: retries + 1 }), delay);
  };

  return (
    <button
      type="button"
      data-gallery-index={index}
      tabIndex={focused ? 0 : -1}
      aria-pressed={selected}
      aria-label={meta ? `${entry.name}, ${meta.width} by ${meta.height} pixels` : entry.name}
      onClick={onClick}
      className={cn(
        "group relative block size-full select-none overflow-hidden rounded-tile bg-muted/70 text-left",
        "outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
        // The ring lives on ::after. An inset box-shadow on the button paints *under* the
        // <img>, so neither the hover ring nor the selected ring was visible.
        "after:pointer-events-none after:absolute after:inset-0 after:rounded-tile after:content-[''] after:transition-[box-shadow] after:duration-150",
        selected
          ? "after:ring-2 after:ring-inset after:ring-kova-accent"
          : "after:ring-1 after:ring-inset after:ring-black/5 hover:after:ring-black/20 dark:after:ring-white/5 dark:hover:after:ring-white/20",
      )}
    >
      {failed ? (
        <span className="flex size-full flex-col items-center justify-center gap-1 text-muted-foreground/60">
          {video ? (
            <Film className="size-5" aria-hidden="true" data-testid="video-placeholder" />
          ) : (
            <ImageOff className="size-5" aria-hidden="true" />
          )}
          <span className="max-w-full truncate px-2 text-[10px]">
            {video ? "No preview" : "Preview unavailable"}
          </span>
        </span>
      ) : (
        <img
          // A retry mounts a fresh <img>, so the webview really requests it again.
          key={imgSrc}
          ref={imgRef}
          src={imgSrc}
          alt=""
          draggable={false}
          decoding="async"
          loading="lazy"
          onLoad={() => setStatus({ src, value: "loaded" })}
          onError={handleError}
          className={cn(
            "size-full object-cover transition-opacity duration-150",
            loaded ? "opacity-100" : "opacity-0",
          )}
        />
      )}

      {previewMounted ? (
        <HoverPreview
          active={previewOn}
          path={entry.path}
          modifiedAtMs={entry.modifiedAtMs}
          durationMs={meta?.durationMs}
          onRemaining={setRemainingMs}
          onReader={(reader) => onPreviewReader?.(reader)}
          onGiveUp={() => onPreviewEnd?.()}
        />
      ) : null}

      <span
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute inset-0 bg-gradient-to-t from-black/55 via-black/0 to-black/0 transition-opacity duration-150",
          "opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100",
          selected && "opacity-100",
        )}
      />

      <span
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute inset-x-0 bottom-0 truncate px-2 pb-1.5 pt-6 text-[11px] font-medium text-white drop-shadow-sm transition-opacity duration-150",
          "opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100",
          selected && "opacity-100",
          video && "pr-16",
        )}
      >
        {captionFolder
          ? `${captionFolder.slice(captionFolder.lastIndexOf("/") + 1)} · ${entry.name}`
          : entry.name}
      </span>

      {video ? (
        <span
          data-testid="video-badge"
          className="pointer-events-none absolute right-1.5 bottom-1.5 flex items-center gap-1 rounded-full bg-black/60 px-1.5 py-0.5 text-[10px] leading-4 font-medium tabular-nums text-white"
        >
          <Play className="size-2.5 fill-current" aria-hidden="true" />
          {previewOn && remainingMs !== null
            ? formatDuration(remainingMs)
            : meta?.durationMs != null
              ? formatDuration(meta.durationMs)
              : null}
        </span>
      ) : null}

      <SelectionCheck selected={selected} selectionMode={selectionMode} />
    </button>
  );
}
