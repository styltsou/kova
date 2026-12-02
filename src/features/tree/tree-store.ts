import type { ApiError, FileEntry, TreeMessage, TreeRow } from "@/types/gallery";

/** A photo in the tree. `folder` is its directory relative to the root ("" for the root). */
export type TreeEntry = FileEntry & { folder: string };

export type TreeStatus = "scanning" | "ready" | "error";

export interface TreeState {
  /** null until the first message (or the open call) names the session. */
  session: number | null;
  generation: number;
  root: string | null;
  dirs: string[];
  entries: TreeEntry[];
  status: TreeStatus;
  progress: { dirs: number; images: number };
  truncated: boolean;
  skippedDirs: number;
  live: boolean;
  error: ApiError | null;
}

export function initialTreeState(): TreeState {
  return {
    session: null,
    generation: 0,
    root: null,
    dirs: [],
    entries: [],
    status: "scanning",
    progress: { dirs: 0, images: 0 },
    truncated: false,
    skippedDirs: 0,
    live: true,
    error: null,
  };
}

export function treeEntryPath(root: string, dir: string, name: string): string {
  return root + (dir === "" ? "" : "/" + dir) + "/" + name;
}

function toEntries(root: string, dirs: string[], rows: TreeRow[]): TreeEntry[] {
  const out = new Array<TreeEntry>(rows.length);
  for (let i = 0; i < rows.length; i++) {
    const [dir, name, size, modifiedAtMs, kind] = rows[i];
    const folder = dirs[dir] ?? "";
    out[i] = { path: treeEntryPath(root, folder, name), name, size, modifiedAtMs, kind, folder };
  }
  return out;
}

function applyChanged(
  state: TreeState,
  root: string,
  message: Extract<TreeMessage, { type: "changed" }>,
): TreeState {
  const dirs = message.dirs.length > 0 ? state.dirs.concat(message.dirs) : state.dirs;

  let base = state.entries;
  if (message.removed.length > 0) {
    const removed = new Set(message.removed);
    base = base.filter((entry) => !removed.has(entry.path));
  }

  // Inserts apply in array order, each right after its anchor, so a later insert at the same
  // anchor lands before an earlier one. Group them by anchor and emit in one pass.
  const groups = new Map<string | null, TreeEntry[][]>();
  for (const insert of message.inserted) {
    const list = groups.get(insert.after);
    const rows = toEntries(root, dirs, insert.rows);
    if (list) list.push(rows);
    else groups.set(insert.after, [rows]);
  }

  const seen = new Set<string>();
  const out: TreeEntry[] = [];
  const stack: TreeEntry[] = [];

  const pushFollowers = (key: string | null) => {
    const list = groups.get(key);
    if (!list) return;
    groups.delete(key);
    // Stack pops last-pushed first: push the earliest group's last row first.
    for (let g = 0; g < list.length; g++) {
      const rows = list[g];
      for (let r = rows.length - 1; r >= 0; r--) stack.push(rows[r]);
    }
  };
  const drain = () => {
    while (stack.length > 0) {
      const entry = stack.pop() as TreeEntry;
      if (seen.has(entry.path)) continue;
      seen.add(entry.path);
      out.push(entry);
      pushFollowers(entry.path);
    }
  };

  pushFollowers(null);
  drain();
  for (const entry of base) {
    if (seen.has(entry.path)) continue;
    seen.add(entry.path);
    out.push(entry);
    pushFollowers(entry.path);
    drain();
  }
  // Anchors that no longer exist: keep the rows rather than lose them.
  for (const key of [...groups.keys()]) {
    pushFollowers(key);
    drain();
  }

  return { ...state, dirs, entries: out };
}

/**
 * Apply one channel message. Pure; every case is O(n) or better in the size of the listing.
 * Messages for another session, or an older generation, return `state` unchanged.
 */
export function applyTreeMessage(state: TreeState, message: TreeMessage): TreeState {
  if (state.session === null) {
    state = { ...state, session: message.session };
  } else if (message.session !== state.session) {
    return state;
  }

  switch (message.type) {
    case "progress":
      return { ...state, progress: { dirs: message.dirs, images: message.images } };

    case "begin":
      if (message.generation < state.generation) return state;
      return {
        ...state,
        generation: message.generation,
        root: message.root,
        dirs: [],
        entries: [],
        status: "scanning",
        truncated: false,
        skippedDirs: 0,
        error: null,
      };

    case "chunk": {
      if (message.generation < state.generation || state.root === null) return state;
      const dirs = message.dirs.length > 0 ? state.dirs.concat(message.dirs) : state.dirs;
      const added = toEntries(state.root, dirs, message.rows);
      return { ...state, dirs, entries: state.entries.concat(added) };
    }

    case "done":
      if (message.generation < state.generation) return state;
      return {
        ...state,
        status: "ready",
        truncated: message.truncated,
        skippedDirs: message.skippedDirs,
        progress: { dirs: state.dirs.length, images: state.entries.length },
      };

    case "reorder": {
      if (message.generation < state.generation) return state;
      const { order } = message;
      if (order.length !== state.entries.length) return state;
      const entries = new Array<TreeEntry>(order.length);
      for (let i = 0; i < order.length; i++) {
        const entry = state.entries[order[i]];
        if (!entry) return state;
        entries[i] = entry;
      }
      return { ...state, entries };
    }

    case "changed":
      if (message.generation < state.generation || state.root === null) return state;
      return applyChanged(state, state.root, message);

    case "liveOff":
      return { ...state, live: false };

    case "error":
      return { ...state, status: "error", error: message.error };
  }
}
