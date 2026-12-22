/**
 * Menu and tooltip surface: mostly opaque popover colour over a lightly blurred backdrop, a
 * hairline ring and a soft shadow. Deliberately restrained: no gloss, no inner highlight, and
 * only enough translucency to feel part of the window. Uses the existing theme tokens.
 */
export const GLASS =
  "bg-popover/90 text-popover-foreground backdrop-blur-md backdrop-saturate-125 ring-1 ring-foreground/10 shadow-[0_2px_8px_-2px_rgb(0_0_0/0.12)]";

/**
 * The backdrop every floating glass surface shares: a wide blur, so the photo behind becomes
 * frost rather than a smeared copy of itself, with its colour pushed up and a touch of light (a
 * touch of shade in dark mode). The pushed colour is what keeps a thin fill from looking milky.
 * The fills over it (50%, 55% in dark mode) keep 12 px text at 4.5:1 or better over a white,
 * black or vivid photo (docs/perf.md, 2026-12-22).
 */
const GLASS_BACKDROP =
  "backdrop-blur-[20px] backdrop-saturate-[1.8] backdrop-brightness-[1.04] dark:backdrop-brightness-[0.85]";

/** The grain and top sheen from `--glass-texture` in `theme.css`, drawn over the fill. */
const GLASS_TEXTURE = "bg-[image:var(--glass-texture)]";

/**
 * The edge and lift of a floating glass surface, as before the 2026-12-22 rework: light catches
 * the top edge, and a fainter rim runs round the rest, so the edge is uneven like real glass. Both
 * lie on the surface's own edge. No dark outline outside it: that drew an even ring round the fill
 * and made the rim look set in. Only a wide, soft shadow lifts the surface off a busy picture.
 */
const GLASS_EDGE = [
  "shadow-[inset_0_1px_0_rgb(255_255_255/0.5),inset_0_0_0_1px_rgb(255_255_255/0.18),0_1px_3px_rgb(0_0_0/0.12),0_8px_24px_-8px_rgb(0_0_0/0.2)]",
  "dark:shadow-[inset_0_1px_0_rgb(255_255_255/0.12),inset_0_0_0_1px_rgb(255_255_255/0.06),0_1px_3px_rgb(0_0_0/0.3),0_8px_24px_-8px_rgb(0_0_0/0.45)]",
].join(" ");

/**
 * Frosted glass for controls that float over a photo: the name pills on grid tiles, the
 * viewer's zoom island, arrows and rail, and the editor's bars. Clearer than `GLASS`, with a rim
 * of light brightest at the top so the edge reads against any picture. Add the shape and text
 * yourself.
 */
export const FLOATING_GLASS = [
  "bg-background/50 dark:bg-background/55",
  GLASS_BACKDROP,
  GLASS_TEXTURE,
  GLASS_EDGE,
].join(" ");

/**
 * The same frost on an edge-docked bar: light catches its top, without an enclosing rim, and its
 * shadow falls upward onto the picture.
 */
export const DOCKED_GLASS = [
  "bg-background/50 dark:bg-background/55",
  GLASS_BACKDROP,
  GLASS_TEXTURE,
  "shadow-[inset_0_1px_0_rgb(255_255_255/0.45),0_-8px_24px_-8px_rgb(0_0_0/0.2)]",
  "dark:shadow-[inset_0_1px_0_rgb(255_255_255/0.12),0_-8px_24px_-8px_rgb(0_0_0/0.45)]",
].join(" ");

/**
 * Hover tint for a round or pill button in `FLOATING_GLASS`: a 14% layer of the text colour over
 * the glass, keeping its grain, so the change shows against any photo (a lighter or darker glass
 * would not). Written out in full, like `GLASS_HOVER`, so Tailwind finds the class.
 */
export const FLOATING_GLASS_HOVER =
  "hover:bg-[image:linear-gradient(color-mix(in_oklab,var(--foreground)_14%,transparent),color-mix(in_oklab,var(--foreground)_14%,transparent)),var(--glass-texture)]";

/** The same 14% hover for a button in `GLASS`, which has no grain. */
export const GLASS_HOVER =
  "hover:bg-[image:linear-gradient(color-mix(in_oklab,var(--foreground)_14%,transparent),color-mix(in_oklab,var(--foreground)_14%,transparent))]";

/**
 * Glass for an error card in the viewer: `FLOATING_GLASS` with a red tint (14% of the theme's
 * destructive colour in the fill, a 32% hairline edge). It stays translucent, so it still reads as
 * the same family as the other floating controls rather than an opaque alert box. Add the shape,
 * padding and text yourself; use `text-destructive` for the icon.
 */
export const ERROR_GLASS = [
  "bg-[color-mix(in_oklab,var(--destructive)_14%,color-mix(in_oklab,var(--background)_68%,transparent))]",
  GLASS_BACKDROP,
  GLASS_TEXTURE,
  "shadow-[inset_0_1px_0_rgb(255_255_255/0.4),inset_0_0_0_1px_color-mix(in_oklab,var(--destructive)_32%,transparent),0_1px_3px_rgb(0_0_0/0.12),0_8px_24px_-8px_rgb(0_0_0/0.2)]",
  "dark:shadow-[inset_0_1px_0_rgb(255_255_255/0.12),inset_0_0_0_1px_color-mix(in_oklab,var(--destructive)_32%,transparent),0_1px_3px_rgb(0_0_0/0.3),0_8px_24px_-8px_rgb(0_0_0/0.45)]",
].join(" ");

/**
 * `FLOATING_GLASS` filled with the accent, for the selection pill: the same edge, and only a
 * little less see-through than the neutral glass so white text stays readable. Use white text.
 */
export const ACCENT_GLASS = ["bg-kova-accent/65", GLASS_BACKDROP, GLASS_TEXTURE, GLASS_EDGE].join(
  " ",
);

/** `FLOATING_GLASS` tinted red, for a destructive button. Use `text-destructive`. */
export const DESTRUCTIVE_GLASS = [
  "bg-[color-mix(in_oklab,color-mix(in_oklab,var(--destructive)_30%,var(--background))_60%,transparent)]",
  GLASS_BACKDROP,
  GLASS_TEXTURE,
  GLASS_EDGE,
].join(" ");

/** Hover for a `DESTRUCTIVE_GLASS` button: a 16% layer of the red over the glass and its grain. */
export const DESTRUCTIVE_GLASS_HOVER =
  "hover:bg-[image:linear-gradient(color-mix(in_oklab,var(--destructive)_16%,transparent),color-mix(in_oklab,var(--destructive)_16%,transparent)),var(--glass-texture)]";
