import { GLASS } from "@/lib/glass";
import { cn } from "@/lib/utils";

/** The frosted panel every dropdown and context menu shares. */
export const menuContentClass = cn(
  GLASS,
  "w-max min-w-48 whitespace-nowrap p-1.5 duration-150 ease-out motion-reduce:animate-none",
);

/** One interactive row inside a menu. */
export const menuItemClass =
  "cursor-pointer rounded-sm focus:bg-foreground/[0.08] focus:text-foreground focus:*:[svg]:text-foreground";
