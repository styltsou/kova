import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { isTauri } from "@/lib/tauri/tauri";
import type { MetadataProgress, ThumbProgress } from "@/types/gallery";

/**
 * Metadata runs in one background batch. Progress is reset whenever the visible folder
 * changes so a stale final event from the previous folder can never stick to the new one.
 */
export function useMetadataProgress(resetKey: string | null): MetadataProgress | null {
  const [progress, setProgress] = useState<MetadataProgress | null>(null);

  useEffect(() => {
    setProgress(null);
  }, [resetKey]);

  useEffect(() => {
    if (!isTauri()) return;

    let cancelled = false;
    let stop: (() => void) | undefined;

    void listen<MetadataProgress>("metadata-progress", (event) => {
      setProgress(event.payload);
    }).then((unlisten) => {
      if (cancelled) unlisten();
      else stop = unlisten;
    });

    return () => {
      cancelled = true;
      stop?.();
    };
  }, []);

  if (!progress || progress.total === 0 || progress.completed >= progress.total) {
    return null;
  }
  return progress;
}

/** Pending thumbnail count from the worker pool. Zero means the queue is idle. */
export function useThumbProgress(): number {
  const [pending, setPending] = useState(0);

  useEffect(() => {
    if (!isTauri()) return;

    let cancelled = false;
    let stop: (() => void) | undefined;

    void listen<ThumbProgress>("thumb-progress", (event) => {
      setPending(event.payload.pending);
    }).then((unlisten) => {
      if (cancelled) unlisten();
      else stop = unlisten;
    });

    return () => {
      cancelled = true;
      stop?.();
    };
  }, []);

  return pending;
}
