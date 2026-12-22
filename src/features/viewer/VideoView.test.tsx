import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useToastStore } from "@/features/trash/toast-store";
import { Viewer } from "@/features/viewer/Viewer";
import {
  VIDEO_START_TIMEOUT_MS,
  VideoView,
  VOLUME_PIN_MS,
} from "@/features/viewer/video/VideoView";
import { openDefault, videoBaseUrl as askForVideoBaseUrl } from "@/lib/bindings";
import { queryClient } from "@/lib/query/query-client";
import { videoUrl } from "@/lib/media/urls";
import { invalidateVideoBaseUrl } from "@/lib/media/video-server";
import { useUIStore } from "@/stores/ui-store";
import type { FileEntry } from "@/types/gallery";

vi.mock("@/lib/bindings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/bindings")>()),
  openDefault: vi.fn(async () => undefined),
  videoBaseUrl: vi.fn(async () => "http://127.0.0.1:4000/token-a"),
  imageDetails: vi.fn(async () => ({})),
}));

const entries: FileEntry[] = [
  { path: "/clips/a.jpg", name: "a.jpg", size: 10, modifiedAtMs: 1, kind: "jpeg" },
  { path: "/clips/b.mp4", name: "b.mp4", size: 20, modifiedAtMs: 2, kind: "mp4" },
  { path: "/clips/c.mp4", name: "c.mp4", size: 30, modifiedAtMs: 3, kind: "mp4" },
];

const play = vi.fn(async () => undefined);
const pause = vi.fn();
const load = vi.fn();

function renderViewer(path: string) {
  const view = render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <Viewer path={path} images={entries} metadata={undefined} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
  return {
    ...view,
    open: (next: string) =>
      view.rerender(
        <QueryClientProvider client={queryClient}>
          <TooltipProvider>
            <Viewer path={next} images={entries} metadata={undefined} />
          </TooltipProvider>
        </QueryClientProvider>,
      ),
  };
}

function video(): HTMLVideoElement {
  const element = document.querySelector("video");
  if (!element) throw new Error("no video element");
  return element;
}

beforeEach(() => {
  play.mockClear();
  pause.mockClear();
  load.mockClear();
  vi.mocked(openDefault).mockClear();
  vi.mocked(askForVideoBaseUrl).mockReset();
  vi.mocked(askForVideoBaseUrl).mockResolvedValue("http://127.0.0.1:4000/token-a");
  invalidateVideoBaseUrl();
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(play);
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(pause);
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(load);
});

afterEach(() => {
  vi.useRealTimers();
});

afterAll(() => {
  vi.restoreAllMocks();
});

