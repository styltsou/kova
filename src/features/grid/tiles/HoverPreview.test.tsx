import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  HoverPreview,
  isPreviewUnplayable,
  PREVIEW_START_TIMEOUT_MS,
  resetUnplayablePreviews,
} from "@/features/grid/tiles/HoverPreview";
import type { PreviewPositionReader } from "@/features/grid/tiles/HoverPreview";
import { invalidateVideoBaseUrl } from "@/lib/media/video-server";

vi.mock("@/lib/media/video-server", () => ({
  videoBaseUrl: vi.fn(async () => "http://127.0.0.1:4000/tok"),
  invalidateVideoBaseUrl: vi.fn(),
}));

const PATH = "/v/clip.mp4";

function setup(props: { durationMs?: number; active?: boolean } = {}) {
  const onRemaining = vi.fn();
  const onReader = vi.fn();
  const onGiveUp = vi.fn();
  const view = render(
    <HoverPreview
      active={props.active}
      path={PATH}
      modifiedAtMs={7}
      durationMs={props.durationMs}
      onRemaining={onRemaining}
      onReader={onReader}
      onGiveUp={onGiveUp}
    />,
  );
  return { ...view, onRemaining, onReader, onGiveUp };
}

async function settle() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

function video(): HTMLVideoElement {
  return screen.getByTestId("hover-preview") as HTMLVideoElement;
}

function setCurrentTime(element: HTMLVideoElement, seconds: number) {
  Object.defineProperty(element, "currentTime", { configurable: true, value: seconds });
}

describe("HoverPreview", () => {
  let play: ReturnType<typeof vi.spyOn>;
  let pause: ReturnType<typeof vi.spyOn>;
  let load: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"],
    });
    resetUnplayablePreviews();
    play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
    load = vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("loads from the private server, muted and looping, hidden until it plays", async () => {
    setup();
    await settle();

    const element = video();
    expect(element.getAttribute("src")).toMatch(/^http:\/\/127\.0\.0\.1:4000\/tok\/.+\?v=7$/);
    expect(element.muted).toBe(true);
    // Looped by hand: `pause()` on a `loop` video blocks WebKitGTK's page for seconds.
    expect(element.loop).toBe(false);
    expect(element.hasAttribute("playsinline")).toBe(true);
    expect(element.getAttribute("preload")).toBe("auto");
    expect(element.hasAttribute("disablepictureinpicture")).toBe(true);
    expect(play).toHaveBeenCalled();

    expect(element).toHaveClass("opacity-0");
    expect(screen.queryByTestId("hover-progress")).toBeNull();

    // `playing` alone is not enough: WebKitGTK can report it for a video that never moves.
    fireEvent.playing(element);
    expect(element).toHaveClass("opacity-0");

    setCurrentTime(element, 0.1);
    fireEvent.timeUpdate(element);
    expect(element).toHaveClass("opacity-100");
    expect(screen.getByTestId("hover-progress")).toBeInTheDocument();
  });

  it("starts again from the beginning when the clip ends", async () => {
    setup();
    await settle();
    const element = video();
    play.mockClear();
    Object.defineProperty(element, "currentTime", { configurable: true, writable: true, value: 4 });

    fireEvent.ended(element);

    expect(element.currentTime).toBe(0);
    expect(play).toHaveBeenCalledTimes(1);
  });

  it("only loads while inactive: no play, no give-up, then plays when it becomes active", async () => {
    const view = setup({ active: false });
    await settle();
    expect(video().hasAttribute("src")).toBe(true);
    expect(play).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(PREVIEW_START_TIMEOUT_MS * 2);
    });
    expect(view.onGiveUp).not.toHaveBeenCalled();

    view.rerender(
      <HoverPreview
        active
        path={PATH}
        modifiedAtMs={7}
        onRemaining={view.onRemaining}
        onReader={view.onReader}
        onGiveUp={view.onGiveUp}
      />,
    );
    expect(play).toHaveBeenCalledTimes(1);
  });

  it("gives up quietly if nothing plays in time, and remembers the path", async () => {
    const { onGiveUp } = setup();
    await settle();

    act(() => {
      vi.advanceTimersByTime(PREVIEW_START_TIMEOUT_MS - 1);
    });
    expect(onGiveUp).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(onGiveUp).toHaveBeenCalledTimes(1);
    expect(isPreviewUnplayable(PATH)).toBe(true);
  });

  it("does not give up once it is playing", async () => {
    const { onGiveUp } = setup();
    await settle();
    setCurrentTime(video(), 0.1);
    fireEvent.timeUpdate(video());

    act(() => {
      vi.advanceTimersByTime(PREVIEW_START_TIMEOUT_MS * 2);
    });
    expect(onGiveUp).not.toHaveBeenCalled();
    expect(isPreviewUnplayable(PATH)).toBe(false);
  });

  it("gives up and asks for a fresh address when the video errors", async () => {
    const { onGiveUp } = setup();
    await settle();

    fireEvent.error(video());
    expect(onGiveUp).toHaveBeenCalledTimes(1);
    expect(invalidateVideoBaseUrl).toHaveBeenCalled();
    expect(isPreviewUnplayable(PATH)).toBe(true);
  });

  it("counts down the time left and runs the progress line", async () => {
    const { onRemaining } = setup({ durationMs: 10_000 });
    await settle();

    const element = video();
    setCurrentTime(element, 0.1);
    fireEvent.timeUpdate(element);
    expect(onRemaining).toHaveBeenLastCalledWith(10_000);

    setCurrentTime(element, 2.5);
    act(() => {
      vi.advanceTimersByTime(20);
    });
    expect(onRemaining).toHaveBeenLastCalledWith(8000);
    expect(screen.getByTestId("hover-progress").style.transform).toBe("scaleX(0.25)");

    // It loops: the countdown starts again from the full duration.
    setCurrentTime(element, 0.1);
    act(() => {
      vi.advanceTimersByTime(20);
    });
    expect(onRemaining).toHaveBeenLastCalledWith(10_000);
  });

  it("reports its position only while playing", async () => {
    const { onReader } = setup({ durationMs: 10_000 });
    await settle();

    const reader = onReader.mock.calls[0]?.[0] as PreviewPositionReader;
    const element = video();
    setCurrentTime(element, 3.2);
    expect(reader()).toBeNull();

    fireEvent.timeUpdate(element);
    Object.defineProperty(element, "paused", { configurable: true, value: false });
    expect(reader()).toBe(3200);
  });

  it("frees the decoder on unmount", async () => {
    const { unmount, onReader, onRemaining } = setup({ durationMs: 10_000 });
    await settle();
    const element = video();
    expect(element.hasAttribute("src")).toBe(true);
    pause.mockClear();
    load.mockClear();

    unmount();

    expect(pause).toHaveBeenCalled();
    expect(element.hasAttribute("src")).toBe(false);
    expect(load).toHaveBeenCalled();
    expect(onReader).toHaveBeenLastCalledWith(null);
    expect(onRemaining).toHaveBeenLastCalledWith(null);
  });
});
