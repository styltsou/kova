import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MediaKind, TreeMessage, TreeRow } from "@/types/gallery";
import { applyTreeMessage, initialTreeState, type TreeState } from "./tree-store";

vi.mock("@/lib/bindings", () => ({
  openTree: vi.fn(),
  setTreeSort: vi.fn(),
  closeTree: vi.fn(),
  errorMessage: (error: unknown) => (error instanceof Error ? error.message : "error"),
}));

import { closeTree, openTree, setTreeSort } from "@/lib/bindings";
import { clearTreeListingCache, useTreeListing } from "@/features/tree/use-tree-listing";

const ROOT = "/pics";
const row = (dir: number, name: string, size = 1): TreeRow => [
  dir,
  name,
  size,
  100,
  "jpeg" as MediaKind,
];

function run(messages: TreeMessage[], from: TreeState = initialTreeState()): TreeState {
  return messages.reduce(applyTreeMessage, from);
}
const begin = (session = 1, generation = 1): TreeMessage => ({
  type: "begin",
  session,
  generation,
  root: ROOT,
  total: 0,
});
const names = (state: TreeState) => state.entries.map((e) => e.path.slice(ROOT.length));

describe("applyTreeMessage", () => {
  it("applies begin, chunks and done", () => {
    const state = run([
      begin(),
      {
        type: "chunk",
        session: 1,
        generation: 1,
        dirs: ["", "a"],
        rows: [row(0, "x.jpg"), row(1, "y.jpg")],
      },
      { type: "chunk", session: 1, generation: 1, dirs: ["a/b"], rows: [row(2, "z.jpg")] },
    ]);
    expect(state.status).toBe("scanning");
    expect(names(state)).toEqual(["/x.jpg", "/a/y.jpg", "/a/b/z.jpg"]);
    expect(state.entries[2]).toMatchObject({
      folder: "a/b",
      name: "z.jpg",
      kind: "jpeg",
      size: 1,
      modifiedAtMs: 100,
    });
    const done = applyTreeMessage(state, {
      type: "done",
      session: 1,
      generation: 1,
      truncated: true,
      skippedDirs: 2,
    });
    expect(done).toMatchObject({ status: "ready", truncated: true, skippedDirs: 2, live: true });
  });

  it("tracks progress and errors", () => {
    let state = run([{ type: "progress", session: 4, dirs: 3, images: 90 }]);
    expect(state.progress).toEqual({ dirs: 3, images: 90 });
    state = applyTreeMessage(state, {
      type: "error",
      session: 4,
      error: { code: "x", message: "bad" },
    });
    expect(state.status).toBe("error");
    expect(state.error?.message).toBe("bad");
    expect(
      applyTreeMessage(state, { type: "liveOff", session: 4, reason: "watchLimit" }).live,
    ).toBe(false);
  });

  it("ignores other sessions and older generations", () => {
    const state = run([
      begin(1, 2),
      { type: "chunk", session: 1, generation: 2, dirs: [""], rows: [row(0, "a.jpg")] },
    ]);
    const ignored = run(
      [
        { type: "chunk", session: 2, generation: 2, dirs: [""], rows: [row(0, "b.jpg")] },
        { type: "chunk", session: 1, generation: 1, dirs: [""], rows: [row(0, "c.jpg")] },
        { type: "done", session: 1, generation: 1, truncated: true, skippedDirs: 0 },
        begin(1, 1),
        { type: "progress", session: 9, dirs: 1, images: 1 },
      ],
      state,
    );
    expect(ignored).toBe(state);
  });

  it("reorders", () => {
    const state = run([
      begin(),
      {
        type: "chunk",
        session: 1,
        generation: 1,
        dirs: [""],
        rows: [row(0, "a"), row(0, "b"), row(0, "c")],
      },
      { type: "reorder", session: 1, generation: 1, order: [2, 0, 1] },
    ]);
    expect(names(state)).toEqual(["/c", "/a", "/b"]);
    const wrongLength = applyTreeMessage(state, {
      type: "reorder",
      session: 1,
      generation: 1,
      order: [0],
    });
    expect(wrongLength).toBe(state);
  });

  it("a second begin resets the listing", () => {
    const state = run([
      begin(1, 1),
      { type: "chunk", session: 1, generation: 1, dirs: ["", "a"], rows: [row(1, "a.jpg")] },
      { type: "done", session: 1, generation: 1, truncated: true, skippedDirs: 1 },
      { type: "begin", session: 1, generation: 2, root: ROOT, total: 0 },
    ]);
    expect(state).toMatchObject({
      entries: [],
      dirs: [],
      status: "scanning",
      truncated: false,
      skippedDirs: 0,
    });
    expect(state.generation).toBe(2);
  });

  describe("changed", () => {
    const base = () =>
      run([
        begin(),
        {
          type: "chunk",
          session: 1,
          generation: 1,
          dirs: ["", "a"],
          rows: [row(0, "1"), row(1, "2"), row(1, "3"), row(0, "4")],
        },
      ]);
    const changed = (
      removed: string[],
      inserted: { after: string | null; rows: TreeRow[] }[],
      dirs: string[] = [],
    ): TreeMessage => ({ type: "changed", session: 1, generation: 1, dirs, removed, inserted });

    it("removes and inserts at start, middle and end", () => {
      const state = applyTreeMessage(
        base(),
        changed(
          ["/pics/a/2"],
          [
            { after: null, rows: [row(0, "s")] },
            { after: "/pics/a/3", rows: [row(0, "m1"), row(0, "m2")] },
            { after: "/pics/4", rows: [row(0, "e")] },
          ],
        ),
      );
      expect(names(state)).toEqual(["/s", "/1", "/a/3", "/m1", "/m2", "/4", "/e"]);
    });

    it("applies inserts sequentially, so later ones at one anchor come first", () => {
      const state = applyTreeMessage(
        base(),
        changed(
          [],
          [
            { after: "/pics/1", rows: [row(0, "x")] },
            { after: "/pics/1", rows: [row(0, "y")] },
            { after: "/pics/x", rows: [row(0, "z")] },
          ],
        ),
      );
      expect(names(state)).toEqual(["/1", "/y", "/x", "/z", "/a/2", "/a/3", "/4"]);
    });

    it("re-inserts a changed file and adds new dirs", () => {
      const state = applyTreeMessage(
        base(),
        changed(
          ["/pics/a/2"],
          [{ after: "/pics/1", rows: [row(2, "2", 99), row(2, "n")] }],
          ["a/new"],
        ),
      );
      expect(state.dirs).toEqual(["", "a", "a/new"]);
      expect(names(state)).toEqual(["/1", "/a/new/2", "/a/new/n", "/a/3", "/4"]);
      expect(state.entries[1]).toMatchObject({ size: 99, folder: "a/new" });
    });

    it("does not lose rows whose anchor is gone", () => {
      const state = applyTreeMessage(
        base(),
        changed([], [{ after: "/pics/zzz", rows: [row(0, "q")] }]),
      );
      expect(names(state)).toEqual(["/1", "/a/2", "/a/3", "/4", "/q"]);
    });
  });

  it("applies 200,000 rows without quadratic work", () => {
    const dirs = Array.from({ length: 1000 }, (_, i) => `d${i}`);
    const messages: TreeMessage[] = [begin()];
    for (let c = 0; c < 40; c++) {
      const rows: TreeRow[] = [];
      for (let i = 0; i < 5000; i++)
        rows.push(row((c * 25 + (i % 25)) % 1000, `IMG_${c}_${i}.jpg`));
      messages.push({ type: "chunk", session: 1, generation: 1, dirs: c === 0 ? dirs : [], rows });
    }
    messages.push({ type: "done", session: 1, generation: 1, truncated: false, skippedDirs: 0 });
    const start = performance.now();
    const state = run(messages);
    const elapsed = performance.now() - start;
    console.info(`apply 200000 rows: ${elapsed.toFixed(1)} ms`);
    expect(state.entries).toHaveLength(200_000);
    expect(elapsed).toBeLessThan(5_000);
  });
});

