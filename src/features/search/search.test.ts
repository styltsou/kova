import { describe, expect, it } from "vitest";
import { coverageNotes, searchMatches } from "@/features/search/results/matches";
import { noResultsNote } from "@/features/search/scoped-search";
import { folderStatus } from "@/features/search/settings/folder-status";
import { modelStatus } from "@/features/search/settings/model-status";
import type { Coverage, FolderCoverage, SearchModel } from "@/types/search";

const coverage = (overrides: Partial<Coverage>): Coverage => ({
  kind: "full",
  searched: 10,
  waiting: 0,
  unusable: 0,
  folders: [],
  ...overrides,
});

describe("search wording", () => {
  it("says nothing extra when everything in scope was searched", () => {
    expect(coverageNotes(coverage({}))).toEqual([]);
  });

  it("names partial coverage, waiting and unusable photos, and unavailable folders", () => {
    expect(
      coverageNotes(
        coverage({
          kind: "partial",
          waiting: 1_200,
          unusable: 1,
          folders: [
            {
              path: "/media/disk/Photos",
              state: "unavailable",
              lastCompleteCheckMs: null,
              lastCheckIncomplete: false,
              photos: 0,
              ready: 0,
              unusable: 0,
            },
          ],
        }),
      ),
    ).toEqual([
      "Only part of this folder is searchable",
      "1,200 photos still being prepared",
      "Photos is unavailable",
      "1 photo couldn't be prepared",
    ]);
  });

  it("captions results with their folder and can leave videos out", () => {
    const hits = [
      {
        path: "/p/Trips/a.jpg",
        name: "a.jpg",
        size: 1,
        modifiedAtMs: 1,
        kind: "jpeg" as const,
        score: 0.2,
        close: true,
      },
      {
        path: "/p/clip.mp4",
        name: "clip.mp4",
        size: 1,
        modifiedAtMs: 1,
        kind: "mp4" as const,
        score: 0.1,
        close: true,
      },
    ];
    const answer = (photoHits: typeof hits) => ({
      query: "x",
      names: { folders: [], files: [] },
      photos: {
        request: 1,
        query: "x",
        generation: 1,
        hits: photoHits,
        staleSkipped: 0,
        validationExhausted: false,
        coverage: { kind: "full" as const, searched: 2, waiting: 0, unusable: 0, folders: [] },
      },
      error: null,
      searching: false,
      colors: [],
      colored: null,
      wordsSkipped: false,
    });
    const items = (shown: boolean) => searchMatches(answer(hits), shown);
    expect(items(true).map((item) => item.kind === "image" && item.folder)).toEqual(["Trips", "p"]);
    expect(items(false)).toHaveLength(1);
    // Photos below the model's close-match floor are never shown, even when nothing else is.
    const far = hits.map((hit) => ({ ...hit, close: false }));
    expect(searchMatches(answer(far), true)).toEqual([]);
  });

  it("names both ways to search again when nothing was found, unless photos are still waiting", () => {
    expect(noResultsNote(0)).toBe("Try part of a file name, or describe the photo in a few words.");
    expect(noResultsNote(1)).toBe(
      "1 photo is still being prepared, so a later search may find more.",
    );
    expect(noResultsNote(120)).toBe(
      "120 photos are still being prepared, so a later search may find more.",
    );
  });
});

describe("searchable folder status", () => {
  const now = new Date(2026, 11, 10, 15, 30).getTime();
  const folder = (overrides: Partial<FolderCoverage>): FolderCoverage => ({
    path: "/home/user/Pictures",
    state: "ready",
    lastCompleteCheckMs: now - 5 * 60_000,
    lastCheckIncomplete: false,
    photos: 10,
    ready: 10,
    unusable: 0,
    ...overrides,
  });

  it("says a fully indexed folder is up to date, with its count and when it was updated", () => {
    expect(folderStatus(folder({}), false, false, now)).toEqual({
      kind: "ready",
      detail: "10 photos",
      updated: "Updated 5 min ago",
      progress: null,
    });
    expect(folderStatus(folder({ ready: 8, unusable: 2 }), false, false, now).detail).toBe(
      "10 photos · 2 couldn't be indexed",
    );
  });

  it("shows progress while indexing or paused, and says when photos are waiting otherwise", () => {
    const waiting = folder({ ready: 4 });
    expect(folderStatus(waiting, true, false, now)).toEqual({
      kind: "indexing",
      detail: "4 of 10 photos indexed",
      updated: "Updated 5 min ago",
      progress: 40,
    });
    expect(folderStatus(waiting, true, true, now).kind).toBe("paused");
    expect(folderStatus(waiting, false, false, now)).toEqual({
      kind: "outdated",
      detail: "6 new or changed photos waiting",
      updated: "Updated 5 min ago",
      progress: null,
    });
  });

  it("flags unavailable folders and checks that could not finish", () => {
    expect(folderStatus(folder({ state: "unavailable" }), true, false, now).kind).toBe(
      "unavailable",
    );
    expect(folderStatus(folder({ lastCheckIncomplete: true }), false, false, now)).toMatchObject({
      kind: "incomplete",
      detail: expect.stringMatching(/couldn't read some subfolders/),
      updated: "Updated 5 min ago",
    });
  });

  it("tells a new folder apart from one being looked through", () => {
    const fresh = folder({ lastCompleteCheckMs: null, photos: 0, ready: 0 });
    expect(folderStatus(fresh, false, false, now).kind).toBe("new");
    expect(folderStatus(fresh, true, false, now).kind).toBe("indexing");
  });
});

describe("search model rows", () => {
  const model = (overrides: Partial<SearchModel>): SearchModel => ({
    id: "siglip2-base-224",
    name: "SigLIP 2 Base",
    summary: "Quick to index; best with everyday photos",
    sizeBytes: 400 * 1024 * 1024,
    license: "Apache-2.0",
    attribution: "Google",
    state: "installed",
    downloadedBytes: 0,
    role: "active",
    progress: null,
    ...overrides,
  });

  it("gives an installed model's trade-off and size", () => {
    expect(modelStatus(model({}), null)).toEqual({
      kind: "installed",
      detail: "Quick to index; best with everyday photos",
      size: "400 MB",
      progress: null,
    });
  });

  it("gives the download size of a model that is not downloaded", () => {
    expect(modelStatus(model({ state: "absent" }), null)).toMatchObject({
      kind: "absent",
      size: "400 MB download",
    });
  });

  it("says how much of an incomplete download is kept", () => {
    expect(
      modelStatus(model({ state: "partial", downloadedBytes: 100 * 1024 * 1024 }), null).detail,
    ).toBe("Download incomplete: 100 MB of 400 MB");
  });

  it("shows a running download over the model's own state", () => {
    const install = {
      model: "siglip2-base-224",
      phase: "downloading" as const,
      doneBytes: 100 * 1024 * 1024,
      totalBytes: 400 * 1024 * 1024,
    };
    expect(modelStatus(model({ state: "absent" }), install)).toEqual({
      kind: "downloading",
      detail: "Downloading 100 MB of 400 MB",
      size: null,
      progress: 25,
    });
    expect(
      modelStatus(model({ state: "absent" }), { ...install, phase: "verifying" }),
    ).toMatchObject({ detail: "Checking the download…", progress: null });
  });
});
