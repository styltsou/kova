import { searchCancelInstall, searchInstallModel } from "@/lib/bindings";
import { openSearch } from "@/features/search/open-search";
import { useToastStore } from "@/features/trash/toast-store";
import {
  installErrorMessage,
  refreshSearchStatus,
  useInstallStore,
} from "@/features/search/use-search-status";
import type { SearchModel } from "@/types/search";

/**
 * Download, verify and activate a search model: the one in use, or the one being switched to.
 * Progress goes to `useInstallStore`, where the title bar, the setup dialog and Settings read it.
 * Browsing carries on meanwhile.
 */
export async function installSearchModel(
  model: Pick<SearchModel, "id" | "name" | "role">,
): Promise<boolean> {
  const install = useInstallStore.getState();
  if (install.progress) return false;
  install.set({
    progress: { model: model.id, phase: "downloading", doneBytes: 0, totalBytes: 0 },
    error: null,
    errorModel: null,
  });
  refreshSearchStatus();
  try {
    await searchInstallModel(model.id, (progress) =>
      useInstallStore.getState().set({ progress }),
    );
    useInstallStore.getState().set({ progress: null, error: null, errorModel: null });
    useToastStore.getState().show(
      model.role === "incoming"
        ? {
            kind: "info",
            message: `${model.name} is downloaded. Kova indexes your photos with it in the background.`,
          }
        : {
            kind: "info",
            message: "AI Search is ready. Kova indexes your photos in the background.",
            actionLabel: "Search",
            action: () => void openSearch(),
          },
    );
    return true;
  } catch (error) {
    const message = installErrorMessage(error);
    useInstallStore.getState().set({ progress: null, error: message, errorModel: model.id });
    // A cancelled download says nothing: the user asked for it.
    if (message) {
      useToastStore
        .getState()
        .show({ kind: "error", message: `${model.name} didn't download. ${message}` });
    }
    return false;
  } finally {
    refreshSearchStatus();
  }
}

export function cancelModelInstall(): void {
  void searchCancelInstall().catch(() => undefined);
}
