import { afterEach, describe, expect, it, vi } from "vitest";
import { hoverAllowed, installHoverLifecycle, onHoverReset } from "@/lib/hover";

const native = vi.hoisted(() => ({
  enabled: false,
  focus: null as ((event: { payload: boolean }) => void) | null,
  stop: vi.fn(),
}));
vi.mock("@/lib/tauri/tauri", () => ({ isTauri: () => native.enabled }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    onFocusChanged: async (callback: (event: { payload: boolean }) => void) => {
      native.focus = callback;
      return native.stop;
    },
  }),
}));

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  native.enabled = false;
  native.focus = null;
  native.stop.mockClear();
});

describe("document hover lifecycle", () => {
  it.each(["blur", "pointercancel", "kova:window-pointer-left"])(
    "resets pointer-owned controls on %s and waits for fresh input",
    (event) => {
      dispose = installHoverLifecycle();
      const reset = vi.fn();
      const stop = onHoverReset(reset);
      window.dispatchEvent(new Event(event));
      expect(hoverAllowed()).toBe(false);
      expect(reset).toHaveBeenCalledOnce();
      window.dispatchEvent(new Event("focus"));
      expect(hoverAllowed()).toBe(false);
      window.dispatchEvent(new PointerEvent("pointermove", { pointerType: "mouse" }));
      expect(hoverAllowed()).toBe(true);
      stop();
    },
  );

  it("resets on a document exit but not when moving between controls", () => {
    dispose = installHoverLifecycle();
    window.dispatchEvent(new MouseEvent("pointerout", { relatedTarget: document.body }));
    expect(hoverAllowed()).toBe(true);
    document.documentElement.dispatchEvent(new Event("pointerleave"));
    expect(hoverAllowed()).toBe(false);
    document.body.dispatchEvent(new PointerEvent("pointermove", { bubbles: true }));
    expect(hoverAllowed()).toBe(true);
    document.documentElement.dispatchEvent(new Event("mouseleave"));
    expect(hoverAllowed()).toBe(false);
  });

  it("starts suspended when the window is initially inactive", () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    dispose = installHoverLifecycle();
    window.dispatchEvent(new PointerEvent("pointermove"));
    expect(hoverAllowed()).toBe(false);
    window.dispatchEvent(new Event("focus"));
    expect(hoverAllowed()).toBe(false);
    window.dispatchEvent(new PointerEvent("pointermove"));
    expect(hoverAllowed()).toBe(true);
  });

  it("keeps hover off for captured pointer movement outside the window", () => {
    dispose = installHoverLifecycle();
    for (const [clientX, clientY] of [
      [-1, 10],
      [10, -1],
      [window.innerWidth, 10],
      [10, window.innerHeight],
    ]) {
      window.dispatchEvent(new PointerEvent("pointermove", { clientX, clientY }));
      expect(hoverAllowed()).toBe(false);
      window.dispatchEvent(new PointerEvent("pointermove", { clientX: 10, clientY: 10 }));
      expect(hoverAllowed()).toBe(true);
    }
  });

  it("ignores input while unfocused and touch never enables hover", () => {
    dispose = installHoverLifecycle();
    window.dispatchEvent(new Event("blur"));
    window.dispatchEvent(new PointerEvent("pointermove", { pointerType: "mouse" }));
    expect(hoverAllowed()).toBe(false);
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new PointerEvent("pointerdown", { pointerType: "touch" }));
    expect(hoverAllowed()).toBe(false);
    window.dispatchEvent(new PointerEvent("pointermove", { pointerType: "pen" }));
    expect(hoverAllowed()).toBe(true);
  });

  it("suspends while hidden and does not restore stale hover on visibility alone", () => {
    dispose = installHoverLifecycle();
    vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new PointerEvent("pointermove"));
    expect(hoverAllowed()).toBe(false);
    vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(hoverAllowed()).toBe(false);
    window.dispatchEvent(new PointerEvent("pointermove"));
    expect(hoverAllowed()).toBe(true);
  });

  it("uses native focus events and removes the subscription", async () => {
    native.enabled = true;
    dispose = installHoverLifecycle();
    await Promise.resolve();
    native.focus?.({ payload: false });
    expect(hoverAllowed()).toBe(false);
    native.focus?.({ payload: true });
    expect(hoverAllowed()).toBe(false);
    window.dispatchEvent(new PointerEvent("pointermove"));
    expect(hoverAllowed()).toBe(true);
    dispose();
    expect(native.stop).toHaveBeenCalledOnce();
    window.dispatchEvent(new Event("blur"));
    expect(hoverAllowed()).toBe(true);
    dispose = undefined;
  });

  it("cleans up a native subscription that resolves after unmount", async () => {
    native.enabled = true;
    dispose = installHoverLifecycle();
    dispose();
    dispose = undefined;
    await Promise.resolve();
    expect(native.stop).toHaveBeenCalledOnce();
    native.focus?.({ payload: false });
    expect(hoverAllowed()).toBe(true);
  });
});