describe("video viewer", () => {
  it("renders a video from the local video server with the thumbnail underneath", async () => {
    renderViewer("/clips/b.mp4");
    const element = video();
    await waitFor(() =>
      expect(element.getAttribute("src")).toBe(
        videoUrl("http://127.0.0.1:4000/token-a", "/clips/b.mp4", 2),
      ),
    );
    expect(element.autoplay).toBe(true);
    expect(element.controls).toBe(false);
    expect(screen.getByTestId("viewer-placeholder")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Rotate left" })).not.toBeInTheDocument();
  });

  it("applies the stored volume and puts back a volume Kova did not set, without saving it", () => {
    useUIStore.setState({ videoVolume: 0.4, videoMuted: true });
    renderViewer("/clips/b.mp4");
    const element = video();
    expect(element.volume).toBeCloseTo(0.4);
    expect(element.muted).toBe(true);

    // The sound server restores its own volume for the new stream; WebKit reports it.
    element.volume = 0.0013;
    element.muted = false;
    fireEvent(element, new Event("volumechange"));
    expect(element.volume).toBeCloseTo(0.4);
    expect(element.muted).toBe(true);
    expect(useUIStore.getState()).toMatchObject({ videoVolume: 0.4, videoMuted: true });

    // Shortly after the first frame, outside changes (the system mixer) are left alone, and
    // still not saved.
    const now = vi.spyOn(performance, "now").mockReturnValue(1_000);
    fireEvent(element, new Event("playing"));
    now.mockReturnValue(1_000 + VOLUME_PIN_MS + 1);
    element.volume = 0.2;
    fireEvent(element, new Event("volumechange"));
    expect(element.volume).toBeCloseTo(0.2);
    expect(useUIStore.getState().videoVolume).toBe(0.4);
    now.mockRestore();
  });

  it("saves the volume changed with Kova's own controls", async () => {
    const user = userEvent.setup();
    useUIStore.setState({ videoVolume: 0.4, videoMuted: false });
    renderViewer("/clips/b.mp4");
    await user.keyboard("{ArrowUp}");
    expect(video().volume).toBeCloseTo(0.5);
    expect(useUIStore.getState().videoVolume).toBeCloseTo(0.5);
  });

  it("toggles playback with Space and mute with M", async () => {
    const user = userEvent.setup();
    renderViewer("/clips/b.mp4");
    const element = video();
    Object.defineProperty(element, "paused", { value: true, configurable: true });
    await user.keyboard(" ");
    expect(play).toHaveBeenCalledTimes(1);
    Object.defineProperty(element, "paused", { value: false, configurable: true });
    await user.keyboard(" ");
    expect(pause).toHaveBeenCalledTimes(1);

    element.muted = false;
    await user.keyboard("m");
    expect(element.muted).toBe(true);
    expect(useUIStore.getState().videoMuted).toBe(true);
  });

  it("seeks 5 seconds with arrows and browses files only with Page keys", async () => {
    const user = userEvent.setup();
    const openViewer = vi.spyOn(useUIStore.getState(), "openViewer");
    useUIStore.setState({ openViewer });
    renderViewer("/clips/b.mp4");
    const element = video();
    Object.defineProperty(element, "duration", { value: 60, configurable: true });
    element.currentTime = 20;
    await user.keyboard("{ArrowRight}");
    expect(element.currentTime).toBe(25);
    await user.keyboard("{ArrowLeft}{ArrowLeft}");
    expect(element.currentTime).toBe(15);
    expect(openViewer).not.toHaveBeenCalled();

    await user.keyboard("{PageDown}");
    expect(openViewer).toHaveBeenCalledWith("/clips/c.mp4");
    await user.keyboard("{PageUp}");
    expect(openViewer).toHaveBeenCalledWith("/clips/a.jpg");
  });

  it("shows hidden controls on a key seek, with the count on the playhead", () => {
    vi.useFakeTimers();
    renderViewer("/clips/b.mp4");
    const element = video();
    Object.defineProperty(element, "duration", { value: 60, configurable: true });
    Object.defineProperty(element, "paused", { value: false, configurable: true });
    fireEvent.play(element);
    act(() => vi.advanceTimersByTime(2100));
    const bar = screen.getByTestId("video-controls");
    expect(bar).toHaveAttribute("data-visible", "false");
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(bar).toHaveAttribute("data-visible", "true");
    expect(bar).toContainElement(screen.getByTestId("video-seek-feedback"));
    expect(screen.getByTestId("video-seek-feedback")).toHaveTextContent("+5");
    act(() => vi.advanceTimersByTime(2100));
    expect(bar).toHaveAttribute("data-visible", "false");
  });

  it("lays the shared rail over a full-height video and hides it with the controls", () => {
    vi.useFakeTimers();
    useUIStore.getState().setShowThumbnailRail(true);
    const view = renderViewer("/clips/a.jpg");
    const dock = screen.getByTestId("thumbnail-rail-dock");
    expect(dock).toHaveClass("relative");
    expect(screen.getByTestId("viewer-media-area")).toHaveClass("top-10");

    view.open("/clips/b.mp4");
    // A first frame, so the start timeout does not turn it into the "can't play" card.
    fireEvent.loadedData(video());
    fireEvent.play(video());
    const player = screen.getByTestId("video-player");
    expect(screen.getByTestId("thumbnail-rail-dock")).toBe(dock);
    expect(player).not.toContainElement(dock);
    expect(dock).toHaveClass("absolute", "bottom-0");
    expect(screen.getByTestId("viewer-media-area")).not.toHaveClass("top-10");
    expect(dock).toHaveAttribute("data-hidden", "false");

    act(() => vi.advanceTimersByTime(2100));
    expect(screen.getByTestId("video-controls")).toHaveAttribute("data-visible", "false");
    expect(dock).toHaveAttribute("data-hidden", "true");
    expect(dock).toHaveAttribute("inert");
    const next = screen.getByRole("button", { name: "Next file" });
    expect(next).toHaveClass("opacity-0");
    fireEvent.pointerMove(video());
    expect(next).toHaveClass("opacity-100");
    expect(dock).toHaveAttribute("data-hidden", "false");

    // A pointer resting on the rail keeps it and the bar.
    fireEvent.pointerEnter(dock, { pointerType: "mouse", buttons: 0 });
    act(() => vi.advanceTimersByTime(2100));
    expect(screen.getByTestId("video-controls")).toHaveAttribute("data-visible", "true");
    expect(dock).toHaveAttribute("data-hidden", "false");
    fireEvent.pointerLeave(dock);
    act(() => vi.advanceTimersByTime(151 + 2100));
    expect(dock).toHaveAttribute("data-hidden", "true");

    // Paused, the bar stays and so does the rail.
    fireEvent.pause(video());
    expect(screen.getByTestId("video-controls")).toHaveAttribute("data-visible", "true");
    expect(dock).toHaveAttribute("data-hidden", "false");

    view.open("/clips/c.mp4");
    expect(screen.getByTestId("thumbnail-rail-dock")).toBe(dock);
    view.open("/clips/a.jpg");
    expect(screen.getByTestId("thumbnail-rail-dock")).toBe(dock);
    expect(dock).toHaveClass("relative");
    expect(dock).toHaveAttribute("data-hidden", "false");
    expect(dock).toHaveAttribute("data-state", "open");
  });

  it("hides fullscreen controls under a resting pointer but not during a drag, with no rail", () => {
    vi.useFakeTimers();
    useUIStore.getState().setShowThumbnailRail(true);
    renderViewer("/clips/b.mp4");
    const bar = screen.getByTestId("video-controls");
    fireEvent.pointerEnter(bar);
    const player = screen.getByTestId("video-player");
    Object.defineProperty(document, "fullscreenElement", { configurable: true, value: player });
    try {
      fireEvent(document, new Event("fullscreenchange"));
      // Only the player shows in fullscreen, and the rail is not part of it.
      expect(player).not.toContainElement(screen.getByTestId("thumbnail-rail-dock"));
      expect(bar).toHaveClass("bottom-0", "inset-x-0");
      fireEvent.pointerEnter(bar);
      act(() => vi.advanceTimersByTime(2100));
      expect(bar).toHaveAttribute("data-visible", "false");

      fireEvent.pointerMove(video());
      expect(bar).toHaveAttribute("data-visible", "true");
      const progress = screen.getByRole("slider", { name: "Video progress" });
      fireEvent.pointerDown(progress, { button: 0 });
      act(() => vi.advanceTimersByTime(2100));
      expect(bar).toHaveAttribute("data-visible", "true");
      fireEvent.pointerUp(progress);
      expect(bar).toHaveAttribute("data-visible", "false");
    } finally {
      Reflect.deleteProperty(document, "fullscreenElement");
    }
  });

  it("ignores zoom keys and double-click on a video", async () => {
    const user = userEvent.setup();
    renderViewer("/clips/b.mp4");
    await user.keyboard("+");
    await user.keyboard("0");
    await user.dblClick(video());
    expect(screen.queryByLabelText("Zoom level")).not.toBeInTheDocument();
    expect(video().style.transform).toBe("");
  });

  it("explains that videos cannot be edited or rotated", async () => {
    const user = userEvent.setup();
    renderViewer("/clips/b.mp4");
    await user.keyboard("e");
    expect(useToastStore.getState().toast?.message).toBe("Videos can't be rotated or edited");
    useToastStore.getState().dismiss();
    await user.keyboard("r");
    expect(useToastStore.getState().toast?.message).toBe("Videos can't be rotated or edited");
  });

  it("clears the source when stepping away", () => {
    const view = renderViewer("/clips/b.mp4");
    const first = video();
    view.open("/clips/a.jpg");
    expect(first.getAttribute("src")).toBeNull();
    expect(pause).toHaveBeenCalled();
    expect(load).toHaveBeenCalled();
    expect(document.querySelector("video")).toBeNull();
  });

  it("does not preload neighbouring videos", () => {
    const created: string[] = [];
    const original = window.Image;
    class SpyImage extends original {
      constructor() {
        super();
        Object.defineProperty(this, "src", {
          set: (value: string) => created.push(value),
          get: () => "",
        });
      }
    }
    vi.stubGlobal("Image", SpyImage);
    renderViewer("/clips/a.jpg");
    vi.unstubAllGlobals();
    expect(created).toEqual([]);
  });

  it("shows the fallback with Open in default app after an error", async () => {
    const user = userEvent.setup();
    renderViewer("/clips/b.mp4");
    await waitFor(() => expect(video().getAttribute("src")).not.toBeNull());
    fireEvent.error(video());
    await waitFor(() => expect(video().getAttribute("src")).not.toBeNull());
    fireEvent.error(video());
    expect(screen.getByText("This video can't be played here")).toBeInTheDocument();
    expect(screen.getByTestId("viewer-placeholder")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Open in default app" }));
    expect(openDefault).toHaveBeenCalledWith("/clips/b.mp4");
  });

  it("retries once with a fresh base URL after a media error before the fallback", async () => {
    vi.mocked(askForVideoBaseUrl)
      .mockResolvedValueOnce("http://127.0.0.1:4000/token-a")
      .mockResolvedValueOnce("http://127.0.0.1:5000/token-b");
    renderViewer("/clips/b.mp4");
    await waitFor(() =>
      expect(video().getAttribute("src")).toBe(
        videoUrl("http://127.0.0.1:4000/token-a", "/clips/b.mp4", 2),
      ),
    );

    fireEvent.error(video());

    await waitFor(() =>
      expect(video().getAttribute("src")).toBe(
        videoUrl("http://127.0.0.1:5000/token-b", "/clips/b.mp4", 2),
      ),
    );
    expect(screen.queryByText("This video can't be played here")).not.toBeInTheDocument();
    expect(askForVideoBaseUrl).toHaveBeenCalledTimes(2);

    fireEvent.error(video());
    expect(screen.getByText("This video can't be played here")).toBeInTheDocument();
    expect(askForVideoBaseUrl).toHaveBeenCalledTimes(2);
  });

  it("shows the fallback at once, without loading, when the webview cannot play the codec", () => {
    vi.spyOn(HTMLMediaElement.prototype, "canPlayType").mockReturnValue("");
    const ref = { current: null };
    render(<VideoView entry={entries[1]} codec="hevc" placeholderSrc="" controls videoRef={ref} />);
    expect(screen.getByText("This video can't be played here")).toBeInTheDocument();
    expect(document.querySelector("video")).toBeNull();
    expect(askForVideoBaseUrl).not.toHaveBeenCalled();
  });

  it("shows the fallback when the server cannot be reached", async () => {
    vi.mocked(askForVideoBaseUrl).mockRejectedValue(new Error("no server"));
    renderViewer("/clips/b.mp4");
    expect(await screen.findByText("This video can't be played here")).toBeInTheDocument();
  });

  it("falls back when nothing plays within the timeout, but not once playing", () => {
    vi.useFakeTimers();
    renderViewer("/clips/b.mp4");
    act(() => {
      fireEvent(video(), new Event("playing"));
    });
    act(() => {
      vi.advanceTimersByTime(VIDEO_START_TIMEOUT_MS + 100);
    });
    expect(screen.queryByText("This video can't be played here")).not.toBeInTheDocument();
  });

  it("falls back after the timeout when it never plays", () => {
    vi.useFakeTimers();
    renderViewer("/clips/b.mp4");
    act(() => {
      vi.advanceTimersByTime(VIDEO_START_TIMEOUT_MS + 100);
    });
    expect(screen.getByText("This video can't be played here")).toBeInTheDocument();
  });

  it("applies the resume time once and clears it", () => {
    useUIStore.setState({ videoResume: { path: "/clips/b.mp4", timeMs: 12_500 } });
    renderViewer("/clips/b.mp4");
    const element = video();
    fireEvent(element, new Event("loadedmetadata"));
    expect(element.currentTime).toBe(12.5);
    expect(useUIStore.getState().videoResume).toBeNull();

    element.currentTime = 0;
    fireEvent(element, new Event("loadedmetadata"));
    expect(element.currentTime).toBe(0);
  });

  it("ignores a resume for another video", () => {
    useUIStore.setState({ videoResume: { path: "/clips/c.mp4", timeMs: 5_000 } });
    renderViewer("/clips/b.mp4");
    fireEvent(video(), new Event("loadedmetadata"));
    expect(video().currentTime).toBe(0);
    expect(useUIStore.getState().videoResume).not.toBeNull();
  });
});
