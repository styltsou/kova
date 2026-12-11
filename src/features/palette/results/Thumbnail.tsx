import { useThumbnailRetry } from "@/components/shared/media/use-thumbnail-retry";
import { BUCKET_SMALL, thumbnailUrl } from "@/lib/media/urls";
import type { FileEntry } from "@/types/gallery";

/**
 * A photo's thumbnail. Rust can drop a queued one while the grid behind is busy, so it retries
 * as grid tiles do; only a photo that keeps failing is reported as missing.
 */
export function Thumbnail({ photo, onMissing }: { photo: FileEntry; onMissing: () => void }) {
  const src = thumbnailUrl(photo.path, photo.modifiedAtMs, BUCKET_SMALL);
  const { imgSrc, retries, onError } = useThumbnailRetry(src, onMissing);

  return (
    <img
      key={retries}
      src={imgSrc}
      alt=""
      draggable={false}
      onError={onError}
      className="size-full object-cover"
    />
  );
}
