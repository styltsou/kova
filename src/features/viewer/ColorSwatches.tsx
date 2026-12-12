import { useEffect, useState } from "react";
import { Check, Copy } from "lucide-react";
import { Tip } from "@/components/ui/tooltip";
import { useColorPalette } from "@/hooks/use-color-palette";
import { cn } from "@/lib/utils";
import { isVideoKind } from "@/types/gallery";
import type { FileEntry } from "@/types/gallery";

/** The info panel shows the most salient colors of the palette, at most this many. */
export const SHOWN_COLORS = 6;
/** The copy and check icons inside a swatch, stacked: they cross-fade with a blur and a scale. */
const ICON =
  "absolute size-4 transition-[opacity,scale,filter] duration-150 ease-out motion-reduce:transition-none";

/** How long a copied swatch shows its check. */
export const COPIED_MS = 1200;

/** Dark marks on light colors, light marks on dark ones (relative luminance of sRGB). */
function markClass(hex: string): string {
  const channel = (offset: number) => {
    const value = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
  return luminance > 0.4 ? "text-black/75" : "text-white/90";
}

interface ColorSwatchesProps {
  entry: FileEntry;
  /** Whether the info panel is open: the palette is only asked for then. */
  enabled: boolean;
}

/**
 * The photo's colors, most salient first, as round swatches of one size. Hovering or focusing a
 * swatch shows its hex and a copy icon; clicking copies the hex and turns the icon into a check
 * for a moment. A video's colors are its thumbnail frame's. Nothing is shown when the file has no
 * palette (it could not be read, or it has no visible pixels).
 */
export function ColorSwatches({ entry, enabled }: ColorSwatchesProps) {
  const { data, isPending, isError } = useColorPalette(entry.path, entry.modifiedAtMs, enabled);
  const [copied, setCopied] = useState<string | null>(null);

  useEffect(() => {
    if (copied === null) return;
    const timer = window.setTimeout(() => setCopied(null), COPIED_MS);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const copy = async (hex: string) => {
    try {
      await navigator.clipboard.writeText(hex);
      setCopied(hex);
    } catch {
      setCopied(null);
    }
  };

  if (isError || (data !== undefined && data.length === 0)) return null;
  const colors = data?.slice(0, SHOWN_COLORS);
  const label = isVideoKind(entry.kind) ? "Colors (thumbnail frame)" : "Colors";

  return (
    <div>
      <dt className="text-[11px] text-muted-foreground">{label}</dt>
      <dd className="mt-1.5">
        {isPending || colors === undefined ? (
          <div role="status" aria-label="Reading colors" className="flex gap-1.5">
            {Array.from({ length: SHOWN_COLORS }, (_, index) => (
              <span
                key={index}
                className="size-9 animate-pulse rounded-full bg-foreground/10 motion-reduce:animate-none"
              />
            ))}
          </div>
        ) : (
          <ul aria-label={label} className="flex gap-1.5">
            {colors.map((color) => {
              const isCopied = copied === color.hex;
              return (
                <li key={color.hex} className="flex">
                  <Tip label={isCopied ? "Copied" : color.hex} side="bottom">
                    <button
                      type="button"
                      aria-label={isCopied ? `Copied ${color.hex}` : `Copy ${color.hex}`}
                      onClick={() => void copy(color.hex)}
                      style={{ backgroundColor: color.hex }}
                      className={cn(
                        "group/swatch relative inline-flex size-9 items-center justify-center rounded-full outline-none",
                        // A hairline so white and black swatches keep an edge on any glass.
                        "shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--foreground)_14%,transparent)]",
                        "transition-transform duration-100 ease-out active:scale-95 motion-reduce:transition-none",
                        "focus-visible:ring-2 focus-visible:ring-ring/60",
                      )}
                    >
                      {/* Copy shows on hover or focus; a click turns it into a check, which turns
                          back after a moment. */}
                      <Copy
                        aria-hidden="true"
                        className={cn(
                          ICON,
                          markClass(color.hex),
                          isCopied
                            ? "scale-50 opacity-0 blur-[2px]"
                            : "scale-100 opacity-0 blur-[0px] group-hover/swatch:opacity-100 group-focus-visible/swatch:opacity-100",
                        )}
                      />
                      <Check
                        aria-hidden="true"
                        className={cn(
                          ICON,
                          markClass(color.hex),
                          isCopied
                            ? "scale-100 opacity-100 blur-[0px]"
                            : "scale-50 opacity-0 blur-[2px]",
                        )}
                      />
                    </button>
                  </Tip>
                </li>
              );
            })}
          </ul>
        )}
      </dd>
    </div>
  );
}
