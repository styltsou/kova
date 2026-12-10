/**
 * Menu and tooltip surface: mostly opaque popover colour over a lightly blurred backdrop, a
 * hairline ring and a soft shadow. Deliberately restrained: no gloss, no inner highlight, and
 * only enough translucency to feel part of the window. Uses the existing theme tokens.
 */
export const GLASS =
  "bg-popover/90 text-popover-foreground backdrop-blur-md backdrop-saturate-125 ring-1 ring-foreground/10 shadow-[0_2px_8px_-2px_rgb(0_0_0/0.12)]";

/** The inner highlight and soft shadow every floating glass surface shares, tinted or not. */
const GLASS_EDGE = [
  "shadow-[inset_0_1px_0_rgb(255_255_255/0.5),inset_0_0_0_1px_rgb(255_255_255/0.25),0_1px_3px_rgb(0_0_0/0.15)]",
  "dark:shadow-[inset_0_1px_0_rgb(255_255_255/0.12),inset_0_0_0_1px_rgb(255_255_255/0.08),0_1px_3px_rgb(0_0_0/0.3)]",
].join(" ");

/**
 * Frosted glass for controls that float over a photo: the name pills on grid tiles, and the
 * viewer's counter, zoom island and arrows. Clearer than `GLASS`, with an inner highlight so the
 * edge reads against any picture. Add the shape and text yourself.
 */
export const FLOATING_GLASS = [
  "bg-background/60 backdrop-blur-md backdrop-saturate-150",
  GLASS_EDGE,
].join(" ");

/** The same frost on an edge-docked bar: light catches its top, without an enclosing rim. */
export const DOCKED_GLASS = [
  "bg-background/60 backdrop-blur-md backdrop-saturate-150",
  "shadow-[inset_0_1px_0_rgb(255_255_255/0.3)] dark:shadow-[inset_0_1px_0_rgb(255_255_255/0.1)]",
].join(" ");

/**
 * Hover tint for a round or pill button in `FLOATING_GLASS`: a 14% layer of the text colour over
 * the glass, so the change shows against any photo (a lighter or darker glass would not).
 */
export const FLOATING_GLASS_HOVER =
  "hover:bg-[linear-gradient(color-mix(in_oklab,var(--foreground)_14%,transparent),color-mix(in_oklab,var(--foreground)_14%,transparent))]";

/**
 * Glass for an error card in the viewer: `FLOATING_GLASS` with a red tint (14% of the theme's
 * destructive colour in the fill, a 32% hairline edge). It stays translucent, so it still reads as
 * the same family as the other floating controls rather than an opaque alert box. Add the shape,
 * padding and text yourself; use `text-destructive` for the icon.
 */
export const ERROR_GLASS = [
  "bg-[color-mix(in_oklab,var(--destructive)_14%,color-mix(in_oklab,var(--background)_72%,transparent))] backdrop-blur-md backdrop-saturate-150",
  "shadow-[inset_0_1px_0_rgb(255_255_255/0.3),inset_0_0_0_1px_color-mix(in_oklab,var(--destructive)_32%,transparent),0_1px_3px_rgb(0_0_0/0.15)]",
].join(" ");

/**
 * `FLOATING_GLASS` filled with the accent, for the selection pill: the same edge, and only a
 * little less see-through than the neutral glass so white text stays readable. Use white text.
 */
export const ACCENT_GLASS = [
  "bg-kova-accent/65 backdrop-blur-md backdrop-saturate-150",
  GLASS_EDGE,
].join(" ");

/** `FLOATING_GLASS` tinted red, for a destructive button. Use `text-destructive`. */
export const DESTRUCTIVE_GLASS = [
  "bg-[color-mix(in_oklab,color-mix(in_oklab,var(--destructive)_30%,var(--background))_65%,transparent)] backdrop-blur-md backdrop-saturate-150",
  GLASS_EDGE,
].join(" ");
