import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ImageTile } from "@/features/grid/ImageTile";
import type { FileEntry } from "@/types/gallery";

function entry(modifiedAtMs = 1): FileEntry {
  return { kind: "jpeg", path: "/photos/a.jpg", name: "a.jpg", modifiedAtMs, size: 10 };
}

function tile(modifiedAtMs = 1) {
  return (
    <ImageTile
      entry={entry(modifiedAtMs)}
      meta={undefined}
      tileSize={160}
      index={0}
      selected={false}
      selectionMode={false}
      focused={false}
      onClick={() => undefined}
    />
  );
}

function image(): HTMLImageElement {
  const img = screen.getByRole("button", { name: "a.jpg" }).querySelector("img");
  if (!img) throw new Error("no img");
  return img;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ImageTile", () => {
  it("shows a thumbnail the browser already has when the tile mounts", () => {
    // Scrolling back to a tile mounts it again; its thumbnail is cached and may report
    // `load` before React's effects run. It must not stay hidden.
    vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(true);
    vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(256);
    render(tile());
    expect(image()).toHaveClass("opacity-100");
  });

  it("hides the image until it loads, and again when the photo changes", () => {
    const { rerender } = render(tile(1));
    expect(image()).toHaveClass("opacity-0");
    fireEvent.load(image());
    expect(image()).toHaveClass("opacity-100");

    rerender(tile(2));
    expect(image()).toHaveClass("opacity-0");
    fireEvent.load(image());
    expect(image()).toHaveClass("opacity-100");
  });

  it("shows a placeholder when the thumbnail fails", () => {
    render(tile());
    fireEvent.error(image());
    expect(screen.getByText("Preview unavailable")).toBeInTheDocument();
  });
});
