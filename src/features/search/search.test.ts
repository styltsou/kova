import { describe, expect, it } from "vitest";
import { coverageNotes, searchMatches } from "@/features/search/SearchView";
import { activityText } from "@/features/search/SearchSettings";
import type { Coverage, SearchActivity } from "@/types/search";

const coverage = (overrides: Partial<Coverage>): Coverage => ({
  kind: "full",
  searched: 10,
  waiting: 0,
  unusable: 0,
  folders: [],
  ...overrides,
});

const activity = (overrides: Partial<SearchActivity>): SearchActivity => ({
  runtime: "ready",
  runtimeError: null,
  paused: false,
  progress: null,
  lastError: null,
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

  it("describes background work the way the PRD does", () => {
    expect(activityText(activity({}), false)).toBe("Up to date");
    expect(activityText(activity({}), true)).toBe("Downloading the search model");
    expect(activityText(activity({ paused: true }), false)).toBe("Paused");
    expect(
      activityText(activity({ progress: { stage: "checking", ready: 0, total: null } }), false),
    ).toBe("Checking for changes…");
    expect(
      activityText(activity({ progress: { stage: "embedding", ready: 1200, total: 3000 } }), false),
    ).toBe("Preparing photos: 1,200 of 3,000 ready");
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
    });
    const items = (shown: boolean) => searchMatches(answer(hits), shown).items;
    expect(items(true).map((item) => item.kind === "image" && item.folder)).toEqual(["Trips", "p"]);
    expect(items(false)).toHaveLength(1);
  });
});
