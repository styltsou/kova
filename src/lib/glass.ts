/**
 * Menu and tooltip surface: mostly opaque popover colour over a lightly blurred backdrop, a
 * hairline ring and a soft shadow. Deliberately restrained: no gloss, no inner highlight, and
 * only enough translucency to feel part of the window. Uses the existing theme tokens.
 */
export const GLASS =
  "bg-popover/90 text-popover-foreground backdrop-blur-md backdrop-saturate-125 ring-1 ring-foreground/10 shadow-[0_2px_8px_-2px_rgb(0_0_0/0.12)]";
