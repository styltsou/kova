import { create } from "zustand";
import {
  fieldSearchOptions,
  startFieldSearch,
  type FieldAnswer,
} from "@/features/search/field-search";
import { wordsToSearch } from "@/features/search/color-query";
import { SEARCH_STATUS_KEY } from "@/features/search/status-key";
import { queryClient } from "@/lib/query/query-client";
import { isPathInside } from "@/lib/format";
import { useUIStore } from "@/stores/ui-store";
import type { SearchStatus } from "@/types/search";

/**
 * Folder search is a field over the grid, not a view of its own (decided 2026-12-08, replacing
 * the T6 search view). Opening it changes nothing below: the folder's grid stays until results
 * arrive. Results then take the grid's place with their own selection; the folder's selection and
 * focus are kept aside and restored, with its scroll, when the results are cleared. It always
 * searches the folder it was opened over and its subfolders, the palette's search scoped to it
 * (decided 2026-12-09): names as you type, meaning after a pause or on Enter. Colors typed as hex
 * codes become pills and search too, with or without AI Search (color T5, 2026-12-12; see
 * `field-search.ts`). Results change only when a search runs, apart from photos Kova itself moved
 * to the Trash, which drop out.
 */

/**
 * Words can search `folder`: a model is installed and a searchable folder covers it, or part of
 * it. Read from the cached status, which opening the field fetched.
 */
export function wordsSearchable(status: SearchStatus | undefined, folder: string | null): boolean {
  if (status?.model.state !== "installed" || folder === null) return false;
  return status.folders.some(
    (entry) => isPathInside(folder, entry.path) || isPathInside(entry.path, folder),
  );
}

/** The browsing state kept aside while results are shown. */
interface SavedBrowse {
  selectedPaths: string[];
  anchorPath: string | null;
  focusedPath: string | null;
}

export interface SearchState {
  /** The search field is open. */
  active: boolean;
  /** The text in the field: the words. */
  draft: string;
  /** The colors in the field, as pills (`#rrggbb`), in typed order. */
  colors: string[];
  /** The folder search was opened over: it searches this folder and its subfolders. */
  folder: string | null;
  /** What the search found, kept until the next search's names arrive. */
  answer: FieldAnswer | null;
  /** A search is running (names or the model have not answered). */
  searching: boolean;
  /** Something may have changed since these results (indexing progressed, files changed). */
  outdated: boolean;
  /** Bumped to move keyboard focus into the field. */
  focusField: number;
  /** Where the text cursor goes when it does: the words selected, or after them. */
  fieldCursor: "select" | "end";
  saved: SavedBrowse | null;
  /** The setup dialog is open. */
  setupOpen: boolean;
  enter: (folder: string) => void;
  /** Back to the field from the results, the cursor after the words (T6b). */
  returnToField: () => void;
  /** Close the field; `restore` brings back the folder's selection and scroll. */
  leave: (restore?: boolean) => void;
  /** Back to the folder's grid, keeping the field open. */
  clearResults: () => void;
  /** Searches as you type; emptying the field clears the results. Keeps the colors. */
  setDraft: (draft: string) => void;
  /** Change the words and the colors together; emptying both clears the results. */
  edit: (draft: string, colors: string[], now?: boolean) => void;
  /** Search the field's words and colors, or `text` when given, asking the model at once. */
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
  answer: null,
  searching: false,
  outdated: false,
};

export const INITIAL_SEARCH_STATE = {
  active: false,
  draft: "",
  colors: [] as string[],
  folder: null,
  focusField: 0,
  fieldCursor: "select" as "select" | "end",
  saved: null,
  setupOpen: false,
  ...IDLE,
};

/**
 * Results take the grid's place once there is something to show, or once the search is over. A
 * folder no searchable folder covers keeps its grid.
 */
export function resultsShown(state: Pick<SearchState, "answer">): boolean {
  const answer = state.answer;
  if (!answer) return false;
  if (answer.colors.length > 0) {
    return (answer.colored?.hits.length ?? 0) > 0 || !answer.searching;
  }
  if (answer.photos?.coverage.kind === "none") return false;
  const found =
    (answer.names?.folders.length ?? 0) +
    (answer.names?.files.length ?? 0) +
    (answer.photos?.hits.length ?? 0);
  return found > 0 || !answer.searching;
}

/** `answer` with `change` applied to every file it found, by name, meaning and color. */
function mapFiles(
  answer: FieldAnswer,
  change: <T extends { path: string; modifiedAtMs: number }>(files: T[]) => T[],
): FieldAnswer {
  return {
    ...answer,
    names: answer.names ? { ...answer.names, files: change(answer.names.files) } : null,
    photos: answer.photos ? { ...answer.photos, hits: change(answer.photos.hits) } : null,
    colored: answer.colored ? { ...answer.colored, hits: change(answer.colored.hits) } : null,
  };
}

