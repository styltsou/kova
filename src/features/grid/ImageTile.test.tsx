import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { ImageTile, THUMBNAIL_RETRY_DELAYS_MS } from "@/features/grid/ImageTile";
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
  vi.useRealTimers();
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

  it("retries a thumbnail that failed while scrolling, and shows it", () => {
    // Fast scrolling drops queued thumbnail jobs; a tile still on screen gets that as an error.
    vi.useFakeTimers();
    render(tile());
    const first = image().getAttribute("src");
    fireEvent.error(image());
    expect(screen.queryByText("Preview unavailable")).not.toBeInTheDocument();

    act(() => vi.advanceTimersByTime(THUMBNAIL_RETRY_DELAYS_MS[0]));
    expect(image().getAttribute("src")).not.toBe(first);
    fireEvent.load(image());
    expect(image()).toHaveClass("opacity-100");
  });

  it("shows a placeholder once every retry has failed", () => {
    vi.useFakeTimers();
    render(tile());
    for (const delay of THUMBNAIL_RETRY_DELAYS_MS) {
      fireEvent.error(image());
      expect(screen.queryByText("Preview unavailable")).not.toBeInTheDocument();
      act(() => vi.advanceTimersByTime(delay));
    }
    fireEvent.error(image());
    expect(screen.getByText("Preview unavailable")).toBeInTheDocument();
  });

  it("does not retry after the tile is gone", () => {
    vi.useFakeTimers();
    const { unmount } = render(tile());
    fireEvent.error(image());
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
