import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { BUFFERING_SPINNER_DELAY_MS, SEEK_FEEDBACK_MS } from "@/features/viewer/video/constants";
import { VideoPlayer } from "@/features/viewer/video/VideoPlayer";
import { formatTime } from "@/features/viewer/video/format";
import type { VideoKeyHandler } from "@/features/viewer/video/types";
import { installHoverLifecycle } from "@/lib/hover";

const play = vi.fn(async () => undefined);
const pause = vi.fn();

function setup(controls = true, rail?: ReactNode) {
  const videoRef = { current: null as HTMLVideoElement | null };
  const keysRef = { current: null as VideoKeyHandler | null };
  const tree = (visible: boolean, infoOpen = false) => (
    <TooltipProvider>
      <VideoPlayer
        videoRef={videoRef}
        controls={visible}
        infoOpen={infoOpen}
        keysRef={keysRef}
        rail={rail}
      >
        <video ref={videoRef} aria-label="clip" />
      </VideoPlayer>
    </TooltipProvider>
  );
  const view = render(tree(controls));
  const element = videoRef.current;
  if (!element) throw new Error("no video");
  Object.defineProperty(element, "duration", { value: 60, configurable: true });
  Object.defineProperty(element, "paused", { value: true, configurable: true, writable: true });
  act(() => {
    fireEvent(element, new Event("loadedmetadata"));
  });
  const press = (key: string, init: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent("keydown", { key, cancelable: true, ...init });
    let used = false;
    act(() => {
      used = keysRef.current?.(event) ?? false;
    });
    return used;
  };
  return {
    ...view,
    element,
    press,
    rerenderWith: (visible: boolean) => view.rerender(tree(visible)),
    setInfoOpen: (open: boolean) => view.rerender(tree(controls, open)),
  };
}