function sameColors(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((color, index) => color === b[index]);
}

export const useSearchStore = create<SearchState>()((set, get) => {
  /** Withdraws the running search. */
  let stop: (() => void) | null = null;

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
    stop?.();
    stop = null;
    set({ ...IDLE, saved: null });
    if (restore && state.saved) {
      useUIStore.setState({ ...state.saved, viewerPath: null, restoreScroll: true });
    }
  };

  /**
   * Search `text` and `colors` in the field's folder; `now` asks the model without the pause.
   * Words alone that cannot search here (AI Search not set up) search nothing: the field says so.
   */
  const run = (text: string, colors: string[], now: boolean) => {
    const state = get();
    // Text that is only a hex code on its way searches nothing yet (Enter searches it as it is).
    const query = (now ? text : wordsToSearch(text)).trim();
    if (!state.active || state.folder === null || (query === "" && colors.length === 0)) return;
    const status = queryClient.getQueryData<SearchStatus>(SEARCH_STATUS_KEY);
    const words =
      colors.length === 0
        ? status?.model.state === "installed"
        : wordsSearchable(status, state.folder);
    if (colors.length === 0 && !words) {
      if (state.answer !== null || state.searching) endResults(true);
      return;
    }
    stop?.();
    // A new search over shown results starts their selection afresh.
    if (resultsShown(state)) {
      useUIStore.setState({ selectedPaths: [], anchorPath: null, focusedPath: null });
    }
    set({ searching: true });
    stop = startFieldSearch(
      query,
      colors,
      fieldSearchOptions(state.folder, { words, now, keep: state.answer?.photos ?? null }),
      (answer) => {
        if (!get().active) return;
        set({ answer, searching: answer.searching, outdated: false });
        if (
          answer.colors.length === 0 &&
          answer.photos?.coverage.kind === "none" &&
          !answer.searching
        ) {
          // Not searchable: the folder's grid stays, and the field says so.
          const saved = get().saved;
          set({ saved: null });
          if (saved) useUIStore.setState({ ...saved, viewerPath: null, restoreScroll: true });
        } else if (resultsShown(get())) {
          keepBrowseAside();
        }
      },
    );
  };

  return {
    ...INITIAL_SEARCH_STATE,

    enter: (folder) => {
      const state = get();
      if (state.active) {
        set({ focusField: state.focusField + 1, fieldCursor: "select" });
        return;
      }
      set({
        active: true,
        folder,
        draft: "",
        colors: [],
        saved: null,
        focusField: state.focusField + 1,
        fieldCursor: "select",
        ...IDLE,
      });
    },

    returnToField: () => {
      const state = get();
      if (state.active) set({ focusField: state.focusField + 1, fieldCursor: "end" });
    },

    leave: (restore = true) => {
      if (!get().active) return;
      endResults(restore);
      set({ active: false, folder: null, draft: "", colors: [] });
    },

    clearResults: () => endResults(true),

    setDraft: (draft) => get().edit(draft, get().colors),

    edit: (draft, colors, now) => {
      const previous = get();
      const wordsChanged = draft.trim() !== previous.draft.trim();
      const colorsChanged = !sameColors(colors, previous.colors);
      set({ draft, colors });
      const state = get();
      if (draft.trim() === "" && colors.length === 0) {
        if (state.answer !== null || state.searching) endResults(true);
      } else if (wordsChanged || colorsChanged) {
        // Colors search at once; words keep their pause while they are being typed.
        run(draft, colors, now ?? !wordsChanged);
      }
    },

    refresh: () => {
      const shown = get().answer;
      if (shown) run(shown.query, shown.colors, true);
    },

    submit: (text) => run(text ?? get().draft, get().colors, true),

    markOutdated: () => {
      if (get().answer && !get().outdated) set({ outdated: true });
    },

    removePaths: (paths) => {
      const answer = get().answer;
      if (!answer || paths.length === 0) return;
      const gone = new Set(paths);
      let changed = false;
      const next = mapFiles(answer, (files) => {
        const kept = files.filter((file) => !gone.has(file.path));
        if (kept.length !== files.length) changed = true;
        return kept;
      });
      if (changed) set({ answer: next, outdated: true });
    },

    touchPaths: (paths) => {
      const answer = get().answer;
      if (!answer || paths.length === 0) return;
      const touched = new Set(paths);
      const now = Date.now();
      let changed = false;
      const next = mapFiles(answer, (files) =>
        files.map((file) => {
          if (!touched.has(file.path)) return file;
          changed = true;
          return { ...file, modifiedAtMs: Math.max(now, file.modifiedAtMs + 1) };
        }),
      );
      if (changed) set({ answer: next, outdated: true });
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
