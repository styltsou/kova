import { basename } from "@/lib/format";
import { useUIStore } from "@/stores/ui-store";
import type { PathChange } from "@/types/gallery";

/** Remap references to paths Rust actually moved, with component boundaries, in one update. */
export function applyPathChanges(changes: PathChange[]): void {
  if (changes.length === 0) return;
  const remap = (path: string) => {
    const change = changes.find(
      ({ from }) => path === from || path.startsWith(`${from}/`) || path.startsWith(`${from}\\`),
    );
    return change ? change.to + path.slice(change.from.length) : path;
  };
  const nullable = (path: string | null) => (path === null ? null : remap(path));
  const unique = (paths: string[]) => [...new Set(paths.map(remap))];
  useUIStore.setState((state) => ({
    currentFolder: nullable(state.currentFolder),
    restoreFolder: nullable(state.restoreFolder),
    history: state.history.map(remap),
    pinnedFolders: unique(state.pinnedFolders),
    recentFolders: unique(state.recentFolders),
    recentPhotos: state.recentPhotos.map((photo) => {
      const path = remap(photo.path);
      return path === photo.path ? photo : { ...photo, path, name: basename(path) };
    }),
    selectedPaths: unique(state.selectedPaths),
    anchorPath: nullable(state.anchorPath),
    focusedPath: nullable(state.focusedPath),
    viewerPath: nullable(state.viewerPath),
    pendingOpenPath: nullable(state.pendingOpenPath),
  }));
}
