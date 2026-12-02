import { create } from "zustand";
import type { EditProgress } from "@/types/gallery";

interface EditProgressState {
  progress: EditProgress | null;
  set: (progress: EditProgress | null) => void;
}

/** Progress of a batch rotate, fed by the `edit-progress` event and cleared when it finishes. */
export const useEditProgressStore = create<EditProgressState>()((set) => ({
  progress: null,
  set: (progress) => set({ progress }),
}));
