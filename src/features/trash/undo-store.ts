import { create } from "zustand";

const MAX_UNDO_BATCHES = 20;

interface UndoState {
  /**
   * Most recent batch last. A batch is one user action (trashing or rotating one or many
   * photos) and is just the opaque tokens Rust issued for it. The frontend never learns, and
   * never needs to supply, which file a token refers to.
   */
  batches: string[][];
  messages: Record<string, string>;
  push: (tokens: string[], message?: string) => void;
  pop: () => string[] | undefined;
  clear: () => void;
}

export const useUndoStore = create<UndoState>()((set, get) => ({
  batches: [],
  messages: {},
  push: (tokens, message) => {
    if (tokens.length === 0) return;
    set((state) => {
      const batches = [...state.batches, tokens].slice(-MAX_UNDO_BATCHES);
      const messages: Record<string, string> = {};
      for (const batch of batches) {
        for (const token of batch) {
          const known = tokens.includes(token) ? message : state.messages[token];
          if (known) messages[token] = known;
        }
      }
      return { batches, messages };
    });
  },
  pop: () => {
    const batches = get().batches;
    const last = batches[batches.length - 1];
    if (!last) return undefined;
    set({ batches: batches.slice(0, -1) });
    return last;
  },
  clear: () => set({ batches: [], messages: {} }),
}));
