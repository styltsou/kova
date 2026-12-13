import { create } from "zustand";
import type { TrashRequest } from "@/features/trash/actions/trash";

/** Moving this many photos or more to the Trash at once asks first (decided 2026-12-08). */
export const TRASH_CONFIRM_THRESHOLD = 20;

interface TrashConfirmState {
  /** The selection waiting for the user's answer; null when no confirmation is open. */
  request: TrashRequest | null;
  open: (request: TrashRequest) => void;
  close: () => void;
}

export const useTrashConfirmStore = create<TrashConfirmState>()((set) => ({
  request: null,
  open: (request) => set({ request }),
  close: () => set({ request: null }),
}));
