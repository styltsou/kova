import type { Actions, UISelection, UISet } from "@/stores/ui/state";

/** The checked tiles in the grid. */
export function selectionSlice(set: UISet): Actions<UISelection> {
  return {
    setFocusedPath: (focusedPath) => set({ focusedPath }),
    selectOnly: (path) => set({ selectedPaths: [path], anchorPath: path }),
    toggleSelection: (path) =>
      set((state) => ({
        selectedPaths: state.selectedPaths.includes(path)
          ? state.selectedPaths.filter((entry) => entry !== path)
          : [...state.selectedPaths, path],
        anchorPath: path,
      })),
    selectRange: (paths) =>
      set((state) => ({
        selectedPaths: paths,
        anchorPath: state.anchorPath ?? paths[0] ?? null,
      })),
    selectAll: (paths) => set({ selectedPaths: paths, anchorPath: paths[0] ?? null }),
    clearSelection: () => set({ selectedPaths: [], anchorPath: null }),
    pruneSelection: (existingPaths) =>
      set((state) => {
        const existing = new Set(existingPaths);
        const selectedPaths = state.selectedPaths.filter((path) => existing.has(path));
        const anchorPath =
          state.anchorPath && existing.has(state.anchorPath) ? state.anchorPath : null;

        if (
          selectedPaths.length === state.selectedPaths.length &&
          anchorPath === state.anchorPath
        ) {
          return state;
        }

        return { selectedPaths, anchorPath };
      }),
  };
}
