import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { BUFFERING_SPINNER_DELAY_MS, VideoPlayer, formatTime } from "@/features/viewer/VideoPlayer";
import type { VideoKeyHandler } from "@/features/viewer/VideoPlayer";

const play = vi.fn(async () => undefined);
const pause = vi.fn();

function setup(controls = true) {
  const videoRef = { current: null as HTMLVideoElement | null };
  const keysRef = { current: null as VideoKeyHandler | null };
  const tree = (visible: boolean) => (
    <TooltipProvider>
      <VideoPlayer videoRef={videoRef} controls={visible} keysRef={keysRef}>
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

  it("handles Space, K, J, L, Shift+arrows, Home, M, F and the volume keys", () => {
    const { element, press } = setup();
    expect(press(" ")).toBe(true);
    expect(press("k")).toBe(true);
    expect(play).toHaveBeenCalledTimes(2);

    element.currentTime = 30;
    press("l");
    expect(element.currentTime).toBe(40);
    press("j");
    press("j");
    expect(element.currentTime).toBe(20);
    press("ArrowRight", { shiftKey: true });
    expect(element.currentTime).toBe(25);
    press("ArrowLeft", { shiftKey: true });
    expect(element.currentTime).toBe(20);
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

  it("leaves plain arrows, Page keys, Delete, I, Esc and Backspace to the viewer", () => {
    const { press } = setup();
    for (const key of [
      "ArrowLeft",
      "ArrowRight",
      "PageUp",
      "PageDown",
      "Delete",
      "i",
      "Escape",
      "Backspace",
    ]) {
      expect(press(key)).toBe(false);
    }
  });

  it("clamps seeks to the start and the end", () => {
    const { element, press } = setup();
    element.currentTime = 3;
    press("ArrowLeft", { shiftKey: true });
    press("ArrowLeft", { shiftKey: true });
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

  it("shows brief seek feedback", () => {
    vi.useFakeTimers();
    const { press } = setup();
    press("l");
    expect(screen.getByTestId("video-seek-feedback")).toHaveTextContent("10s");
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

  it("hides the bar with the viewer toolbar", () => {
    const { rerenderWith } = setup(true);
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
});
