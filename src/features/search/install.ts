import { searchCancelInstall, searchInstallModel } from "@/lib/bindings";
import { openSearch } from "@/features/search/open-search";
import { useToastStore } from "@/features/trash/toast-store";
import {
  installErrorMessage,
  refreshSearchStatus,
  useInstallStore,
} from "@/features/search/use-search-status";

/**
 * Download, verify and activate the search model. Progress goes to `useInstallStore`, where the
 * title bar, the setup dialog and Settings read it. Browsing carries on meanwhile.
 */
export async function installSearchModel(): Promise<boolean> {
  const install = useInstallStore.getState();
  if (install.progress) return false;
  install.set({
    progress: { phase: "downloading", doneBytes: 0, totalBytes: 0 },
    error: null,
  });
  refreshSearchStatus();
  try {
    await searchInstallModel((progress) => useInstallStore.getState().set({ progress }));
    useInstallStore.getState().set({ progress: null, error: null });
    useToastStore.getState().show({
      kind: "info",
      message: "AI Search is ready. Kova indexes your photos in the background.",
      actionLabel: "Search",
      action: () => void openSearch(),
    });
    return true;
  } catch (error) {
    const message = installErrorMessage(error);
    useInstallStore.getState().set({ progress: null, error: message });
    // A cancelled download says nothing: the user asked for it.
    if (message) {
      useToastStore
        .getState()
        .show({ kind: "error", message: `The search model didn't download. ${message}` });
    }
    return false;
  } finally {
    refreshSearchStatus();
  }
}

export function cancelModelInstall(): void {
  void searchCancelInstall().catch(() => undefined);
}
