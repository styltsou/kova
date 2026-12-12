import { cn } from "@/lib/utils";

/**
 * Darkens everything outside the crop: one layer over the whole photo with the crop cut out of
 * it (an even-odd polygon). It used to be four rectangles around the crop, and where their
 * antialiased edges met at fractional pixels a faint seam showed along the crop's top and bottom,
 * running across the whole photo.
 */
export function Dim({
  box,
  crop,
}: {
  box: { width: number; height: number };
  crop: { left: number; top: number; width: number; height: number };
}) {
  const right = crop.left + crop.width;
  const bottom = crop.top + crop.height;
  const clipPath =
    `polygon(evenodd, 0 0, ${box.width}px 0, ${box.width}px ${box.height}px, 0 ${box.height}px, 0 0, ` +
    `${crop.left}px ${crop.top}px, ${right}px ${crop.top}px, ${right}px ${bottom}px, ` +
    `${crop.left}px ${bottom}px, ${crop.left}px ${crop.top}px)`;
  return (
    <span
      data-testid="crop-dim"
      className="pointer-events-none absolute inset-0 bg-black/55"
      style={{ clipPath }}
    />
  );
}

/** Rule-of-thirds guides, shown only while dragging. */
export function Thirds() {
  const line = "absolute bg-white/50";
  return (
    <span data-testid="thirds" className="pointer-events-none absolute inset-0">
      <span className={cn(line, "inset-y-0 left-1/3 w-px")} />
      <span className={cn(line, "inset-y-0 left-2/3 w-px")} />
      <span className={cn(line, "inset-x-0 top-1/3 h-px")} />
      <span className={cn(line, "inset-x-0 top-2/3 h-px")} />
    </span>
  );
}
