import { Fragment, useCallback, useState } from "react";
import type { CSSProperties } from "react";
import { VideoPlaceholderIcon } from "@/components/shared/media/VideoPlaceholderIcon";
import { FOLDER_PATH } from "@/components/shared/media/folder-path";
import { useThumbnailRetry } from "@/components/shared/media/use-thumbnail-retry";
import { useDragStore } from "@/features/drag/drag-store";
import { formatCount } from "@/lib/format";
import { thumbnailBucket, thumbnailUrl } from "@/lib/media/urls";
import { cn } from "@/lib/utils";
import {
  FOLDER_PREVIEW_LIMIT,
  isVideoKind,
  type FileEntry,
  type FolderSummary,
} from "@/types/gallery";

function describe(summary: {
  folderCount: number;
  photoCount: number;
  videoCount: number;
}): string[] {
  return [
    summary.photoCount > 0 ? formatCount(summary.photoCount, "photo") : null,
    summary.videoCount > 0 ? formatCount(summary.videoCount, "video") : null,
    summary.folderCount > 0 ? formatCount(summary.folderCount, "folder") : null,
  ].filter((part): part is string => part !== null);
}

/** The card's subtitle: photo, video and folder counts, each only when non-zero, with a rule. */
function FolderCounts({
  summary,
}: {
  summary: Pick<FolderSummary, "folderCount" | "photoCount" | "videoCount">;
}) {
  const parts = describe(summary);
  if (parts.length === 0) return <>Empty</>;
  return (
    <>
      {parts.map((part, index) => (
        <Fragment key={part}>
          {index > 0 ? (
            <span aria-hidden="true" className="h-2.5 w-px shrink-0 bg-current opacity-30" />
          ) : null}
          <span className={index === parts.length - 1 ? "min-w-0 truncate" : "shrink-0"}>
            {part}
          </span>
        </Fragment>
      ))}
    </>
  );
}

/** Where one preview print stands in the folder and how it moves on hover. */
interface PrintPlace {
  /** Left and top edge, in percent of the tile. */
  left: number;
  top: number;
  /** Tilt in degrees. */
  tilt: number;
  /** Hover lift, in percent of the print's own height. */
  lift: number;
  /** Hover delay in milliseconds, so the prints rise one after another. */
  delay: number;
}

/**
 * Print places per number of previews. The first print is in front; later ones fan out behind it
 * to the right. Tilts stay small enough that no corner leaves the folder. On hover the middle
 * print rises first and highest, the others a little less and a moment later.
 */
const FANS: Record<number, readonly PrintPlace[]> = {
  1: [{ left: 27, top: 27, tilt: -2, lift: 8, delay: 0 }],
  2: [
    { left: 15, top: 28, tilt: -4, lift: 6, delay: 0 },
    { left: 39, top: 25, tilt: 4, lift: 9, delay: 50 },
  ],
  3: [
    { left: 8, top: 29, tilt: -5, lift: 6, delay: 45 },
    { left: 27, top: 24, tilt: -1, lift: 11, delay: 0 },
    { left: 46, top: 28, tilt: 4, lift: 7.5, delay: 90 },
  ],
};

/** The left edge of a print standing in the middle of the folder, in percent of the tile. */
const FAN_CENTRE = 27;
/** How far prints part for a drop: percent of their own width per percent they stand off centre. */
const SPREAD = 0.2;

/** A print is about this share of the tile on its longer side; picks the thumbnail bucket. */
const PRINT_SHARE = 0.5;

