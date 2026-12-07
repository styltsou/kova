import { create } from "zustand";
import { cancelSearch, isApiError, searchPhotos } from "@/lib/bindings";
import { useUIStore } from "@/stores/ui-store";
import type { ApiError } from "@/types/gallery";
import { SEARCH_MAX_RESULTS, type SearchResults } from "@/types/search";

/**
 * Photo search is a temporary view over the grid (local-retrieval.md §5, decided 2026-12-07).
 * Entering it keeps the folder's selection and focus aside; leaving restores them, with the
 * folder's view and scroll. Results are a snapshot: they change only when a search is sent, apart
 * from photos Kova itself moved to the Trash, which drop out.
 */

export type SearchScope = "folder" | "all";

/** The browsing state kept aside while search is open. */
interface SavedBrowse {
  selectedPaths: string[];
  anchorPath: string | null;
  focusedPath: string | null;
}

export interface SearchState {
  active: boolean;
  /** The text in the field. */
  draft: string;
  scope: SearchScope;
  /** The folder search was opened from: the scope's "This folder and subfolders". */
  folder: string | null;
  /** The newest request sent. Rust refuses anything older. */
  request: number;
  phase: "idle" | "searching" | "done" | "error";
  results: SearchResults | null;
  error: ApiError | null;
  /** Something may have changed since these results (indexing progressed, files changed). */
  outdated: boolean;
  /** Bumped to move keyboard focus into the field. */
  focusField: number;
  saved: SavedBrowse | null;
  /** The setup dialog is open. */
  setupOpen: boolean;
  enter: (folder: string) => void;
  /** Leave search; `restore` brings back the folder's selection and scroll. */
  leave: (restore?: boolean) => void;
  setDraft: (draft: string) => void;
  setScope: (scope: SearchScope) => void;
  /** Send the field's text, or `text` when given. */
  submit: (text?: string) => void;
  /** Run the shown query again (after indexing progressed or files changed). */
  refresh: () => void;
  markOutdated: () => void;
  /** Kova moved these to the Trash: they leave the results. */
  removePaths: (paths: string[]) => void;
  /** Kova rewrote these (rotate, saved edit): their thumbnails must be fetched again. */
  touchPaths: (paths: string[]) => void;
  setSetupOpen: (open: boolean) => void;
}

const IDLE = {
  phase: "idle" as const,
  results: null,
  error: null,
  outdated: false,
};

export const INITIAL_SEARCH_STATE = {
  active: false,
  draft: "",
  scope: "folder" as SearchScope,
  folder: null,
  request: 0,
  focusField: 0,
  saved: null,
  setupOpen: false,
  ...IDLE,
};

function toApiError(error: unknown): ApiError {
  return isApiError(error)
    ? error
    : { code: "internal", message: error instanceof Error ? error.message : String(error) };
}

export const useSearchStore = create<SearchState>()((set, get) => ({
  ...INITIAL_SEARCH_STATE,

  enter: (folder) => {
    const state = get();
    if (state.active) {
      set({ focusField: state.focusField + 1 });
      return;
    }
    const ui = useUIStore.getState();
    set({
      active: true,
      folder,
      saved: {
        selectedPaths: ui.selectedPaths,
        anchorPath: ui.anchorPath,
        focusedPath: ui.focusedPath,
      },
      focusField: state.focusField + 1,
      ...IDLE,
    });
    // Search has its own selection context.
    useUIStore.setState({ selectedPaths: [], anchorPath: null, focusedPath: null });
  },

  leave: (restore = true) => {
    const state = get();
    if (!state.active) return;
    if (state.phase === "searching") void cancelSearch(state.request).catch(() => undefined);
    const saved = state.saved;
    set({ active: false, saved: null, folder: null, ...IDLE });
    if (restore && saved) {
      useUIStore.setState({ ...saved, viewerPath: null, restoreScroll: true });
    }
  },

  setDraft: (draft) => set({ draft }),

  setScope: (scope) => {
    if (get().scope === scope) return;
    set({ scope });
    // A scope change re-runs the query already shown.
    const shown = get().results?.query;
    if (shown) get().submit(shown);
    else if (get().phase === "searching") get().submit();
  },

  refresh: () => {
    const shown = get().results?.query;
    if (shown) get().submit(shown);
  },

  submit: (text) => {
    const state = get();
    const query = (text ?? state.draft).trim();
    if (!state.active || query === "") return;
    const request = state.request + 1;
    set({ request, phase: "searching", error: null });
    useUIStore.setState({ selectedPaths: [], anchorPath: null, focusedPath: null });
    const folder = state.scope === "folder" ? state.folder : null;
    searchPhotos(request, query, folder, SEARCH_MAX_RESULTS).then(
      (results) => {
        if (get().request !== request || !get().active) return;
        set({ phase: "done", results, error: null, outdated: false });
      },
      (error: unknown) => {
        if (get().request !== request || !get().active) return;
        const apiError = toApiError(error);
        // Superseded on the Rust side by a newer request: that one answers.
        if (apiError.code === "cancelled") return;
        set({ phase: "error", error: apiError });
      },
    );
  },

  markOutdated: () => {
    if (get().results && !get().outdated) set({ outdated: true });
  },

  removePaths: (paths) => {
    const results = get().results;
    if (!results || paths.length === 0) return;
    const gone = new Set(paths);
    const hits = results.hits.filter((hit) => !gone.has(hit.path));
    if (hits.length === results.hits.length) return;
    set({ results: { ...results, hits }, outdated: true });
  },

  touchPaths: (paths) => {
    const results = get().results;
    if (!results || paths.length === 0) return;
    const touched = new Set(paths);
    const now = Date.now();
    let changed = false;
    const hits = results.hits.map((hit) => {
      if (!touched.has(hit.path)) return hit;
      changed = true;
      return { ...hit, modifiedAtMs: Math.max(now, hit.modifiedAtMs + 1) };
    });
    if (changed) set({ results: { ...results, hits }, outdated: true });
  },

  setSetupOpen: (setupOpen) => set({ setupOpen }),
}));

// Opening another folder or switching views (sidebar, breadcrumb, Back, Ctrl+1/2, the viewer's
// folder link) leaves search; that navigation already set the selection.
useUIStore.subscribe((state, previous) => {
  if (state.currentFolder !== previous.currentFolder || state.viewMode !== previous.viewMode) {
    useSearchStore.getState().leave(false);
  }
});
