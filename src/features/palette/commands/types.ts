import type { LucideIcon } from "lucide-react";
import type { GalleryItem } from "@/features/grid/items";
import type { ActionStep } from "@/features/palette/action-step";
import type { SearchStatus } from "@/types/search";

export interface Command {
  id: string;
  label: string;
  /** Other words that find it when typed. */
  keywords?: string[];
  icon: LucideIcon;
  /** Space-separated keys, as `Shortcut` draws them. */
  keys?: string;
  destructive?: boolean;
  /** Only listed once something is typed. */
  searchOnly?: boolean;
  /** The command puts the keyboard somewhere itself (a field or a dialog). */
  takesFocus?: boolean;
  /** Opens a list inside the palette instead of closing it. */
  picker?: "sort" | "theme";
  /** Collects a name or confirmation in the palette. */
  step?: ActionStep;
  /** Asks for more in a dialog before doing anything. */
  opens?: boolean;
  run?: () => void;
}

export interface CommandGroup {
  heading: string;
  /** What the group's commands act on, shown beside its heading. */
  subject?: string;
  commands: Command[];
}

export interface CommandContext {
  /** What the grid (or viewer) is stepping through. */
  items: GalleryItem[];
  searchStatus: SearchStatus | undefined;
  flatteningPaths: readonly string[];
  onOpenFolderDialog: () => void;
}