/** What a folder card looks like: the back, the preview prints and the glass front. */
export function FolderFace({
  name,
  summary,
  tileSize,
  onPrintFailed,
  dimmed = false,
}: {
  name: string;
  summary: FolderSummary | undefined;
  tileSize: number;
  onPrintFailed: (path: string) => void;
  dimmed?: boolean;
}) {
  const previews = summary?.previews.slice(0, FOLDER_PREVIEW_LIMIT) ?? [];
  const fan = FANS[previews.length] ?? [];
  return (
    <span
      aria-hidden="true"
      className={cn(
        "absolute inset-0 transition-opacity",
        dimmed && "opacity-55 group-hover:opacity-100 group-focus-visible:opacity-100",
      )}
    >
      <svg
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        className={cn(
          "absolute inset-0 size-full transition-[fill]",
          "fill-[color-mix(in_oklch,var(--foreground)_10%,var(--background))] group-hover:fill-[color-mix(in_oklch,var(--foreground)_14%,var(--background))]",
          "dark:fill-[color-mix(in_oklch,var(--foreground)_15%,var(--background))] dark:group-hover:fill-[color-mix(in_oklch,var(--foreground)_20%,var(--background))]",
        )}
      >
        <path d={FOLDER_PATH} />
      </svg>

      {previews.map((preview, slot) => {
        const place = fan[slot];
        if (!place) return null;
        return (
          <Print
            key={preview.path}
            entry={preview}
            bucketSize={tileSize * PRINT_SHARE}
            onFailed={onPrintFailed}
            style={
              {
                left: `${place.left}%`,
                top: `${place.top}%`,
                zIndex: 10 - slot,
                "--tilt": `${place.tilt}deg`,
                // Away from the middle of the folder, when they part for a drop.
                "--spread": `${(place.left - FAN_CENTRE) * SPREAD}%`,
                "--lift": `${place.lift}%`,
                "--delay": `${place.delay}ms`,
              } as CSSProperties
            }
          />
        );
      })}

      {/* The glass front: the lower part of each print shows through it, blurred. */}
      <span
        data-testid="folder-front"
        className={cn(
          "absolute inset-x-0 bottom-0 z-20 flex h-[58%] flex-col justify-end rounded-[5cqw] px-[7cqw] pb-[6cqw]",
          // Clearer at the top, where the prints show through; calmer behind the text. The same
          // material as the floating glass (`src/lib/glass.ts`): the prints' colour pushed up, a
          // touch of light (of shade in dark mode) and the fine grain, over a blur scaled to a tile.
          "bg-[image:var(--glass-grain),linear-gradient(to_bottom,color-mix(in_oklab,var(--background)_50%,transparent),color-mix(in_oklab,var(--background)_80%,transparent)_70%)]",
          "backdrop-blur-[10px] backdrop-saturate-[1.8] backdrop-brightness-[1.04] dark:backdrop-brightness-[0.85]",
          // Its top edge reads as a flap of its own: a bright lip, a soft sheen just below it,
          // and a shadow cast onto the back and the prints above.
          "shadow-[inset_0_1px_0_rgb(255_255_255/0.95),inset_0_6px_8px_-6px_rgb(255_255_255/0.6),inset_0_0_0_1px_rgb(0_0_0/0.06),0_-1px_1px_rgb(0_0_0/0.05),0_-2px_8px_rgb(0_0_0/0.09)]",
          "dark:shadow-[inset_0_1px_0_rgb(255_255_255/0.24),inset_0_6px_8px_-6px_rgb(255_255_255/0.08),inset_0_0_0_1px_rgb(255_255_255/0.06),0_-1px_1px_rgb(0_0_0/0.3),0_-2px_8px_rgb(0_0_0/0.35)]",
        )}
      >
        <span className="truncate text-[13px] font-medium leading-[18px] text-foreground/90">
          {name}
        </span>
        <span className="flex min-h-4 min-w-0 items-center gap-1.5 overflow-hidden text-[11.5px] leading-4 tabular-nums text-muted-foreground">
          {summary ? <FolderCounts summary={summary} /> : null}
        </span>
      </span>
    </span>
  );
}

/**
 * One preview, as a print. Photos stay hidden until loaded. Videos immediately show a small
 * film placeholder underneath the loading thumbnail, and keep it if every retry fails.
 */
