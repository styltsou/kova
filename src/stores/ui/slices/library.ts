import { basename } from "@/lib/format";
import type { Actions, UILibrary, UISet } from "@/stores/ui/state";

// Retain more than the sidebar displays so hidden folders do not displace visible ones.
export const MAX_RECENT_FOLDERS = 30;

/** More than the palette shows, so hidden videos or missing files still leave it full. */
export const MAX_RECENT_PHOTOS = 24;

export function touchRecent(recent: string[], path: string): string[] {
  return [path, ...recent.filter((entry) => entry !== path)].slice(0, MAX_RECENT_FOLDERS);
}

/** Folders and photos the user has seen, and what Kova did to them since. */
export function librarySlice(set: UISet): Actions<UILibrary> {
  return {
    recordFolderOpened: (path) =>
      set((state) => ({ recentFolders: touchRecent(state.recentFolders, path) })),
    recordPhotoOpened: (entry) =>
      set((state) => ({
        recentPhotos: [
          entry,
          ...state.recentPhotos.filter((photo) => photo.path !== entry.path),
        ].slice(0, MAX_RECENT_PHOTOS),
      })),
    forgetPhotos: (paths) =>
      set((state) => ({
        recentPhotos: state.recentPhotos.filter((photo) => !paths.includes(photo.path)),
      })),
    movePhotoPaths: (moves) =>
      set((state) => ({
        recentPhotos: state.recentPhotos.map((photo) => {
          const move = moves.find((entry) => entry.from === photo.path);
          return move ? { ...photo, path: move.to, name: basename(move.to) } : photo;
        }),
      })),
    touchPhotos: (paths) =>
      set((state) => ({
        recentPhotos: state.recentPhotos.map((photo) =>
          paths.includes(photo.path)
            ? { ...photo, modifiedAtMs: Math.max(Date.now(), photo.modifiedAtMs + 1) }
            : photo,
        ),
      })),
    removeRecentFolder: (path) =>
      set((state) => ({ recentFolders: state.recentFolders.filter((entry) => entry !== path) })),
    togglePinned: (path) =>
      set((state) => ({
        pinnedFolders: state.pinnedFolders.includes(path)
          ? state.pinnedFolders.filter((entry) => entry !== path)
          : [...state.pinnedFolders, path],
      })),
  };
}
