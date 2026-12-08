import { create } from "zustand";

export type FolderActionKind = "create" | "rename" | "renameMedia" | "flatten" | "trash";
export interface FolderAction {
  kind: FolderActionKind;
  path: string;
  name: string;
}

export interface FolderActionRequest extends FolderAction {
  id: number;
  kind: Exclude<FolderActionKind, "flatten">;
}

interface FolderActionState {
  request: FolderActionRequest | null;
  flatteningPaths: string[];
  beginFlatten: (path: string) => boolean;
  finishFlatten: (path: string) => void;
  open: (kind: FolderActionRequest["kind"], path: string, name: string) => void;
  close: () => void;
}

let nextId = 0;
export const useFolderActionStore = create<FolderActionState>()((set, get) => ({
  request: null,
  flatteningPaths: [],
  beginFlatten: (path) => {
    if (get().flatteningPaths.includes(path)) return false;
    set((state) => ({ flatteningPaths: [...state.flatteningPaths, path] }));
    return true;
  },
  finishFlatten: (path) =>
    set((state) => ({
      flatteningPaths: state.flatteningPaths.filter((pending) => pending !== path),
    })),
  open: (kind, path, name) => set({ request: { id: ++nextId, kind, path, name } }),
  close: () => set({ request: null }),
}));
