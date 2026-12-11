import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render as renderUI, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ImageTile } from "@/features/grid/tiles/ImageTile";
import { THUMBNAIL_RETRY_DELAYS_MS } from "@/components/shared/media/use-thumbnail-retry";
import type { FileEntry, ImageMeta } from "@/types/gallery";

function entry(modifiedAtMs = 1): FileEntry {
  return { kind: "jpeg", path: "/photos/a.jpg", name: "a.jpg", modifiedAtMs, size: 10 };
}

const render = (ui: ReactElement) => renderUI(ui, { wrapper: TooltipProvider });

function tile(modifiedAtMs = 1, tileSize = 160, bucketSize?: number) {
  return (
    <ImageTile
      entry={entry(modifiedAtMs)}
      meta={undefined}
      tileSize={tileSize}
      bucketSize={bucketSize}
      index={0}
      selected={false}
      selectionMode={false}
      focused={false}
      onClick={() => undefined}
    />
  );
}

vi.mock("@/lib/media/video-server", () => ({
  videoBaseUrl: vi.fn(async () => "http://127.0.0.1:4000/tok"),
  invalidateVideoBaseUrl: vi.fn(),
}));

function image(): HTMLImageElement {
  const img = screen.getByRole("button", { name: "a.jpg" }).querySelector("img");
  if (!img) throw new Error("no img");
  return img;
}

function videoTile(
  durationMs: number | undefined,
  previewing = false,
  kind: FileEntry["kind"] = "mp4",
) {
  const video: FileEntry = {
    kind,
    path: "/v/clip.mp4",
    name: "clip.mp4",
    modifiedAtMs: 1,
    size: 9,
  };
  const meta: ImageMeta = {
    path: video.path,
    width: 1920,
    height: 1080,
    orientation: 1,
    dateTakenMs: null,
    ...(durationMs !== undefined ? { durationMs } : {}),
  };
  return (
    <ImageTile
      entry={video}
      meta={meta}
      tileSize={160}
      index={0}
      selected={false}
      selectionMode={false}
      focused={false}
      onClick={() => undefined}
      previewing={previewing}
    />
  );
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

  it("shows the duration pill on a video tile and leaves it out of a photo tile", () => {
    const { unmount } = render(videoTile(63_000));
    expect(screen.getByTestId("video-badge")).toHaveTextContent("1:03");
    expect(screen.getByTestId("video-badge").querySelector("svg")).toBeNull();
    unmount();
    render(tile());
    expect(screen.queryByTestId("video-badge")).not.toBeInTheDocument();
  });

  it("shows the play glyph in the pill while the duration is unknown", () => {
    render(videoTile(undefined));
    expect(screen.getByTestId("video-badge").querySelector("svg")).toBeInTheDocument();
    expect(screen.getByTestId("video-badge")).not.toHaveTextContent(/\d/);
  });

  it("replaces the filename pill with a full-name tooltip on compact tiles", async () => {
    const user = userEvent.setup();
    const { rerender } = render(tile(1, 180));
    expect(screen.queryByTestId("filename-pill")).not.toBeInTheDocument();
    await user.hover(screen.getByRole("button", { name: "a.jpg" }));
    expect(await screen.findByRole("tooltip")).toHaveTextContent("a.jpg");
    await user.unhover(screen.getByRole("button", { name: "a.jpg" }));
    rerender(tile(1, 240));
    expect(screen.getByTestId("filename-pill")).toHaveTextContent("a.jpg");
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
  });

  it("keeps the same caption mode across different masonry heights", () => {
    const { rerender } = render(
      <>
        {tile(1, 300, 90)}
        {tile(1, 300, 300)}
      </>,
    );
    expect(screen.getAllByTestId("filename-pill")).toHaveLength(2);
    rerender(
      <>
        {tile(1, 180, 90)}
        {tile(1, 180, 180)}
      </>,
    );
    expect(screen.queryByTestId("filename-pill")).not.toBeInTheDocument();
  });

  it("shows the video fallback immediately, including while a failed request retries", () => {
    vi.useFakeTimers();
    render(videoTile(5_000, false, "webm"));
    expect(screen.getByTestId("video-placeholder")).toHaveAttribute("width", "32");
    expect(screen.getByTestId("video-placeholder")).toHaveAttribute("viewBox", "0 0 32 32");
    expect(screen.getByText("No preview")).toHaveClass("text-xs");

    const img = screen.getByRole("button", { name: /clip\.mp4/ }).querySelector("img");
    if (!img) throw new Error("no img");
    fireEvent.error(img);
    expect(screen.getByText("No preview")).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(THUMBNAIL_RETRY_DELAYS_MS[0]));
    const retried = screen.getByRole("button", { name: /clip\.mp4/ }).querySelector("img");
    if (!retried) throw new Error("no retry img");
    fireEvent.load(retried);

    expect(screen.queryByText("No preview")).not.toBeInTheDocument();
    expect(retried).toHaveClass("opacity-100");
  });

  it("shows the film placeholder when a video thumbnail fails for good", () => {
    vi.useFakeTimers();
    render(videoTile(5_000));
    const img = screen.getByRole("button", { name: /clip\.mp4/ }).querySelector("img");
    if (!img) throw new Error("no img");
    for (let i = 0; i <= THUMBNAIL_RETRY_DELAYS_MS.length; i += 1) {
      const current = screen.getByRole("button", { name: /clip\.mp4/ }).querySelector("img");
      if (!current) break;
      fireEvent.error(current);
      act(() => {
        vi.advanceTimersByTime(2_000);
      });
    }
    expect(screen.getByTestId("video-placeholder")).toBeInTheDocument();
    expect(screen.getByTestId("video-badge")).toBeInTheDocument();
  });

  it("lays the preview over the thumbnail only while previewing a video", async () => {
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => undefined);

    const { rerender } = render(videoTile(10_000));
    expect(screen.queryByTestId("hover-preview")).toBeNull();

    rerender(videoTile(10_000, true));
    const preview = screen.getByTestId("hover-preview");
    expect(preview).toHaveClass("object-cover", "opacity-0");
    // The thumbnail stays underneath.
    expect(screen.getByRole("button", { name: /clip\.mp4/ }).querySelector("img")).not.toBeNull();

    rerender(videoTile(10_000, false));
    expect(screen.queryByTestId("hover-preview")).toBeNull();

    // Photos never preview.
    render(
      <ImageTile
        entry={entry()}
        meta={undefined}
        tileSize={160}
        index={1}
        selected={false}
        selectionMode={false}
        focused={false}
        onClick={() => undefined}
        previewing
      />,
    );
    expect(screen.queryAllByTestId("hover-preview")).toHaveLength(0);
    await act(async () => undefined);
  });
});
