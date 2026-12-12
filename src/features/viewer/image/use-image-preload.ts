import { useEffect, useRef } from "react";
import { mediaUrl } from "@/lib/media/urls";
import { isVideoKind, type FileEntry } from "@/types/gallery";

const PRELOAD_DISTANCE = 2;

/** Hold two decoded neighbours each way. Videos never enter the cache. */
export function useImagePreload(images: FileEntry[], index: number) {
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
}
