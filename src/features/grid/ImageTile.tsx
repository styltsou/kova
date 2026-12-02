import { useCallback, useState } from "react";
import type { MouseEvent } from "react";
import { ImageOff } from "lucide-react";
import { thumbnailUrl, thumbnailBucket } from "@/lib/urls";
import { SelectionCheck } from "@/features/grid/SelectionCheck";
import { cn } from "@/lib/utils";
import type { FileEntry, ImageMeta } from "@/types/gallery";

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
}: ImageTileProps) {
  const src = thumbnailUrl(entry.path, entry.modifiedAtMs, thumbnailBucket(bucketSize ?? tileSize));
  // The state remembers which URL it belongs to, so a new URL starts unloaded without a reset
  // effect. A reset effect raced the browser: a cached thumbnail can fire `load` before the
  // effect runs, and the effect then hid a loaded image for good (seen when scrolling back).
  const [status, setStatus] = useState<{ src: string; value: "loaded" | "failed" } | null>(null);
  const loaded = status?.src === src && status.value === "loaded";
  const failed = status?.src === src && status.value === "failed";
  const imgRef = useCallback(
    (img: HTMLImageElement | null) => {
      if (img?.complete && img.naturalWidth > 0) setStatus({ src, value: "loaded" });
    },
    [src],
  );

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
          ? "after:ring-2 after:ring-inset after:ring-folio-accent"
          : "after:ring-1 after:ring-inset after:ring-black/5 hover:after:ring-black/20 dark:after:ring-white/5 dark:hover:after:ring-white/20",
      )}
    >
      {failed ? (
        <span className="flex size-full flex-col items-center justify-center gap-1 text-muted-foreground/60">
          <ImageOff className="size-5" aria-hidden="true" />
          <span className="max-w-full truncate px-2 text-[10px]">Preview unavailable</span>
        </span>
      ) : (
        <img
          ref={imgRef}
          src={src}
          alt=""
          draggable={false}
          decoding="async"
          loading="lazy"
          onLoad={() => setStatus({ src, value: "loaded" })}
          onError={() => setStatus({ src, value: "failed" })}
          className={cn(
            "size-full object-cover transition-opacity duration-150",
            loaded ? "opacity-100" : "opacity-0",
          )}
        />
      )}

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
        )}
      >
        {captionFolder
          ? `${captionFolder.slice(captionFolder.lastIndexOf("/") + 1)} · ${entry.name}`
          : entry.name}
      </span>

      <SelectionCheck selected={selected} selectionMode={selectionMode} />
    </button>
  );
}
