import type { LucideIcon } from "lucide-react";
import type { ActionStep } from "@/features/palette/action-step";
import type { ItemAction } from "@/features/grid/actions/item-actions";
import type { GalleryItem } from "@/features/grid/items";
import type { SpecialDirs } from "@/types/gallery";

export type Mode = "search" | "actions";
/** A choice that opens beside its row instead of acting at once. */
export type PickerKind = "sort" | "theme";
/** What the popover beside a row or a search result holds. */
export type Picker =
  | { kind: PickerKind }
  /** A folder's or photo's own actions (Alt+Enter on a search result). */
  | { kind: "item"; title: string; actions: ItemAction[] };

export interface PickerRow {
  value: string;
  label: string;
  icon?: LucideIcon;
  current?: boolean;
  destructive?: boolean;
  /** Set apart from the rows before it by a divider. */
  divided?: boolean;
  disabled?: boolean;
  /** Opens a dialog, which then keeps the keyboard. */
  opens?: boolean;
  step?: ActionStep;
  run: () => void;
}

export interface CommandPaletteProps {
  /** What the grid (or viewer) is stepping through. */
  items: GalleryItem[];
  /** The current folder's subfolders, when its listing is loaded. */
  subfolders: string[];
  dirs: SpecialDirs | undefined;
  onOpenFolder: (path: string) => void;
  onOpenFolderDialog: () => void;
}

export interface Row {
  value: string;
  run: () => void;
}

export interface ActiveStep {
  action: ActionStep;
  value: string;
  source: "command" | "picker";
}

export interface Anchor {
  /** The row's top, right edge and height, from the palette's top-left corner. */
  top: number;
  right: number;
  height: number;
  /** Where the palette sits in the window, for keeping the popover inside it. */
  frameLeft: number;
  frameTop: number;
}
