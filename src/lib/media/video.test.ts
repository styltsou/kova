import { afterEach, describe, expect, it, vi } from "vitest";
import { invalidateVideoBaseUrl, videoBaseUrl } from "@/lib/media/video-server";
import { canPlayVideo } from "@/lib/media/video";
import { encodePathBase64Url, videoUrl } from "@/lib/media/urls";
import { videoBaseUrl as askForVideoBaseUrl } from "@/lib/bindings";

vi.mock("@/lib/bindings", () => ({
  videoBaseUrl: vi.fn(),
}));

afterEach(() => {
  invalidateVideoBaseUrl();
});

describe("videoUrl", () => {
  it("joins the base, the base64url key and the version", () => {
    const url = videoUrl("http://127.0.0.1:41234/abc123", "/clips/b.mp4", 42);
    expect(url).toBe(`http://127.0.0.1:41234/abc123/${encodePathBase64Url("/clips/b.mp4")}?v=42`);
    expect(url).not.toContain("clips");
  });
});

describe("canPlayVideo", () => {
  function answer(result: (type: string) => CanPlayTypeResult) {
    return vi.spyOn(HTMLMediaElement.prototype, "canPlayType").mockImplementation(result);
  }

  it("asks with the mapped codec string and a MIME from the kind", () => {
    const spy = answer(() => "probably");
    expect(canPlayVideo("mp4", "h264")).toBe(true);
    expect(canPlayVideo("mov", "hevc")).toBe(true);
    expect(canPlayVideo("webm", "vp9")).toBe(true);
    expect(canPlayVideo("webm", "vp8")).toBe(true);
    expect(canPlayVideo("mp4", "av1")).toBe(true);
    expect(canPlayVideo("mkv", "h264")).toBe(true);
    expect(spy.mock.calls.map(([type]) => type)).toEqual([
      'video/mp4; codecs="avc1.640028"',
      'video/mp4; codecs="hvc1.1.6.L120.90"',
      'video/webm; codecs="vp09.00.10.08"',
      'video/webm; codecs="vp8"',
      'video/mp4; codecs="av01.0.08M.08"',
      'video/x-matroska; codecs="avc1.640028"',
    ]);
  });

  it("returns false when the webview answers with an empty string", () => {
    answer(() => "");
    expect(canPlayVideo("mov", "hevc")).toBe(false);
  });

  it("returns true for an unknown or missing codec without asking", () => {
    const spy = answer(() => "");
    expect(canPlayVideo("mp4", undefined)).toBe(true);
    expect(canPlayVideo("mp4", "prores")).toBe(true);
    expect(spy).not.toHaveBeenCalled();
  });

  it("treats a maybe as playable", () => {
    answer(() => "maybe");
    expect(canPlayVideo("mp4", "h264")).toBe(true);
  });
});

describe("videoBaseUrl", () => {
  it("asks once and caches until invalidated", async () => {
    vi.mocked(askForVideoBaseUrl)
      .mockResolvedValueOnce("http://127.0.0.1:1/a")
      .mockResolvedValueOnce("http://127.0.0.1:2/b");
    expect(await videoBaseUrl()).toBe("http://127.0.0.1:1/a");
    expect(await videoBaseUrl()).toBe("http://127.0.0.1:1/a");
    expect(askForVideoBaseUrl).toHaveBeenCalledTimes(1);
    invalidateVideoBaseUrl();
    expect(await videoBaseUrl()).toBe("http://127.0.0.1:2/b");
    expect(askForVideoBaseUrl).toHaveBeenCalledTimes(2);
  });

  it("does not cache a failure", async () => {
    vi.mocked(askForVideoBaseUrl)
      .mockRejectedValueOnce(new Error("no server"))
      .mockResolvedValueOnce("http://127.0.0.1:3/c");
    await expect(videoBaseUrl()).rejects.toThrow("no server");
    expect(await videoBaseUrl()).toBe("http://127.0.0.1:3/c");
  });
});
