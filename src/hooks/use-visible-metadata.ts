import { useEffect, useMemo, useRef, useState } from "react";
import { loadMetadata } from "@/lib/bindings";
import type { MetadataMap } from "@/hooks/use-metadata";
import type { ImageMeta } from "@/types/gallery";

const BATCH_SIZE = 200;
const MAX_CACHED = 5_000;
const DEBOUNCE_MS = 80;

interface Cached {
  version: number | undefined;
  /** Undefined while loading, or when the file's details could not be read. */
  meta: ImageMeta | undefined;
}

/**
 * Details for the photos on screen only, fetched quietly in batches and kept in a bounded,
 * least-recently-seen cache. `versions` (path to modification time) re-reads a changed file.
 */
export function useVisibleMetadata(
  paths: string[],
  versions?: ReadonlyMap<string, number>,
): MetadataMap {
  const cache = useRef(new Map<string, Cached>());
  const [revision, setRevision] = useState(0);
  const latest = useRef({ paths, versions });
  latest.current = { paths, versions };
  const key = paths.map((path) => `${path}\u0001${versions?.get(path) ?? ""}`).join("\u0000");

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const { paths: visible, versions: current } = latest.current;
      const entries = cache.current;
      const missing: string[] = [];
      for (const path of new Set(visible)) {
        const version = current?.get(path);
        const hit = entries.get(path);
        // Re-inserting marks the path as most recently seen.
        entries.delete(path);
        if (hit && hit.version === version) {
          entries.set(path, hit);
        } else {
          entries.set(path, { version, meta: hit?.meta });
          missing.push(path);
        }
      }
      for (const path of entries.keys()) {
        if (entries.size <= MAX_CACHED) break;
        entries.delete(path);
      }

      for (let start = 0; start < missing.length; start += BATCH_SIZE) {
        const batch = missing.slice(start, start + BATCH_SIZE);
        loadMetadata(batch, true)
          .then((items) => {
            for (const item of items) {
              const entry = entries.get(item.path);
              if (entry) entry.meta = item;
            }
            setRevision((value) => value + 1);
          })
          // Not fatal: tiles keep their names. Forget the batch so it is tried again later.
          .catch(() => {
            for (const path of batch) entries.delete(path);
          });
      }
    }, DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [key]);

  return useMemo(() => {
    const map: MetadataMap = new Map();
    if (revision === 0) return map;
    for (const [path, entry] of cache.current) {
      if (entry.meta) map.set(path, entry.meta);
    }
    return map;
  }, [revision]);
}
