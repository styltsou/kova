import { useState } from "react";
import { cn } from "@/lib/utils";

/**
 * The "Blurred photo" viewer background: the grid's cached thumbnail (never the full image),
 * stretched to cover the viewer, heavily blurred and veiled with the canvas colour so the photo
 * and the glass controls stay the focus. WebKit can repaint this layer behind a moving photo.
 * Filter at quarter size (12px instead of 48px), then scale by 4 × the usual 1.25 overscan
 * for the same coverage and softness. The `src` is swapped in place rather
 * than remounted, so stepping between photos keeps the previous backdrop until the next is ready.
 */
export function BlurredBackdrop({ src }: { src: string }) {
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
          "absolute inset-0 m-auto size-1/4 scale-[5] object-cover [filter:blur(12px)_saturate(1.35)]",
          "transition-opacity duration-300 ease-out motion-reduce:transition-none",
          loaded ? "opacity-100" : "opacity-0",
        )}
      />
      <div className="absolute inset-0 bg-background/45" />
    </div>
  );
}
