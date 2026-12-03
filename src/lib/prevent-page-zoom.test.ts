import { expect, it } from "vitest";
import { preventPageZoom } from "./prevent-page-zoom";

it("blocks page zoom without blocking normal scrolling or event delivery", () => {
  const cleanup = preventPageZoom();
  const wheel = new WheelEvent("wheel", { ctrlKey: true, cancelable: true });
  const scroll = new WheelEvent("wheel", { cancelable: true });
  const shortcut = new KeyboardEvent("keydown", { ctrlKey: true, key: "+", cancelable: true });
  const pinch = new Event("gesturestart", { cancelable: true });
  window.dispatchEvent(wheel);
  window.dispatchEvent(scroll);
  window.dispatchEvent(shortcut);
  window.dispatchEvent(pinch);
  expect(wheel.defaultPrevented).toBe(true);
  expect(scroll.defaultPrevented).toBe(false);
  expect(shortcut.defaultPrevented).toBe(true);
  expect(pinch.defaultPrevented).toBe(true);
  cleanup();
});