describe("useTreeListing", () => {
  const sort = { key: "name", direction: "asc" } as const;
  let send: (message: TreeMessage) => void;

  beforeEach(() => {
    clearTreeListingCache();
    vi.mocked(openTree).mockReset();
    vi.mocked(setTreeSort).mockReset().mockResolvedValue();
    vi.mocked(closeTree).mockReset().mockResolvedValue();
    vi.mocked(openTree).mockImplementation((_p, _s, _g, _h, onMessage) => {
      send = onMessage;
      return Promise.resolve({ root: ROOT, session: 1 });
    });
  });

  const flushFrame = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 40)));

  it("opens, batches messages, re-sorts on sort change and closes", async () => {
    const { result, rerender, unmount } = renderHook(
      ({ s, g }) => useTreeListing("/pics", s, g, false, true),
      { initialProps: { s: sort as typeof sort | { key: "size"; direction: "asc" }, g: true } },
    );
    await flushFrame();
    expect(openTree).toHaveBeenCalledTimes(1);
    act(() => {
      send(begin());
      send({ type: "chunk", session: 1, generation: 1, dirs: [""], rows: [row(0, "a.jpg")] });
      send({ type: "done", session: 1, generation: 1, truncated: false, skippedDirs: 0 });
    });
    await flushFrame();
    expect(result.current.status).toBe("ready");
    expect(result.current.entries).toHaveLength(1);

    rerender({ s: { key: "size", direction: "asc" }, g: true });
    await flushFrame();
    expect(openTree).toHaveBeenCalledTimes(1);
    expect(setTreeSort).toHaveBeenCalledWith(1, { key: "size", direction: "asc" }, true);

    unmount();
    expect(closeTree).toHaveBeenCalledWith(1);
  });

  it("shows the last finished listing on return while the new scan runs", async () => {
    const first = renderHook(() => useTreeListing("/pics", sort, true, false, true));
    await flushFrame();
    act(() => {
      send(begin());
      send({ type: "chunk", session: 1, generation: 1, dirs: [""], rows: [row(0, "a.jpg")] });
      send({ type: "done", session: 1, generation: 1, truncated: false, skippedDirs: 0 });
    });
    await flushFrame();
    first.unmount();

    const second = renderHook(() => useTreeListing("/pics", sort, true, false, true));
    await flushFrame();
    expect(second.result.current.status).toBe("scanning");
    expect(second.result.current.entries).toHaveLength(1);
  });
});
