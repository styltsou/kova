import { create } from "zustand";

/** Something the viewer has to do itself, because it owns the open photo's state. */
export interface ViewerCommand {
  kind: "edit" | "trash";
  path: string;
}

interface PaletteState {
  open: boolean;
  viewerCommand: ViewerCommand | null;
  setOpen: (open: boolean) => void;
  requestViewer: (command: ViewerCommand | null) => void;
}

export const INITIAL_PALETTE_STATE = {
  open: false,
  viewerCommand: null,
};

export const usePaletteStore = create<PaletteState>()((set) => ({
  ...INITIAL_PALETTE_STATE,
  setOpen: (open) => set({ open }),
  requestViewer: (viewerCommand) => set({ viewerCommand }),
}));
