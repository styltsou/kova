import { beforeEach, describe, expect, it } from "vitest";
import { INITIAL_UI_STATE, useUIStore } from "@/stores/ui-store";

describe("ui store persistence", () => {
  it("restores the resized sidebar width on rehydration", async () => {
    useUIStore.getState().setSidebarWidth(318);
    const saved = localStorage.getItem("kova-ui");
    expect(saved).toContain('"sidebarWidth":318');
    useUIStore.setState({ sidebarWidth: 224 });
    localStorage.setItem("kova-ui", saved ?? "");
    await useUIStore.persist.rehydrate();
    expect(useUIStore.getState().sidebarWidth).toBe(318);
  });

  it.each([
    [undefined, 224],
    ["wide", 224],
    [Number.NaN, 224],
    [Infinity, 224],
    [100, 200],
    [900, 400],
    [318.4, 318],
  ])("validates a saved sidebar width of %s", (sidebarWidth, expected) => {
    const merged = useUIStore.persist.getOptions().merge?.({ sidebarWidth }, useUIStore.getState());
    expect(merged).toMatchObject({ sidebarWidth: expected });
  });

  it("adds the video defaults when migrating older settings and keeps everything else", () => {
    const options = useUIStore.persist.getOptions();
    const migrated = options.migrate?.(
      { theme: "dark", thumbnailSize: 300, pinnedFolders: ["/a"], layout: "justified" },
      4,
    ) as Record<string, unknown>;

    expect(migrated).toMatchObject({
      theme: "dark",
      thumbnailSize: 300,
      pinnedFolders: ["/a"],
      layout: "justified",
      showVideos: true,
      playVideosOnHover: true,
      videoVolume: 1,
      videoMuted: false,
    });
    expect(options.version).toBe(6);
  });

  it("keeps the video settings but resets a volume saved by version 5", () => {
    // Version 5 could save the volume the sound server restored (0.0013 was seen), not one the
    // user chose.
    const migrated = useUIStore.persist
      .getOptions()
      .migrate?.(
        { showVideos: false, playVideosOnHover: false, videoVolume: 0.0013, videoMuted: true },
        5,
      ) as Record<string, unknown>;
    expect(migrated).toMatchObject({
      showVideos: false,
      playVideosOnHover: false,
      videoVolume: 1,
      videoMuted: false,
    });
  });

  it("starts with videos shown and no resume position, and never persists the resume", () => {
    expect(INITIAL_UI_STATE).toMatchObject({
      showVideos: true,
      playVideosOnHover: true,
      videoVolume: 1,
      videoMuted: false,
      videoResume: null,
    });
    useUIStore.getState().setVideoResume({ path: "/a.mp4", timeMs: 1500 });
    const partial = useUIStore.persist.getOptions().partialize?.(useUIStore.getState());
    expect(partial).not.toHaveProperty("videoResume");
    useUIStore.getState().setVideoResume(null);
  });
});

describe("obsolete hidden folders setting", () => {
  it("ignores a previously enabled preference", () => {
    const merged = useUIStore.persist
      .getOptions()
      .merge?.({ showHidden: true }, useUIStore.getState());
    expect(merged).not.toHaveProperty("showHidden");
  });
});

describe("empty folders setting", () => {
  it("starts on for existing settings and restores the persisted choice", async () => {
    useUIStore.setState({ ...INITIAL_UI_STATE });
    expect(useUIStore.getState().showEmptyFolders).toBe(true);
    const merged = useUIStore.persist.getOptions().merge?.({}, useUIStore.getState());
    expect(merged).toMatchObject({ showEmptyFolders: true });

    useUIStore.getState().setShowEmptyFolders(false);
    const saved = localStorage.getItem("kova-ui");
    useUIStore.setState({ showEmptyFolders: true });
    localStorage.setItem("kova-ui", saved ?? "");
    await useUIStore.persist.rehydrate();
    expect(useUIStore.getState().showEmptyFolders).toBe(false);
    useUIStore.setState({ ...INITIAL_UI_STATE });
  });
});

describe("scroll restoration intent", () => {
  beforeEach(() => {
    useUIStore.setState({ ...INITIAL_UI_STATE });
  });

  it("is set by Back, Forward, Up and a view switch, and cleared by opening a folder", () => {
    const store = () => useUIStore.getState();
    store().navigateTo("/photos/a");
    store().navigateTo("/photos/a/b");
    expect(store().restoreScroll).toBe(false);

    for (const retrace of [
      () => store().goBack(),
      () => store().goForward(),
      () => store().goUp(),
      () => store().setViewMode("allPhotos"),
    ]) {
      useUIStore.setState({ restoreScroll: false });
      retrace();
      expect(store().restoreScroll).toBe(true);
    }

    store().navigateTo("/photos/c");
    expect(store().restoreScroll).toBe(false);
  });
});

describe("grid zoom steps", () => {
  beforeEach(() => {
    useUIStore.setState({ ...INITIAL_UI_STATE });
  });

  it("steps by whole columns once the grid has a width", async () => {
    const { computeGridLayout } = await import("@/features/grid/layout/layout");
    const columns = () =>
      computeGridLayout(useUIStore.getState().gridWidth, useUIStore.getState().thumbnailSize)
        .columns;
    useUIStore.getState().setGridWidth(1366);
    const start = columns();

    useUIStore.getState().stepGridZoom(1);
    expect(columns()).toBe(start - 1);
    useUIStore.getState().stepGridZoom(1);
    expect(columns()).toBe(start - 2);
    useUIStore.getState().stepGridZoom(-1);
    useUIStore.getState().stepGridZoom(-1);
    useUIStore.getState().stepGridZoom(-1);
    expect(columns()).toBe(start + 1);
  });

  it("never saves the grid's width", () => {
    useUIStore.getState().setGridWidth(1366);
    const saved = localStorage.getItem("kova-ui") ?? "";
    expect(saved).not.toContain("gridWidth");
  });

  it("persists the viewer background and falls back to plain for an unknown value", () => {
    expect(INITIAL_UI_STATE.viewerBackdrop).toBe("plain");
    useUIStore.getState().setViewerBackdrop("blur");
    const options = useUIStore.persist.getOptions();
    expect(options.partialize?.(useUIStore.getState())).toMatchObject({ viewerBackdrop: "blur" });
    const merged = options.merge?.({ viewerBackdrop: "sparkles" }, useUIStore.getState()) as {
      viewerBackdrop: string;
    };
    expect(merged.viewerBackdrop).toBe("plain");
  });

  it("persists the thumbnail rail preference and defaults invalid or older settings to off", async () => {
    expect(INITIAL_UI_STATE.showThumbnailRail).toBe(false);
    useUIStore.getState().setShowThumbnailRail(true);
    const saved = localStorage.getItem("kova-ui");
    useUIStore.setState({ showThumbnailRail: false });
    localStorage.setItem("kova-ui", saved ?? "");
    await useUIStore.persist.rehydrate();
    expect(useUIStore.getState().showThumbnailRail).toBe(true);
    const merge = useUIStore.persist.getOptions().merge;
    expect(merge?.({}, useUIStore.getState())).toMatchObject({ showThumbnailRail: false });
    expect(merge?.({ showThumbnailRail: "yes" }, useUIStore.getState())).toMatchObject({
      showThumbnailRail: false,
    });
  });
});
