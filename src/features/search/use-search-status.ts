import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { create } from "zustand";
import { isApiError, onSearchModelChanged, onSearchStatus, searchStatus } from "@/lib/bindings";
import { queryClient } from "@/lib/query/query-client";
import { formatBytes } from "@/lib/format";
import { isTauri } from "@/lib/tauri/tauri";
import { useSearchStore } from "@/features/search/search-store";
import { useToastStore } from "@/features/trash/toast-store";
import type { InstallProgress, SearchActivity, SearchStatus } from "@/types/search";

export { SEARCH_STATUS_KEY } from "@/features/search/status-key";
import { SEARCH_STATUS_KEY } from "@/features/search/status-key";

/** While a pass runs, coverage counts are read again at most this often. */
const COVERAGE_REFRESH_MS = 2_000;

/** Model, folders, coverage and what the worker is doing. */
export function useSearchStatus() {
  return useQuery<SearchStatus>({
    queryKey: SEARCH_STATUS_KEY,
    queryFn: searchStatus,
    staleTime: 5_000,
    retry: false,
  });
}

export function refreshSearchStatus(): void {
  void queryClient.invalidateQueries({ queryKey: SEARCH_STATUS_KEY });
}

/** Search is usable: a model is installed and at least one folder is searchable. */
export function isSearchReady(status: SearchStatus | undefined): boolean {
  return status?.model.state === "installed" && status.folders.length > 0;
}

/** The running model download, shared by the setup dialog, Settings and the title bar. */
interface InstallState {
  progress: InstallProgress | null;
  error: string | null;
  /** The model whose download failed with `error`. */
  errorModel: string | null;
  set: (state: Partial<Pick<InstallState, "progress" | "error" | "errorModel">>) => void;
}

export const useInstallStore = create<InstallState>()((set) => ({
  progress: null,
  error: null,
  errorModel: null,
  set: (state) => set(state),
}));

export function installErrorMessage(error: unknown): string | null {
  if (isApiError(error)) return error.code === "cancelled" ? null : error.message;
  return error instanceof Error ? error.message : String(error);
}

/**
 * Listen for `search-status` once, for the whole app: keep the cached status's activity current,
 * read coverage again now and then while photos are being prepared, and tell open results that
 * newer ones may exist.
 */
export function useSearchEvents(): void {
  useEffect(() => {
    if (!isTauri()) return;
    let cancelled = false;
    let stop: (() => void) | undefined;
    let lastRefresh = 0;
    let lastReady: number | null = null;

    void onSearchStatus((activity: SearchActivity) => {
      queryClient.setQueryData<SearchStatus>(SEARCH_STATUS_KEY, (status) =>
        status ? { ...status, activity } : status,
      );
      const ready = activity.progress?.ready ?? null;
      const now = Date.now();
      const passEnded = activity.progress === null && lastReady !== null;
      if (passEnded || now - lastRefresh >= COVERAGE_REFRESH_MS) {
        lastRefresh = now;
        refreshSearchStatus();
      }
      if (ready !== null && lastReady !== null && ready !== lastReady) {
        useSearchStore.getState().markOutdated();
      }
      lastReady = ready;
    }).then((unlisten) => {
      if (cancelled) unlisten();
      else stop = unlisten;
    });

    // A switch completed: the new model answers searches from now on.
    let stopChanged: (() => void) | undefined;
    void onSearchModelChanged((model) => {
      refreshSearchStatus();
      useSearchStore.getState().markOutdated();
      useToastStore.getState().show({ kind: "info", message: `AI Search now uses ${model.name}.` });
    }).then((unlisten) => {
      if (cancelled) unlisten();
      else stopChanged = unlisten;
    });

    return () => {
      cancelled = true;
      stop?.();
      stopChanged?.();
    };
  }, []);
}

/** Search's background work in a few words for the title bar, or null when there is none. */
export function useSearchWork(): string | null {
  const install = useInstallStore((state) => state.progress);
  const status = useSearchStatus().data;
  const activity = status?.activity;
  if (install) {
    // While switching, name the model: two are involved.
    const name = activity?.incomingModel
      ? status?.models.find((model) => model.id === install.model)?.name
      : undefined;
    const what = name ?? "the search model";
    if (install.phase !== "downloading") return `Installing ${what}…`;
    return install.totalBytes > 0
      ? `Downloading ${what}: ${formatBytes(install.doneBytes)} of ${formatBytes(install.totalBytes)}`
      : `Downloading ${what}…`;
  }
  const progress = activity?.progress;
  if (!activity || !progress || activity.paused) return null;
  if (progress.stage === "checking") return "Checking searchable folders for changes…";
  if (progress.stage === "identifying") return "Looking at new photos for search…";
  const what =
    activity.incomingModel && progress.model === activity.incomingModel && progress.modelName
      ? progress.modelName
      : "search";
  return progress.total !== null
    ? `Preparing photos for ${what}: ${progress.ready.toLocaleString()} of ${progress.total.toLocaleString()}`
    : `Preparing photos for ${what}: ${progress.ready.toLocaleString()} ready`;
}
