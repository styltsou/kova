import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useImagePreload } from "@/features/viewer/image/use-image-preload";
import { mediaUrl } from "@/lib/media/urls";
import type { FileEntry } from "@/types/gallery";

afterEach(() => vi.unstubAllGlobals());

describe("viewer neighbour preloading", () => {
  it("keeps decoded neighbours across navigation, excludes video and evicts distant photos", () => {
    const made: PreloadedImage[] = [];
    class PreloadedImage {
      src = "";
      decoding = "";
      decode = vi.fn(async () => undefined);
      constructor() {
        made.push(this);
      }
    }
    vi.stubGlobal("Image", PreloadedImage);
    const images: FileEntry[] = Array.from({ length: 8 }, (_, index) => ({
      path: `/photos/${index}.${index === 3 ? "mp4" : "jpg"}`,
      name: `${index}`,
      kind: index === 3 ? "mp4" : "jpeg",
      size: 1,
      modifiedAtMs: 1,
    }));
    const { rerender } = renderHook((index) => useImagePreload(images, index), { initialProps: 2 });
    expect(made.map((image) => image.src)).toEqual(
      [0, 1, 4].map((index) => mediaUrl(images[index]!.path, 1)),
    );
    expect(made.every((image) => image.decoding === "async")).toBe(true);
    expect(made.every((image) => image.decode.mock.calls.length === 1)).toBe(true);
    rerender(2);
    expect(made).toHaveLength(3);
    rerender(3);
    // Photos 1 and 4 are retained; only 2 and 5 are new.
    expect(made.slice(3).map((image) => image.src)).toEqual(
      [2, 5].map((index) => mediaUrl(images[index]!.path, 1)),
    );
    rerender(6);
    rerender(2);
    // 0 and 1 left the window and are decoded anew; 4 was retained.
    expect(made.slice(-2).map((image) => image.src)).toEqual(
      [0, 1].map((index) => mediaUrl(images[index]!.path, 1)),
    );
    expect(made.some((image) => image.src === mediaUrl(images[3]!.path, 1))).toBe(false);
  });
});
