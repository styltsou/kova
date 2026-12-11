import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { GalleryTile } from "@/features/grid/tiles/GalleryTile";
import { ImageTile } from "@/features/grid/tiles/ImageTile";
import type { GalleryItem } from "@/features/grid/items";

vi.mock("@/features/grid/tiles/ImageTile", () => ({
  ImageTile: vi.fn(() => <button>Photo</button>),
}));

describe("GalleryTile memoization", () => {
  it("skips unchanged tiles and updates only when a tile prop changes", () => {
    const item: GalleryItem = {
      kind: "image",
      entry: { path: "/photos/a.jpg", name: "a.jpg", kind: "jpeg", size: 1, modifiedAtMs: 1 },
    };
    const props = {
      item,
      index: 0,
      tileSize: 180,
      meta: undefined,
      selected: false,
      selectionMode: false,
      focused: false,
      folderCaption: false,
      previewing: false,
      preloading: false,
      onPreviewReader: vi.fn(),
      onPreviewEnd: vi.fn(),
      onSelect: vi.fn(),
    };
    vi.mocked(ImageTile).mockClear();
    const { rerender } = render(<GalleryTile {...props} />);
    expect(ImageTile).toHaveBeenCalledTimes(1);
    rerender(<GalleryTile {...props} />);
    expect(ImageTile).toHaveBeenCalledTimes(1);
    rerender(<GalleryTile {...props} focused />);
    expect(ImageTile).toHaveBeenCalledTimes(2);
  });
});
