import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useImageTransform } from "@/features/viewer/image/use-image-transform";

describe("viewer image geometry lifecycle", () => {
  it("keeps zoom callbacks stable and reads the latest fitted geometry", () => {
    const { result, rerender } = renderHook(
      (container) => useImageTransform(container, false, false),
      { initialProps: { width: 800, height: 600 } },
    );
    const zoomBy = result.current.zoomBy;
    const zoomTo = result.current.zoomTo;
    act(() => result.current.setNatural({ width: 1600, height: 1200 }));
    expect(result.current.current.scale).toBe(0.5);
    rerender({ width: 400, height: 300 });
    expect(result.current.zoomBy).toBe(zoomBy);
    expect(result.current.zoomTo).toBe(zoomTo);
    expect(result.current.current.scale).toBe(0.25);
    act(() => zoomBy(2, { x: 100, y: 50 }));
    expect(result.current.current).toEqual({ scale: 0.5, offset: { x: -100, y: -50 } });
  });

  it("keeps zoom across resizes, clamps pan, and returns to a resize-aware Fit", () => {
    const { result, rerender } = renderHook(
      (container) => useImageTransform(container, false, false),
      { initialProps: { width: 800, height: 600 } },
    );
    act(() => result.current.setNatural({ width: 1600, height: 1200 }));
    act(() => result.current.setView({ scale: 1, offset: { x: 400, y: 300 } }));
    rerender({ width: 1200, height: 900 });
    expect(result.current.current).toEqual({ scale: 1, offset: { x: 200, y: 150 } });
    act(() => result.current.resetFit());
    expect(result.current.view).toBeNull();
    expect(result.current.current).toEqual({ scale: 0.75, offset: { x: 0, y: 0 } });
  });
});
