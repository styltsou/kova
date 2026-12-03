import { act, render } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  isRestartingStall,
  STALL_CHECK_MS,
  STALL_MAX_RESTARTS,
  useMutedStallRecovery,
} from "@/lib/video-stall";

function Clip() {
  const ref = useRef<HTMLVideoElement | null>(null);
  useMutedStallRecovery(ref);
  return <video ref={ref} data-testid="clip" />;
}

function setState(
  element: HTMLVideoElement,
  state: { paused?: boolean; muted?: boolean; readyState?: number; currentTime?: number },
) {
  for (const [key, value] of Object.entries(state)) {
    Object.defineProperty(element, key, { configurable: true, writable: true, value });
  }
}

describe("useMutedStallRecovery", () => {
  let play: ReturnType<typeof vi.spyOn>;
  let pause: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function mount(state: Parameters<typeof setState>[1]) {
    const view = render(<Clip />);
    const element = view.getByTestId("clip") as HTMLVideoElement;
    setState(element, { paused: false, muted: true, readyState: 4, currentTime: 0, ...state });
    return { ...view, element };
  }

  async function playingThenWait(element: HTMLVideoElement) {
    element.dispatchEvent(new Event("playing"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(STALL_CHECK_MS);
    });
  }

  it("restarts a muted video whose clock did not move after it started playing", async () => {
    const { element } = mount({});
    await playingThenWait(element);
    expect(pause).toHaveBeenCalledTimes(1);
    expect(play).toHaveBeenCalledTimes(1);
  });

  it("leaves a video alone once its clock moves", async () => {
    const { element } = mount({});
    element.dispatchEvent(new Event("playing"));
    setState(element, { currentTime: 0.25 });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(STALL_CHECK_MS);
    });
    expect(pause).not.toHaveBeenCalled();
  });

  it("leaves unmuted, paused and buffering videos alone", async () => {
    for (const state of [{ muted: false }, { paused: true }, { readyState: 2 }]) {
      const { element, unmount } = mount(state);
      await playingThenWait(element);
      unmount();
    }
    expect(pause).not.toHaveBeenCalled();
  });

  it("gives up after a few restarts", async () => {
    const { element } = mount({});
    for (let i = 0; i < STALL_MAX_RESTARTS + 2; i += 1) await playingThenWait(element);
    expect(pause).toHaveBeenCalledTimes(STALL_MAX_RESTARTS);
  });

  it("marks the element while it restarts, so its pause is not shown as the user's", async () => {
    let resolvePlay: () => void = () => undefined;
    play.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolvePlay = resolve;
        }),
    );
    const { element } = mount({});
    await playingThenWait(element);
    expect(isRestartingStall(element)).toBe(true);
    await act(async () => {
      resolvePlay();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(isRestartingStall(element)).toBe(false);
  });
});
