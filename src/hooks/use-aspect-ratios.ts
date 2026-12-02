import { useEffect, useMemo, useRef, useState } from "react";
import { loadMetadata } from "@/lib/bindings";
import type { MetadataMap } from "@/hooks/use-metadata";
import type { ImageMeta } from "@/types/gallery";

const CHUNK_SIZE = 1_000;

/**
 * All photos masonry needs every photo's shape, not just the ones on screen. While `enabled`,
 * read metadata for all `paths` in display order, one chunk at a time. The map survives
 * re-renders and resets when `resetKey` (the open folder) changes; paths no longer listed drop out.
 * A photo whose modification time changed (rotated, edited) is read again.
 */
export function useAspectRatios(
  enabled: boolean,
  resetKey: string,
  paths: string[],
  versions: ReadonlyMap<string, number>,
): MetadataMap | undefined {
  const known = useRef(new Map<string, { meta: ImageMeta; version: number | undefined }>());
  const versionsRef = useRef(versions);
  versionsRef.current = versions;
  const ownerKey = useRef(resetKey);
  const [revision, setRevision] = useState(0);
  const latest = useRef(paths);
  latest.current = paths;

  if (ownerKey.current !== resetKey) {
    ownerKey.current = resetKey;
    known.current = new Map();
  }

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const store = known.current;
    const run = async () => {
      const current = versionsRef.current;
      const wanted = latest.current.filter(
        (path) => store.get(path)?.version !== current.get(path) || !store.has(path),
      );
      for (let start = 0; start < wanted.length; start += CHUNK_SIZE) {
        if (cancelled) return;
        const chunk = wanted.slice(start, start + CHUNK_SIZE);
        const asked = new Map(chunk.map((path) => [path, current.get(path)]));
        try {
          const items = await loadMetadata(chunk, true);
          // Results stay valid even if the listing changed meanwhile; keep them.
          for (const item of items) {
            if (asked.has(item.path)) {
              store.set(item.path, { meta: item, version: asked.get(item.path) });
            }
          }
          if (cancelled) return;
          setRevision((value) => value + 1);
        } catch {
          // Not fatal: those photos stay square.
        }
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
    // Any listing change: only missing or changed photos are read, so a reorder costs nothing.
  }, [enabled, resetKey, paths]);

  return useMemo(() => {
    if (!enabled) return undefined;
    const listed = new Set(paths);
    const map: MetadataMap = new Map();
    for (const [path, { meta }] of known.current) {
      if (listed.has(path)) map.set(path, meta);
    }
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, paths, revision, resetKey]);
}
