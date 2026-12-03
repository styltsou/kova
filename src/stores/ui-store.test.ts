import { describe, expect, it } from "vitest";
import { INITIAL_UI_STATE, useUIStore } from "@/stores/ui-store";

describe("ui store persistence", () => {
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
    expect(options.version).toBe(5);
  });

  it("keeps video settings that were already saved", () => {
    const migrated = useUIStore.persist
      .getOptions()
      .migrate?.({ showVideos: false, videoVolume: 0.25, videoMuted: true }, 5) as Record<
      string,
      unknown
    >;
    expect(migrated).toMatchObject({ showVideos: false, videoVolume: 0.25, videoMuted: true });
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
