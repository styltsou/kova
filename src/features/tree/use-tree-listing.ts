import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { closeTree, errorMessage, openTree, setTreeSort } from "@/lib/bindings";
import { applyTreeMessage, initialTreeState, type TreeState } from "@/features/tree/tree-store";
import type { ApiError, SortOptions, TreeMessage } from "@/types/gallery";

const MAX_CACHED_ROOTS = 3;

interface CachedListing {
  state: TreeState;
  sort: SortOptions;
  groupByFolder: boolean;
  showHidden: boolean;
}

/** Last finished listing per requested path, least recently used first. */
const finished = new Map<string, CachedListing>();

function remember(path: string, listing: CachedListing): void {
  finished.delete(path);
  finished.set(path, listing);
  while (finished.size > MAX_CACHED_ROOTS) {
    const oldest = finished.keys().next();
    if (oldest.done) break;
    finished.delete(oldest.value);
  }
}

/** Test hook: forget every cached listing. */
export function clearTreeListingCache(): void {
  finished.clear();
}

const IDLE: TreeState = initialTreeState();

function schedule(callback: () => void): void {
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(callback);
  else setTimeout(callback, 16);
}

/** Holds one hook instance's state; batches channel messages to one notification per frame. */
class TreeStore {
  private state: TreeState = IDLE;
  private shown: TreeState = IDLE;
  private stale: TreeState | null = null;
  private pending: TreeMessage[] = [];
  private scheduled = false;
  private listeners = new Set<() => void>();
  /** Bumped on reset so frames queued for an earlier session do nothing. */
  private epoch = 0;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): TreeState => this.shown;

  /** Begin a new listing. `previous` is shown until the new rows start to arrive. */
  reset(previous: TreeState | null): number {
    this.epoch += 1;
    this.pending = [];
    this.state = initialTreeState();
    this.stale = previous;
    this.publish();
    return this.epoch;
  }

  idle(): void {
    this.epoch += 1;
    this.pending = [];
    this.state = IDLE;
    this.stale = null;
    this.publish();
  }

  setSession(session: number): void {
    if (this.state.session === null) this.state = { ...this.state, session };
  }

  fail(error: ApiError): void {
    this.flush();
    this.state = { ...this.state, status: "error", error };
    this.publish();
  }

  push(epoch: number, message: TreeMessage): void {
    if (epoch !== this.epoch) return;
    this.pending.push(message);
    if (this.scheduled) return;
    this.scheduled = true;
    schedule(() => {
      this.scheduled = false;
      if (epoch !== this.epoch) return;
      this.flush();
      this.publish();
    });
  }

  settled(): TreeState {
    this.flush();
    return this.state;
  }

  private flush(): void {
    if (this.pending.length === 0) return;
    let next = this.state;
    for (const message of this.pending) next = applyTreeMessage(next, message);
    this.pending = [];
    this.state = next;
  }

  private publish(): void {
    const { state, stale } = this;
    // Until the first rows of the new scan arrive, keep showing the previous listing.
    this.shown =
      stale && state.status === "scanning" && state.entries.length === 0
        ? { ...stale, status: "scanning", progress: state.progress }
        : state;
    if (state.entries.length > 0 || state.status !== "scanning") this.stale = null;
    for (const listener of this.listeners) listener();
  }
}

/**
 * One tree session for `path` while `enabled`: opened on mount or path change, closed on
 * change or unmount. A sort-only change re-sorts the open session in Rust.
 */
export function useTreeListing(
  path: string | null,
  sort: SortOptions,
  groupByFolder: boolean,
  showHidden: boolean,
  enabled: boolean,
): TreeState {
  const [store] = useState(() => new TreeStore());
  const wanted = useRef({ sort, groupByFolder, showHidden });
  wanted.current = { sort, groupByFolder, showHidden };

  const { key, direction } = sort;
  useEffect(() => {
    if (!enabled || path === null) {
      store.idle();
      return;
    }

    const cached = finished.get(path);
    const reusable =
      cached &&
      cached.sort.key === wanted.current.sort.key &&
      cached.sort.direction === wanted.current.sort.direction &&
      cached.groupByFolder === wanted.current.groupByFolder &&
      cached.showHidden === wanted.current.showHidden
        ? cached.state
        : null;
    const epoch = store.reset(reusable);

    let closed = false;
    let session: number | null = null;
    const applied = { ...wanted.current };

    const resync = () => {
      if (session === null || closed) return;
      const now = wanted.current;
      if (
        now.sort.key !== applied.sort.key ||
        now.sort.direction !== applied.sort.direction ||
        now.groupByFolder !== applied.groupByFolder
      ) {
        applied.sort = now.sort;
        applied.groupByFolder = now.groupByFolder;
        setTreeSort(session, now.sort, now.groupByFolder).catch((error: unknown) => {
          store.fail({ code: "tree", message: errorMessage(error) });
        });
      }
    };
    resyncs.set(store, resync);

    openTree(path, applied.sort, applied.groupByFolder, applied.showHidden, (message) =>
      store.push(epoch, message),
    )
      .then((result) => {
        if (closed) {
          void closeTree(result.session).catch(() => undefined);
          return;
        }
        session = result.session;
        store.setSession(session);
        resync();
      })
      .catch((error: unknown) => {
        if (!closed) store.fail({ code: "tree", message: errorMessage(error) });
      });

    return () => {
      closed = true;
      resyncs.delete(store);
      const last = store.settled();
      if (last.status === "ready" && last.entries.length > 0) {
        remember(path, {
          state: last,
          sort: applied.sort,
          groupByFolder: applied.groupByFolder,
          showHidden: applied.showHidden,
        });
      }
      if (session !== null) void closeTree(session).catch(() => undefined);
    };
  }, [store, path, enabled, showHidden]);

  useEffect(() => {
    resyncs.get(store)?.();
  }, [store, key, direction, groupByFolder]);

  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}

/** Per-store callback that sends a pending sort change; set while a session is open. */
const resyncs = new WeakMap<TreeStore, () => void>();
