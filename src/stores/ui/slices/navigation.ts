import { parentPath } from "@/lib/format";
import { touchRecent } from "@/stores/ui/slices/library";
import type { Actions, UINavigation, UISet } from "@/stores/ui/state";

const MAX_HISTORY = 50;

/** Where the user is, and how they got there. */
export function navigationSlice(set: UISet): Actions<UINavigation> {
  return {
    navigateTo: (path, options) =>
      set((state) => {
        if (state.currentFolder === path && state.history.length > 0) {
          return state;
        }

        const base = state.history.slice(0, state.historyIndex + 1);
        const next = options?.replace ? [...base.slice(0, -1), path] : [...base, path];
        const history = next.slice(-MAX_HISTORY);

        return {
          currentFolder: path,
          restoreFolder: options?.temporary ? state.restoreFolder : path,
          history,
          historyIndex: history.length - 1,
          restoreScroll: false,
          selectedPaths: [],
          anchorPath: null,
          focusedPath: null,
          viewerPath: null,
          recentFolders: touchRecent(state.recentFolders, path),
        };
      }),
    initializeFolder: (path) =>
      set((state) => {
        const folder = state.currentFolder ?? path;
        if (state.history.length > 0) return state;
        return {
          currentFolder: folder,
          restoreFolder: folder,
          history: [folder],
          historyIndex: 0,
        };
      }),
    goBack: () =>
      set((state) => {
        if (state.historyIndex <= 0) return state;
        const index = state.historyIndex - 1;
        return {
          historyIndex: index,
          restoreScroll: true,
          currentFolder: state.history[index] ?? state.currentFolder,
          restoreFolder: state.history[index] ?? state.restoreFolder,
          selectedPaths: [],
          anchorPath: null,
          focusedPath: null,
          viewerPath: null,
        };
      }),
    goForward: () =>
      set((state) => {
        if (state.historyIndex >= state.history.length - 1) return state;
        const index = state.historyIndex + 1;
        return {
          historyIndex: index,
          restoreScroll: true,
          currentFolder: state.history[index] ?? state.currentFolder,
          restoreFolder: state.history[index] ?? state.restoreFolder,
          selectedPaths: [],
          anchorPath: null,
          focusedPath: null,
          viewerPath: null,
        };
      }),
    goUp: () =>
      set((state) => {
        const parent = state.currentFolder ? parentPath(state.currentFolder) : null;
        if (!parent || !state.currentFolder) return state;

        const base = state.history.slice(0, state.historyIndex + 1);
        const history = [...base, parent].slice(-MAX_HISTORY);
        return {
          currentFolder: parent,
          restoreFolder: parent,
          history,
          historyIndex: history.length - 1,
          restoreScroll: true,
          selectedPaths: [],
          anchorPath: null,
          focusedPath: null,
          viewerPath: null,
          recentFolders: touchRecent(state.recentFolders, parent),
        };
      }),
  };
}
