import { Monitor, Moon, Sun } from "lucide-react";
import { cn } from "@/lib/utils";
import type { ThemeMode } from "@/types/gallery";
import type { Command } from "@/features/palette/commands/types";
import type { Mode, PickerKind } from "@/features/palette/types";

/** Folders and photos share one grid: a row of folders, then up to three rows of photos. */
export const COLUMNS = 4;
export const MAX_FOLDERS = COLUMNS;
export const MAX_PHOTOS = COLUMNS * 3;
/** Photos found by name, per strength (strong, then the rest). */
export const MAX_NAME_PHOTOS = COLUMNS * 2;
/** The loading skeleton fills two rows; results can still fill three. */
export const SKELETON_PHOTOS = COLUMNS * 2;
/** Asked of each search: enough to fill the rows above once some are left out. */
export const PALETTE_NAME_LIMIT = 24;
export const PALETTE_PHOTO_LIMIT = MAX_PHOTOS;

/** The two cards (search field, results) are the same raised surface with a glass edge. */
export const CARD =
  "relative overflow-hidden rounded-xl text-foreground shadow-[0_8px_16px_-4px_rgb(0_0_0/0.1),0_28px_56px_-12px_rgb(0_0_0/0.28)] ring-1 ring-foreground/10 after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:shadow-[inset_0_1px_0_rgb(255_255_255/0.5),inset_0_0_0_1px_rgb(255_255_255/0.25)] dark:shadow-[0_28px_56px_-12px_rgb(0_0_0/0.65)] dark:after:shadow-[inset_0_1px_0_rgb(255_255_255/0.12),inset_0_0_0_1px_rgb(255_255_255/0.08)]";

export const MODE_TEXT: Record<Mode, { title: string; chip: string; placeholder: string }> = {
  search: { title: "Search", chip: "", placeholder: "Search folders, or describe a photo…" },
  actions: { title: "Actions", chip: "Actions", placeholder: "Search actions…" },
};

export const PICKER_TITLE: Record<PickerKind, string> = { sort: "Sort by", theme: "Change theme" };
/** The popover's width (w-60), for keeping it inside the window. */
export const PICKER_WIDTH = 240;
export const PICKER_EXIT_MS = 100;
/** A pause longer than this starts the type-ahead afresh. */
export const TYPE_AHEAD_MS = 1000;

export const THEME_OPTIONS: { value: ThemeMode; label: string; icon: typeof Sun }[] = [
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
  { value: "system", label: "System", icon: Monitor },
];

/** Whether choosing the command leads to a list or a dialog rather than acting at once. */
export const leadsOn = (command: Command) => Boolean(command.step || command.picker || command.opens);

export const groupClass =
  "[&_[cmdk-group-heading]]:px-3 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:pb-1.5 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-muted-foreground";

export const gridClass =
  "[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pb-2 [&_[cmdk-group-items]]:grid [&_[cmdk-group-items]]:grid-cols-4 [&_[cmdk-group-items]]:gap-4 [&_[cmdk-group-items]]:px-2 [&_[cmdk-group-items]]:pb-1";

// No transition: a fading row scrolling away from the held highlight reads as a smear.
/** On the highlighted row, key chips step up so they stay readable over its tint. */
export const SELECTED_KBD =
  "data-[selected=true]:[&_[data-slot=kbd]]:bg-foreground/[0.13] data-[selected=true]:[&_[data-slot=kbd]]:text-foreground/90 dark:data-[selected=true]:[&_[data-slot=kbd]]:bg-foreground/[0.18] dark:data-[selected=true]:[&_[data-slot=kbd]]:text-foreground dark:data-[selected=true]:[&_[data-slot=kbd]]:ring-foreground/[0.06]";

export const itemClass = cn(
  "group/item flex min-h-10 cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-[14px] outline-hidden select-none data-[selected=true]:bg-foreground/[0.08]",
  SELECTED_KBD,
);

export const iconClass = "size-[18px] shrink-0 text-muted-foreground";
