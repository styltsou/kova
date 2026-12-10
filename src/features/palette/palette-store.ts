import { create } from "zustand";

/** Something the viewer has to do itself, because it owns the open photo's state. */
export interface ViewerCommand {
  kind: "edit" | "trash";
  path: string;
}

interface PaletteState {
  open: boolean;
  busy: boolean;
  viewerCommand: ViewerCommand | null;
  setOpen: (open: boolean) => void;
  setBusy: (busy: boolean) => void;
  requestViewer: (command: ViewerCommand | null) => void;
}

export const INITIAL_PALETTE_STATE = {
  open: false,
  busy: false,
  viewerCommand: null,
};

export const usePaletteStore = create<PaletteState>()((set, get) => ({
  ...INITIAL_PALETTE_STATE,
  setOpen: (open) => {
    if (open || !get().busy) set({ open });
  },
  setBusy: (busy) => set({ busy }),
  requestViewer: (viewerCommand) => set({ viewerCommand }),
}));
