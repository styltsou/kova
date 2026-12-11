import { errorMessage } from "@/lib/bindings";
import { refreshSearchStatus } from "@/features/search/use-search-status";
import { useToastStore } from "@/features/trash/toast-store";

export async function act(work: () => Promise<unknown>): Promise<void> {
  try {
    await work();
  } catch (error) {
    useToastStore.getState().show({ kind: "error", message: errorMessage(error) });
  } finally {
    refreshSearchStatus();
  }
}