function Print({
  entry,
  bucketSize,
  style,
  onFailed,
}: {
  entry: FileEntry;
  bucketSize: number;
  style: CSSProperties;
  /** Called once the thumbnail has failed after every retry. */
  onFailed: (path: string) => void;
}) {
  const src = thumbnailUrl(entry.path, entry.modifiedAtMs, thumbnailBucket(bucketSize));
  // A photo just moved here brings the thumbnail it had, shown until this one has loaded.
  const carried = useDragStore((state) => state.carried[entry.path]);
  const [status, setStatus] = useState<{ src: string; value: "loaded" | "failed" } | null>(null);
  const loaded = status?.src === src && status.value === "loaded";
  const failed = status?.src === src && status.value === "failed";
  const videoPlaceholder = isVideoKind(entry.kind) && !loaded && (!carried || failed);
  const { imgSrc, onError } = useThumbnailRetry(src, () => {
    setStatus({ src, value: "failed" });
    onFailed(entry.path);
  });

  const imgRef = useCallback(
    (img: HTMLImageElement | null) => {
      if (img?.complete && img.naturalWidth > 0) setStatus({ src, value: "loaded" });
    },
    [src],
  );

  if (failed && !videoPlaceholder) return null;

  return (
    <span
      style={style}
      className={cn(
        "absolute h-1/2 w-[46%] origin-bottom rounded-[3cqw]",
        "shadow-[0_1px_2px_rgb(0_0_0/0.14),0_3px_8px_rgb(0_0_0/0.1)] dark:shadow-[0_1px_2px_rgb(0_0_0/0.4),0_3px_8px_rgb(0_0_0/0.3)]",
        "[transform:rotate(var(--tilt))]",
        // `--tilt`, `--lift` and `--delay` come from the print's place in the fan. Hover motion uses
        // plain `ease`; the stagger applies on the way up only, and all settle back together.
        "[transition:opacity_200ms_var(--ease-out),transform_180ms_ease]",
        "motion-safe:group-hover:[transform:translateY(calc(var(--lift)*-1))_rotate(var(--tilt))]",
        "motion-safe:group-hover:[transition:opacity_200ms_var(--ease-out),transform_240ms_ease_var(--delay)]",
        // A photo held over the folder: the prints part, only slightly (they must stay inside the
        // folder), to make room for it. The glass front stays still.
        "motion-safe:group-data-[drop-active]:[transform:translate(var(--spread),calc(var(--lift)*-1.15))_rotate(calc(var(--tilt)*1.1))]",
        "motion-safe:group-data-[drop-active]:[transition:opacity_200ms_var(--ease-out),transform_200ms_var(--ease-out)_var(--delay)]",
        loaded || carried || videoPlaceholder ? "opacity-100" : "opacity-0",
        videoPlaceholder ? "bg-muted" : "will-change-transform",
      )}
    >
      {!failed ? (
        <>
          {carried && !loaded ? (
            <img
              src={carried}
              alt=""
              draggable={false}
              className="absolute inset-0 size-full rounded-[3cqw] object-cover"
            />
          ) : null}
          <img
            key={imgSrc}
            ref={imgRef}
            src={imgSrc}
            alt=""
            draggable={false}
            decoding="async"
            loading="lazy"
            onLoad={() => setStatus({ src, value: "loaded" })}
            onError={onError}
            className={cn(
              "absolute inset-0 size-full rounded-[3cqw] object-cover",
              loaded ? "opacity-100" : "opacity-0",
            )}
          />
        </>
      ) : null}
      {videoPlaceholder ? (
        <span
          data-testid="folder-video-placeholder"
          className="absolute inset-0 flex flex-col items-center justify-center gap-0.5 text-muted-foreground"
        >
          <VideoPlaceholderIcon size={16} />
          <span className="max-w-full truncate px-0.5 text-[9px] leading-3">No preview</span>
        </span>
      ) : null}
    </span>
  );
}
