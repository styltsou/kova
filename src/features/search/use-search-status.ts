import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { create } from "zustand";
import { isApiError, onSearchStatus, searchStatus } from "@/lib/bindings";
import { queryClient } from "@/lib/query/query-client";
import { formatBytes } from "@/lib/format";
import { isTauri } from "@/lib/tauri/tauri";
import { useSearchStore } from "@/features/search/search-store";
import type { InstallProgress, SearchActivity, SearchStatus } from "@/types/search";

export const SEARCH_STATUS_KEY = ["search-status"] as const;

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
  set: (state: Partial<Pick<InstallState, "progress" | "error">>) => void;
}

export const useInstallStore = create<InstallState>()((set) => ({
  progress: null,
  error: null,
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

    return () => {
      cancelled = true;
      stop?.();
    };
  }, []);
}

/** Search's background work in a few words for the title bar, or null when there is none. */
export function useSearchWork(): string | null {
  const install = useInstallStore((state) => state.progress);
  const activity = useSearchStatus().data?.activity;
  if (install) {
    if (install.phase !== "downloading") return "Installing the search model…";
    return install.totalBytes > 0
      ? `Downloading the search model: ${formatBytes(install.doneBytes)} of ${formatBytes(install.totalBytes)}`
      : "Downloading the search model…";
  }
  const progress = activity?.progress;
  if (!activity || !progress || activity.paused) return null;
  if (progress.stage === "checking") return "Checking searchable folders for changes…";
  if (progress.stage === "identifying") return "Looking at new photos for search…";
  return progress.total !== null
    ? `Preparing photos for search: ${progress.ready.toLocaleString()} of ${progress.total.toLocaleString()}`
    : `Preparing photos for search: ${progress.ready.toLocaleString()} ready`;
}
