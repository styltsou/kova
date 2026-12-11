import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useSidebarPeek } from "@/app/sidebar/use-sidebar-peek";
import { installHoverLifecycle } from "@/lib/hover";
import { useUIStore } from "@/stores/ui-store";

let dispose: () => void;
beforeEach(() => {
  vi.useFakeTimers();
  useUIStore.setState({ sidebarCollapsed: true });
  dispose = installHoverLifecycle();
});
afterEach(() => {
  dispose();
  vi.useRealTimers();
});

it.each(["blur", "kova:window-pointer-left"])(
  "cancels a pending sidebar preview on %s and can preview again after returning",
  (event) => {
    const { result } = renderHook(useSidebarPeek);
    act(() => {
      result.current(true);
      vi.advanceTimersByTime(50);
      window.dispatchEvent(new Event(event));
      vi.advanceTimersByTime(500);
    });
    expect(useUIStore.getState().sidebarPeek).toBe(false);
    act(() => {
      window.dispatchEvent(new Event("focus"));
      window.dispatchEvent(new PointerEvent("pointermove", { pointerType: "mouse" }));
      result.current(true);
      vi.advanceTimersByTime(100);
    });
    expect(useUIStore.getState().sidebarPeek).toBe(true);
  },
);

it.each(["blur", "kova:window-pointer-left"])(
  "closes an open preview on %s without changing the saved sidebar preference",
  (event) => {
    const { result } = renderHook(useSidebarPeek);
    act(() => {
      result.current(true);
      vi.advanceTimersByTime(100);
    });
    expect(useUIStore.getState().sidebarPeek).toBe(true);
    act(() => window.dispatchEvent(new Event(event)));
    expect(useUIStore.getState().sidebarPeek).toBe(false);
    expect(useUIStore.getState().sidebarCollapsed).toBe(true);
  },
);
