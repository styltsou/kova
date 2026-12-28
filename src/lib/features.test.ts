import { describe, expect, it } from "vitest";
import { mediaNoun, videoSupport } from "@/lib/features";

describe("build features", () => {
  it("supports videos only when Rust says so", () => {
    window.__KOVA_VIDEO__ = true;
    expect(videoSupport()).toBe(true);
    expect(mediaNoun("or")).toBe("photos or videos");
    expect(mediaNoun("and")).toBe("photos and videos");

    for (const value of [false, undefined]) {
      window.__KOVA_VIDEO__ = value;
      expect(videoSupport()).toBe(false);
      expect(mediaNoun("or")).toBe("photos");
    }
  });
});
