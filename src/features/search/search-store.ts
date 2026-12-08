import { create } from "zustand";
import { cancelSearch, isApiError, searchPhotos } from "@/lib/bindings";
import { useUIStore } from "@/stores/ui-store";
import type { ApiError } from "@/types/gallery";
import { SEARCH_MAX_RESULTS, type SearchResults } from "@/types/search";

/**
 * Folder search is a field over the grid, not a view of its own (decided 2026-12-08, replacing
 * the T6 search view). Opening it changes nothing below: the folder's grid stays until results
 * arrive. Results then take the grid's place with their own selection; the folder's selection and
 * focus are kept aside and restored, with its scroll, when the results are cleared. It always
 * searches the folder it was opened over and its subfolders. Results are a snapshot: they change
 * only when a search is sent, apart from photos Kova itself moved to the Trash, which drop out.
 */

/** The browsing state kept aside while results are shown. */
interface SavedBrowse {
  selectedPaths: string[];
  anchorPath: string | null;
  focusedPath: string | null;
}

export interface SearchState {
  /** The search field is open. */
  active: boolean;
  /** The text in the field. */
  draft: string;
  /** The folder search was opened over: it searches this folder and its subfolders. */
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
  /** The next request number, for a search sent from elsewhere (the command palette). */
  claimRequest: () => number;
  /** Close the field; `restore` brings back the folder's selection and scroll. */
  leave: (restore?: boolean) => void;
  /** Back to the folder's grid, keeping the field open. */
  clearResults: () => void;
  /** Emptying the field also clears the results. */
  setDraft: (draft: string) => void;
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

/** Results take the grid's place; a folder no searchable folder covers keeps its grid. */
export function resultsShown(state: Pick<SearchState, "results">): boolean {
  return state.results !== null && state.results.coverage.kind !== "none";
}

export const useSearchStore = create<SearchState>()((set, get) => {
  /** The first time results replace the folder's grid, its selection is kept aside. */
  const keepBrowseAside = () => {
    if (get().saved) return;
    const ui = useUIStore.getState();
    set({
      saved: {
        selectedPaths: ui.selectedPaths,
        anchorPath: ui.anchorPath,
        focusedPath: ui.focusedPath,
      },
    });
    useUIStore.setState({ selectedPaths: [], anchorPath: null, focusedPath: null });
  };

  /**
   * Drop the results, and any search still running, and go back to the folder's grid. `restore`
   * brings back the folder's selection and scroll.
   */
  const endResults = (restore: boolean) => {
    const state = get();
    const running = state.phase === "searching";
    if (running) void cancelSearch(state.request).catch(() => undefined);
    // A newer request number makes an answer still on its way stale.
    set({ ...IDLE, saved: null, request: running ? state.request + 1 : state.request });
    if (restore && state.saved) {
      useUIStore.setState({ ...state.saved, viewerPath: null, restoreScroll: true });
    }
  };

  return {
    ...INITIAL_SEARCH_STATE,

    enter: (folder) => {
      const state = get();
      if (state.active) {
        set({ focusField: state.focusField + 1 });
        return;
      }
      set({
        active: true,
        folder,
        draft: "",
        saved: null,
        focusField: state.focusField + 1,
        ...IDLE,
      });
    },

    leave: (restore = true) => {
      if (!get().active) return;
      endResults(restore);
      set({ active: false, folder: null, draft: "" });
    },

    clearResults: () => endResults(true),

    claimRequest: () => {
      const state = get();
      const request = state.request + 1;
      // Rust drops the field's own search for the newer one, so it stops waiting for it.
      const interrupted = state.phase === "searching";
      set({ request, ...(interrupted ? { phase: state.results ? "done" : "idle" } : {}) });
      return request;
    },

    setDraft: (draft) => {
      set({ draft });
      const state = get();
      if (draft.trim() === "" && (state.results !== null || state.phase !== "idle")) {
        endResults(true);
      }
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
      // A new search over shown results starts their selection afresh.
      if (resultsShown(state)) {
        useUIStore.setState({ selectedPaths: [], anchorPath: null, focusedPath: null });
      }
      searchPhotos(request, query, state.folder, SEARCH_MAX_RESULTS).then(
        (results) => {
          if (get().request !== request || !get().active) return;
          if (results.coverage.kind === "none") {
            // Not searchable: the folder's grid stays, and the field says so.
            const saved = get().saved;
            set({ phase: "done", results, error: null, outdated: false, saved: null });
            if (saved) useUIStore.setState({ ...saved, viewerPath: null, restoreScroll: true });
            return;
          }
          set({ phase: "done", results, error: null, outdated: false });
          keepBrowseAside();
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
  };
});

// Opening another folder or switching views (sidebar, breadcrumb, Back, Ctrl+1, the viewer's
// folder link) closes search; that navigation already set the selection.
useUIStore.subscribe((state, previous) => {
  if (state.currentFolder !== previous.currentFolder || state.viewMode !== previous.viewMode) {
    useSearchStore.getState().leave(false);
  }
});
