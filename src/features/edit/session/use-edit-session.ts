import { useCallback, useEffect, useRef } from "react";
import { isDirty, outputPixels, toPayload, useEditStore } from "@/features/edit/edit-store";
import { saveEditedPhoto } from "@/features/trash/actions/save";
import type { SaveMode } from "@/types/gallery";

/** Owns exit cleanup and saving; the store remains the sole edit-state owner. */
export function useEditSession(path: string, onExit: (copyPath?: string) => void) {
  const session = useEditStore((state) => state.session);
  const store = useEditStore;

  // Leaving edit mode for any reason (including the viewer closing) drops the session. In the
  // development build StrictMode unmounts and remounts every component once right away; dropping
  // the session in that rehearsal closed edit mode the moment it opened. So the cleanup waits a
  // microtask, and cancels only if nothing mounted back in the meantime.
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      queueMicrotask(() => {
        if (mounted.current) return;
        if (store.getState().session?.path === path) store.getState().cancel();
      });
    };
  }, [path, store]);

  const save = useCallback(
    async (mode: SaveMode) => {
      const current = store.getState().session;
      if (!current || current.saving || !isDirty(current) || !outputPixels(current)) return;
      store.getState().setSaving(true);
      const result = await saveEditedPhoto(
        current.path,
        toPayload(current),
        mode,
        current.modifiedAtMs,
      );
      if (result) {
        store.getState().cancel();
        onExit(mode === "copy" ? result.path : undefined);
      } else {
        store.getState().setSaving(false);
      }
    },
    [onExit, store],
  );

  const cancel = useCallback(() => {
    if (store.getState().session?.saving) return;
    store.getState().cancel();
    onExit();
  }, [onExit, store]);

  return { session, save, cancel };
}
