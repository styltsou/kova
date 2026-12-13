import type { Actions, UIGet, UISet, UIViewer } from "@/stores/ui/state";

/** The photo shown over the grid. */
export function viewerSlice(set: UISet, get: UIGet): Actions<UIViewer> {
  return {
    // Opening or stepping through the viewer moves the grid's focus (not its selection) to the
    // image being shown, so closing the viewer returns to the same place. Viewing a photo
    // never checks it.
    openViewer: (path, preview = null) =>
      set({ viewerPath: path, focusedPath: path, viewerPreview: preview }),
    closeViewer: () => set({ viewerPath: null, viewerPreview: null }),
    openTarget: (folder, file) => {
      get().navigateTo(folder, { temporary: file !== null });
      set({ viewerPath: null, pendingOpenPath: file });
    },
    clearPendingOpen: () => set({ pendingOpenPath: null }),
  };
}
