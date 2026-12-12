import type { CSSProperties } from "react";
import { fitScale, type Size, type ViewTransform } from "@/features/viewer/transform";
import { cn } from "@/lib/utils";
import type { ImageMeta } from "@/types/gallery";

/** Only the image children: the animated media area and its ref stay owned by Viewer. */
export function ImageStage({
  src,
  name,
  placeholderSrc,
  placeholderShown,
  tileSrc,
  natural,
  current,
  container,
  meta,
  onPlaceholderShown,
  onNatural,
  onFailed,
}: {
  src: string | null;
  name: string;
  placeholderSrc: string | null;
  placeholderShown: boolean;
  tileSrc: string | null;
  natural: Size | null;
  current: ViewTransform;
  container: Size;
  meta: ImageMeta | undefined;
  onPlaceholderShown: () => void;
  onNatural: (size: Size) => void;
  onFailed: () => void;
}) {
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

  return (
    <>
      {!natural && placeholderSrc ? (
        <img
          key={placeholderSrc}
          src={placeholderSrc}
          alt=""
          aria-hidden="true"
          data-testid="viewer-placeholder"
          draggable={false}
          onLoad={onPlaceholderShown}
          style={placeholderStyle}
          className={cn(
            "pointer-events-none absolute",
            placeholderStyle ? "left-1/2 top-1/2 max-w-none" : "inset-0 size-full object-contain",
            placeholderShown || tileSrc ? "opacity-100" : "opacity-0",
          )}
        />
      ) : null}
      <img
        key={src}
        src={src ?? undefined}
        alt={name}
        draggable={false}
        decoding="async"
        onLoad={(event) => {
          // Reveal only once decoded, so the swap from the placeholder is a single frame
          // with no blank or half-painted image in between.
          const image = event.currentTarget;
          const size = { width: image.naturalWidth, height: image.naturalHeight };
          const decoded = typeof image.decode === "function" ? image.decode() : Promise.resolve();
          void decoded
            .catch(() => undefined)
            .then(() => {
              if (image.isConnected) onNatural(size);
            });
        }}
        onError={onFailed}
        style={imageStyle}
        className={cn(
          "absolute left-1/2 top-1/2 max-w-none origin-center will-change-transform",
          "bg-[length:var(--checker)_var(--checker)] [background-image:conic-gradient(color-mix(in_oklab,currentColor_7%,transparent)_25%,transparent_0_50%,color-mix(in_oklab,currentColor_7%,transparent)_0_75%,transparent_0)]",
          natural ? "opacity-100" : "opacity-0",
        )}
      />
    </>
  );
}
