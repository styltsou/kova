import { useMemo } from "react";

import type { MetadataMap } from "@/hooks/use-metadata";
import { mediaUrl, thumbnailBucket, thumbnailUrl } from "@/lib/media/urls";
import { useUIStore } from "@/stores/ui-store";
import { isVideoKind, type FileEntry } from "@/types/gallery";

/** The file the viewer shows, and its place in the folder's list. */
export function useViewerSubject(
  path: string,
  images: FileEntry[],
  metadata: MetadataMap | undefined,
) {
  const index = useMemo(() => images.findIndex((image) => image.path === path), [images, path]);
  const entry = index >= 0 ? images[index] : undefined;
  const meta = entry ? metadata?.get(entry.path) : undefined;
  const isVideo = entry !== undefined && isVideoKind(entry.kind);
  return { index, entry, meta, isVideo };
}

/**
 * Where the media comes from: the file itself, plus the clicked tile's cached thumbnail shown
 * until it decodes (unless the file has changed since).
 */
export function useViewerMedia(entry: FileEntry | undefined, failedSrc: string | null) {
  const thumbnailSize = useUIStore((state) => state.thumbnailSize);
  const preview = useUIStore((state) => state.viewerPreview);
  const src = entry ? mediaUrl(entry.path, entry.modifiedAtMs) : null;
  const tileSrc = preview && preview.modifiedAtMs === entry?.modifiedAtMs ? preview.src : null;
  const placeholderSrc = entry
    ? (tileSrc ?? thumbnailUrl(entry.path, entry.modifiedAtMs, thumbnailBucket(thumbnailSize)))
    : null;
  const failed = src !== null && failedSrc === src;
  return { src, preview, tileSrc, placeholderSrc, failed };
}
