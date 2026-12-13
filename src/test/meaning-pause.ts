import { act } from "@testing-library/react";
import { expect, vi } from "vitest";
import { MEANING_DELAY_MS } from "@/features/search/scoped-search";

/**
 * Holds the pause before a search asks the model (`MEANING_DELAY_MS`) until the test lets it pass
 * with the returned function. On a slow run the keystrokes of `user.type` are further apart than
 * the pause itself, and the model would be asked for half a word. Other timers run as usual. Call
 * in `beforeEach`; the spies are restored after each test (`restoreMocks`).
 */
export function holdMeaningPause(): () => Promise<void> {
  const held = new Map<number, () => void>();
  let nextId = -1;
  const setTimeout = window.setTimeout;
  const clearTimeout = window.clearTimeout;
  vi.spyOn(window, "setTimeout").mockImplementation(
    (handler: TimerHandler, timeout?: number, ...rest: unknown[]) => {
      if (timeout !== MEANING_DELAY_MS || typeof handler !== "function") {
        return setTimeout.call(window, handler, timeout, ...rest);
      }
      const id = nextId--;
      held.set(id, () => (handler as () => void)());
      return id;
    },
  );
  vi.spyOn(window, "clearTimeout").mockImplementation((id?: number) => {
    if (id !== undefined && held.delete(id)) return;
    clearTimeout.call(window, id);
  });
  return async () => {
    expect(held.size, "a search waiting for its pause").toBeGreaterThan(0);
    const pauses = [...held.values()];
    held.clear();
    await act(async () => pauses.forEach((run) => run()));
  };
}
