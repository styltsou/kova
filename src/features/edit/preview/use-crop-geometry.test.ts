import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useEditStore } from "@/features/edit/edit-store";
import { useCropGeometry } from "@/features/edit/preview/use-crop-geometry";

describe("crop preview fit", () => {
  it("reserves 12px on either side of each 40px row, including after rotation or resize", () => {
    useEditStore
      .getState()
      .begin({ path: "/fixtures/photo.jpg", modifiedAtMs: 1, width: 800, height: 600 });
    const { result, rerender } = renderHook(
      (stage) => useCropGeometry("/fixtures/photo.jpg", stage, null, { top: 0, bottom: 0 }),
      { initialProps: { width: 424, height: 428 } },
    );
    expect(result.current).toMatchObject({
      visual: { width: 800, height: 600 },
      scale: 0.5,
      box: { width: 400, height: 300 },
      offsetY: 0,
    });
    act(() => useEditStore.getState().apply("rotateCw"));
    expect(result.current).toMatchObject({
      transform: "rotate(90deg)",
      visual: { width: 600, height: 800 },
      scale: 0.375,
      uprightScale: 0.5,
      box: { width: 225, height: 300 },
    });
    rerender({ width: 880, height: 928 });
    expect(result.current?.scale).toBe(1);
    expect(result.current?.box).toEqual({ width: 600, height: 800 });
  });

  it("uses the same edit rectangle with the rail on or off, including a wrapped toolbar", () => {
    const path = "/fixtures/tall.jpg";
    useEditStore.getState().begin({ path, modifiedAtMs: 1, width: 1000, height: 2000 });
    const { result, rerender } = renderHook(
      (rail) =>
        useCropGeometry(
          path,
          { width: 900, height: rail ? 520 : 644 },
          null,
          rail ? { top: 40, bottom: 84 } : { top: 0, bottom: 0 },
        ),
      { initialProps: false },
    );
    expect(result.current?.box).toEqual({ width: 258, height: 516 });
    expect(result.current?.offsetY).toBe(0);
    rerender(true);
    expect(result.current?.box).toEqual({ width: 258, height: 516 });
    // The viewer's centre is 22px above the middle of the window with the rail.
    expect(result.current?.offsetY).toBe(22);
    const toolbar = document.createElement("div");
    Object.defineProperty(toolbar, "clientHeight", { value: 112 });
    act(() => result.current?.toolbarRef(toolbar));
    expect(result.current?.box).toEqual({ width: 234, height: 468 });
    expect(result.current?.offsetY).toBe(-2);
  });

  it("never upscales small images and renders nothing without a session", () => {
    useEditStore
      .getState()
      .begin({ path: "/fixtures/tiny.png", modifiedAtMs: 1, width: 16, height: 8 });
    const { result } = renderHook(() =>
      useCropGeometry("/fixtures/tiny.png", { width: 1000, height: 800 }, null, {
        top: 0,
        bottom: 0,
      }),
    );
    expect(result.current?.scale).toBe(1);
    expect(result.current?.box).toEqual({ width: 16, height: 8 });
    act(() => useEditStore.getState().cancel());
    expect(result.current).toBeNull();
  });

  it("fits a smaller decoded rendition while keeping source-sized crop coordinates", () => {
    const path = "/fixtures/large.tiff";
    useEditStore.getState().begin({ path, modifiedAtMs: 1, width: 12000, height: 8000 });
    const { result } = renderHook(() =>
      useCropGeometry(
        path,
        { width: 1800, height: 1200 },
        { width: 1500, height: 1000 },
        { top: 0, bottom: 0 },
      ),
    );
    expect(result.current?.box).toEqual({ width: 1500, height: 1000 });
    expect(result.current?.visual).toEqual({ width: 12000, height: 8000 });
  });
});