beforeEach(() => {
  play.mockClear();
  pause.mockClear();
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(play);
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(pause);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("VideoPlayer", () => {
  it("moves controls with the info panel in the window, but not in fullscreen", () => {
    const { setInfoOpen } = setup(true, <span>Rail</span>);
    const area = screen.getByTestId("video-controls-area");
    expect(area).not.toHaveClass("mr-[min(20.75rem,100%)]");
    setInfoOpen(true);
    expect(area).toHaveClass("mr-[min(20.75rem,100%)]", "duration-200");
    Object.defineProperty(document, "fullscreenElement", {
      configurable: true,
      value: screen.getByTestId("video-player"),
    });
    try {
      fireEvent(document, new Event("fullscreenchange"));
      expect(area).not.toHaveClass("mr-[min(20.75rem,100%)]");
    } finally {
      Reflect.deleteProperty(document, "fullscreenElement");
    }
    fireEvent(document, new Event("fullscreenchange"));
    expect(area).toHaveClass("mr-[min(20.75rem,100%)]");
    setInfoOpen(false);
    expect(area).not.toHaveClass("mr-[min(20.75rem,100%)]");
  });
  it("floats controls over windowed video and keeps the fullscreen rail at the bottom", () => {
    const { rerenderWith } = setup(true, <span>Rail</span>);
    const bar = screen.getByTestId("video-controls");
    expect(bar).toHaveClass("bottom-0", "max-w-3xl", "rounded-xl");
    expect(screen.queryByText("Rail")).not.toBeInTheDocument();
    const player = screen.getByTestId("video-player");
    Object.defineProperty(document, "fullscreenElement", { configurable: true, value: player });
    try {
      fireEvent(document, new Event("fullscreenchange"));
    } finally {
      Reflect.deleteProperty(document, "fullscreenElement");
    }
    const overlay = screen.getByTestId("video-rail-overlay");
    expect(overlay).toHaveClass("bottom-0", "z-40");
    expect(bar).toHaveClass("bottom-0", "z-30");
    rerenderWith(false);
    expect(bar).toHaveAttribute("data-visible", "false");
    expect(overlay).toHaveClass("bottom-0");
    fireEvent(document, new Event("fullscreenchange"));
    expect(screen.queryByText("Rail")).not.toBeInTheDocument();
    expect(bar).toHaveAttribute("data-visible", "true");
  });
  it.each(["blur", "kova:window-pointer-left"])(
    "clears the scrubber time and volume hover on %s without pausing viewer playback",
    (event) => {
      const disposeHover = installHoverLifecycle();
      try {
        setup();
        const progress = screen.getByRole("slider", { name: "Video progress" });
        fireEvent.pointerMove(progress, { clientX: 20, pointerType: "mouse" });
        const volume = screen.getByRole("button", { name: "Mute video" }).parentElement!;
        fireEvent.pointerEnter(volume, { pointerType: "mouse" });
        expect(screen.getByTestId("video-hover-time")).toBeInTheDocument();
        expect(screen.getByTestId("video-volume-slider")).toHaveAttribute("data-open", "true");
        act(() => window.dispatchEvent(new Event(event)));
        expect(screen.queryByTestId("video-hover-time")).toBeNull();
        expect(screen.getByTestId("video-volume-slider")).toHaveAttribute("data-open", "false");
        expect(pause).not.toHaveBeenCalled();
      } finally {
        disposeHover();
      }
    },
  );

  it("formats times", () => {
    expect(formatTime(42)).toBe("0:42");
    expect(formatTime(3_790)).toBe("1:03:10");
    expect(formatTime(Number.NaN)).toBe("0:00");
  });

  it("does not use the webview's own controls and shows the duration", () => {
    const { element } = setup();
    expect(element.controls).toBe(false);
    expect(screen.getByTestId("video-time")).toHaveTextContent("0:00 / 1:00");
  });

  it("plays and pauses from the bar, and from the picture", async () => {
    const user = userEvent.setup();
    const { element } = setup();
    await user.click(screen.getByTestId("video-toggle"));
    expect(play).toHaveBeenCalledTimes(1);
    Object.defineProperty(element, "paused", { value: false, configurable: true });
    act(() => {
      fireEvent(element, new Event("play"));
    });
    expect(screen.queryByTestId("video-center-play")).not.toBeInTheDocument();
    await user.click(screen.getAllByRole("button", { name: "Pause video" })[0]);
    expect(pause).toHaveBeenCalledTimes(1);
  });

  it("shows the centre play button while paused", () => {
    setup();
    expect(screen.getByTestId("video-center-play")).toBeInTheDocument();
  });

  it("handles Space, K, J, L, arrows, Home, M, F and the volume keys", () => {
    const { element, press } = setup();
    expect(press(" ")).toBe(true);
    expect(press("k")).toBe(true);
    expect(play).toHaveBeenCalledTimes(2);

    element.currentTime = 30;
    press("l");
    expect(element.currentTime).toBe(35);
    press("j");
    press("j");
    expect(element.currentTime).toBe(25);
    press("ArrowRight");
    expect(element.currentTime).toBe(30);
    press("ArrowLeft");
    expect(element.currentTime).toBe(25);
    press("Home");
    expect(element.currentTime).toBe(0);

    element.volume = 0.5;
    press("ArrowUp");
    expect(element.volume).toBeCloseTo(0.6);
    press("ArrowDown");
    press("ArrowDown");
    expect(element.volume).toBeCloseTo(0.4);

    element.muted = false;
    press("m");
    expect(element.muted).toBe(true);
    press("m");
    expect(element.muted).toBe(false);

    const fullscreen = vi.fn(async () => undefined);
    screen.getByTestId("video-player").requestFullscreen = fullscreen;
    press("f");
    expect(fullscreen).toHaveBeenCalledTimes(1);
  });

  it("leaves Page keys, Delete, I, Esc and Backspace to the viewer", () => {
    const { press } = setup();
    for (const key of ["PageUp", "PageDown", "Delete", "i", "Escape", "Backspace"]) {
      expect(press(key)).toBe(false);
    }
  });

  it("clamps seeks to the start and the end", () => {
    const { element, press } = setup();
    element.currentTime = 3;
    press("ArrowLeft");
    press("ArrowLeft");
    expect(element.currentTime).toBe(0);
    element.currentTime = 58;
    press("l");
    expect(element.currentTime).toBe(60);
  });

  it("clamps the volume and unmutes at zero volume", () => {
    const { element, press } = setup();
    element.volume = 0.95;
    press("ArrowUp");
    press("ArrowUp");
    expect(element.volume).toBe(1);
    element.volume = 0;
    element.muted = true;
    press("m");
    expect(element.muted).toBe(false);
    expect(element.volume).toBeCloseTo(0.75);
  });

  it("restarts an ended video on play", () => {
    const { element, press } = setup();
    Object.defineProperty(element, "ended", { value: true, configurable: true });
    element.currentTime = 60;
    press(" ");
    expect(element.currentTime).toBe(0);
    expect(play).toHaveBeenCalled();
  });

  it("shows the seek count on the playhead, inside the controls", () => {
    vi.useFakeTimers();
    const { press } = setup();
    press("l");
    const count = screen.getByTestId("video-seek-feedback");
    expect(count).toHaveTextContent("+5");
    expect(screen.getByTestId("video-controls")).toContainElement(count);
    expect(count).toHaveAttribute("aria-hidden", "true");
  });

  it("accumulates same-direction seeks until hidden, and starts over on reversal", () => {
    vi.useFakeTimers();
    const { element, press } = setup();
    element.currentTime = 20;
    press("ArrowRight");
    press("l");
    expect(element.currentTime).toBe(30);
    expect(screen.getByTestId("video-seek-feedback")).toHaveTextContent("+10");
    act(() => vi.advanceTimersByTime(SEEK_FEEDBACK_MS - 1));
    press("ArrowRight");
    expect(screen.getByTestId("video-seek-feedback")).toHaveTextContent("+15");
    press("ArrowLeft");
    expect(screen.getByTestId("video-seek-feedback")).toHaveTextContent("\u22125");
    act(() => vi.advanceTimersByTime(SEEK_FEEDBACK_MS + 200));
    press("j");
    expect(screen.getByTestId("video-seek-feedback")).toHaveTextContent("\u22125");
  });

  it("keeps the transport bar lean without seek buttons", () => {
    setup();
    expect(
      screen.queryByRole("button", { name: /(?:Back|Forward) .*seconds/ }),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("video-toggle")).toBeInTheDocument();
  });

  it("shows the buffering spinner only after the delay, and only while playing", () => {
    vi.useFakeTimers();
    const { element } = setup();
    Object.defineProperty(element, "paused", { value: false, configurable: true });
    act(() => {
      fireEvent(element, new Event("play"));
      fireEvent(element, new Event("waiting"));
    });
    act(() => {
      vi.advanceTimersByTime(BUFFERING_SPINNER_DELAY_MS - 20);
    });
    expect(screen.queryByTestId("video-spinner")).not.toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(40);
    });
    expect(screen.getByTestId("video-spinner")).toBeInTheDocument();
    act(() => {
      fireEvent(element, new Event("playing"));
    });
    expect(screen.queryByTestId("video-spinner")).not.toBeInTheDocument();
  });

  it("drops the spinner once the video moves on, even without a playing event", () => {
    vi.useFakeTimers();
    const { element } = setup();
    Object.defineProperty(element, "paused", { value: false, configurable: true });
    const at = (seconds: number, seeking = false) => {
      Object.defineProperty(element, "currentTime", {
        value: seconds,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(element, "seeking", { value: seeking, configurable: true });
    };
    at(12, true);
    act(() => {
      fireEvent(element, new Event("play"));
      fireEvent(element, new Event("waiting"));
      vi.advanceTimersByTime(BUFFERING_SPINNER_DELAY_MS + 20);
    });
    expect(screen.getByTestId("video-spinner")).toBeInTheDocument();

    // The seek lands: the time jumped, but nothing is moving yet.
    at(30);
    act(() => {
      fireEvent(element, new Event("seeked"));
      fireEvent(element, new Event("timeupdate"));
    });
    expect(screen.getByTestId("video-spinner")).toBeInTheDocument();

    // WebKitGTK sends no `playing` here; the time moving on is enough.
    at(30.25);
    act(() => {
      fireEvent(element, new Event("timeupdate"));
    });
    expect(screen.queryByTestId("video-spinner")).not.toBeInTheDocument();
  });

  it("does not show the spinner if the video moved on before the delay ran out", () => {
    vi.useFakeTimers();
    const { element } = setup();
    Object.defineProperty(element, "paused", { value: false, configurable: true });
    Object.defineProperty(element, "currentTime", { value: 4, configurable: true, writable: true });
    act(() => {
      fireEvent(element, new Event("play"));
      fireEvent(element, new Event("waiting"));
    });
    Object.defineProperty(element, "currentTime", {
      value: 4.1,
      configurable: true,
      writable: true,
    });
    act(() => {
      vi.advanceTimersByTime(BUFFERING_SPINNER_DELAY_MS + 20);
    });
    expect(screen.queryByTestId("video-spinner")).not.toBeInTheDocument();
  });

  it("never shows the spinner for a stall shorter than the delay", () => {
    vi.useFakeTimers();
    const { element } = setup();
    act(() => {
      fireEvent(element, new Event("play"));
      fireEvent(element, new Event("waiting"));
    });
    act(() => {
      vi.advanceTimersByTime(100);
      fireEvent(element, new Event("canplay"));
      vi.advanceTimersByTime(500);
    });
    expect(screen.queryByTestId("video-spinner")).not.toBeInTheDocument();
  });

  it("follows the video's volume and shows the volume slider after a key", () => {
    vi.useFakeTimers();
    const { element, press } = setup();
    element.volume = 0.3;
    act(() => {
      fireEvent(element, new Event("volumechange"));
    });
    expect(screen.getByRole("slider", { name: "Video volume" })).toHaveValue("0.3");
    expect(screen.getByTestId("video-volume-slider")).toHaveAttribute("data-open", "false");
    press("ArrowUp");
    expect(screen.getByTestId("video-volume-slider")).toHaveAttribute("data-open", "true");
  });

  it("seeks from the scrubber", () => {
    const { element } = setup();
    fireEvent.change(screen.getByRole("slider", { name: "Video progress" }), {
      target: { value: "12" },
    });
    expect(element.currentTime).toBe(12);
  });

  it("runs one seek at a time and then only the newest one asked for", () => {
    const { element } = setup();
    const slider = screen.getByRole("slider", { name: "Video progress" });
    fireEvent.change(slider, { target: { value: "10" } });
    expect(element.currentTime).toBe(10);

    Object.defineProperty(element, "seeking", { value: true, configurable: true });
    fireEvent.change(slider, { target: { value: "20" } });
    fireEvent.change(slider, { target: { value: "30" } });
    expect(element.currentTime).toBe(10);
    // The bar already shows where it is going.
    expect(screen.getByTestId("video-time")).toHaveTextContent("0:30 / 1:00");

    Object.defineProperty(element, "seeking", { value: false, configurable: true });
    act(() => {
      fireEvent(element, new Event("seeked"));
    });
    expect(element.currentTime).toBe(30);
  });

  it("adds up quick key presses while a seek is running", () => {
    const { element, press } = setup();
    element.currentTime = 30;
    Object.defineProperty(element, "seeking", { value: true, configurable: true });
    press("l");
    press("l");
    Object.defineProperty(element, "seeking", { value: false, configurable: true });
    act(() => {
      fireEvent(element, new Event("seeked"));
    });
    expect(element.currentTime).toBe(40);
  });

  it("pauses a playing video while the scrubber is dragged and plays it once the seek lands", () => {
    const { element } = setup();
    const slider = screen.getByRole("slider", { name: "Video progress" });
    Object.defineProperty(element, "paused", { value: false, configurable: true, writable: true });
    act(() => {
      fireEvent(element, new Event("play"));
    });
    pause.mockImplementation(() => {
      Object.defineProperty(element, "paused", { value: true, configurable: true, writable: true });
      fireEvent(element, new Event("pause"));
    });

    fireEvent.pointerDown(slider, { button: 0 });
    expect(pause).toHaveBeenCalledTimes(1);
    // Still shown as playing: no centre play button flashes up during the drag.
    expect(screen.queryByTestId("video-center-play")).not.toBeInTheDocument();

    fireEvent.change(slider, { target: { value: "15" } });
    expect(element.currentTime).toBe(15);
    Object.defineProperty(element, "seeking", { value: true, configurable: true });
    fireEvent.change(slider, { target: { value: "18" } });
    expect(element.currentTime).toBe(15);

    act(() => {
      window.dispatchEvent(new Event("pointerup"));
    });
    expect(play).not.toHaveBeenCalled();

    // The first seek lands: the newest one runs; only after it does playback carry on.
    Object.defineProperty(element, "seeking", { value: false, configurable: true });
    act(() => {
      fireEvent(element, new Event("seeked"));
    });
    expect(element.currentTime).toBe(18);
    expect(play).not.toHaveBeenCalled();
    act(() => {
      fireEvent(element, new Event("seeked"));
    });
    expect(play).toHaveBeenCalledTimes(1);
  });

  it("pauses for good if asked to before the seek after a drag lands", () => {
    const { element, press } = setup();
    const slider = screen.getByRole("slider", { name: "Video progress" });
    Object.defineProperty(element, "paused", { value: false, configurable: true, writable: true });
    act(() => {
      fireEvent(element, new Event("play"));
    });
    pause.mockImplementation(() => {
      Object.defineProperty(element, "paused", { value: true, configurable: true, writable: true });
      fireEvent(element, new Event("pause"));
    });
    fireEvent.pointerDown(slider, { button: 0 });
    fireEvent.change(slider, { target: { value: "15" } });
    Object.defineProperty(element, "seeking", { value: true, configurable: true });
    act(() => {
      window.dispatchEvent(new Event("pointerup"));
    });

    press("k");
    expect(screen.getByTestId("video-center-play")).toBeInTheDocument();
    Object.defineProperty(element, "seeking", { value: false, configurable: true });
    act(() => {
      fireEvent(element, new Event("seeked"));
    });
    expect(play).not.toHaveBeenCalled();
  });

  it("leaves a paused video paused after a drag", () => {
    const { element } = setup();
    const slider = screen.getByRole("slider", { name: "Video progress" });
    fireEvent.pointerDown(slider, { button: 0 });
    fireEvent.change(slider, { target: { value: "20" } });
    act(() => {
      window.dispatchEvent(new Event("pointerup"));
      fireEvent(element, new Event("seeked"));
    });
    expect(element.currentTime).toBe(20);
    expect(pause).not.toHaveBeenCalled();
    expect(play).not.toHaveBeenCalled();
  });

  it("shows the buffered range", () => {
    const { element } = setup();
    Object.defineProperty(element, "buffered", {
      value: { length: 1, end: () => 30 },
      configurable: true,
    });
    act(() => {
      fireEvent(element, new Event("progress"));
    });
    expect(screen.getByTestId("video-buffered")).toHaveStyle({ width: "50%" });
  });

  it("hides the bar with the viewer toolbar during playback", () => {
    const { element, rerenderWith } = setup(true);
    fireEvent.play(element);
    expect(screen.getByTestId("video-controls")).toHaveAttribute("data-visible", "true");
    rerenderWith(false);
    const bar = screen.getByTestId("video-controls");
    expect(bar).toHaveAttribute("data-visible", "false");
    expect(bar).toHaveClass("opacity-0");
    expect(bar).toHaveAttribute("inert");
    expect(screen.queryByTestId("video-center-play")).not.toBeInTheDocument();
  });

  it("pauses when the window is hidden and resumes when it returns", () => {
    const { element } = setup();
    Object.defineProperty(element, "paused", { value: false, configurable: true });
    Object.defineProperty(element, "ended", { value: false, configurable: true });
    act(() => {
      fireEvent(element, new Event("play"));
    });
    const hidden = vi.spyOn(document, "hidden", "get");
    hidden.mockReturnValue(true);
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(pause).toHaveBeenCalledTimes(1);
    hidden.mockReturnValue(false);
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(play).toHaveBeenCalledTimes(1);
  });

  it("stops handling keys once unmounted", () => {
    const view = setup();
    view.unmount();
    expect(view.press(" ")).toBe(false);
  });

  it("does not resume an unmounted player when a pending scrub ends", () => {
    const { element, unmount } = setup();
    pause.mockImplementation(() => undefined);
    Object.defineProperty(element, "paused", { value: false, configurable: true });
    fireEvent.play(element);
    fireEvent.pointerDown(screen.getByRole("slider", { name: "Video progress" }), { button: 0 });
    expect(pause).toHaveBeenCalledTimes(1);
    unmount();
    fireEvent.pointerUp(window);
    fireEvent(element, new Event("seeked"));
    expect(play).not.toHaveBeenCalled();
  });

  it("discards a queued seek when the media source is emptied", () => {
    const { element, press } = setup();
    element.currentTime = 30;
    Object.defineProperty(element, "seeking", { value: true, configurable: true });
    press("l");
    fireEvent(element, new Event("emptied"));
    Object.defineProperty(element, "seeking", { value: false, configurable: true });
    fireEvent(element, new Event("seeked"));
    expect(element.currentTime).toBe(30);
  });

  it("keeps the video, controls and time-display choice through fullscreen and chrome changes", () => {
    const { element, rerenderWith } = setup();
    const bar = screen.getByTestId("video-controls");
    fireEvent.click(screen.getByTestId("video-time"));
    expect(screen.getByTestId("video-time")).toHaveTextContent("-1:00 / 1:00");
    Object.defineProperty(document, "fullscreenElement", {
      configurable: true,
      value: screen.getByTestId("video-player"),
    });
    try {
      fireEvent(document, new Event("fullscreenchange"));
      rerenderWith(false);
      expect(screen.getByLabelText("clip")).toBe(element);
      expect(screen.getByTestId("video-controls")).toBe(bar);
      expect(bar).toHaveAttribute("inert");
    } finally {
      Reflect.deleteProperty(document, "fullscreenElement");
    }
    fireEvent(document, new Event("fullscreenchange"));
    expect(screen.getByTestId("video-time")).toHaveTextContent("-1:00 / 1:00");
    expect(bar).not.toHaveAttribute("inert");
  });
});
