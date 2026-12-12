import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useEditStore } from "@/features/edit/edit-store";
import { IDENTITY } from "@/features/edit/transform";
import { CropStage } from "@/features/edit/preview/CropStage";

const geometry = {
  source: { width: 800, height: 600, transform: IDENTITY },
  toolbarRef: () => undefined,
  rowTravel: 64,
  offsetY: 0,
  transform: "none",
  visual: { width: 800, height: 600 },
  scale: 0.5,
  uprightScale: 0.5,
  box: { width: 400, height: 300 },
};

beforeEach(() => {
  useEditStore
    .getState()
    .begin({ path: "/fixtures/photo.jpg", modifiedAtMs: 1, width: 800, height: 600 });
  useEditStore.getState().setCrop({ x: 0.1, y: 0.1, w: 0.5, h: 0.5 });
});

describe("crop preview interaction", () => {
  it("keeps the frame mounted and commits one undo step for a multi-move drag", () => {
    render(<CropStage geometry={geometry} />);
    const frame = screen.getByTestId("crop-frame");
    const capture = vi.spyOn(frame, "setPointerCapture");
    const release = vi.spyOn(frame, "releasePointerCapture");
    vi.spyOn(frame, "hasPointerCapture").mockReturnValue(true);

    fireEvent.pointerDown(frame, { button: 0, clientX: 0, clientY: 0, pointerId: 1 });
    expect(capture).toHaveBeenCalledWith(1);
    fireEvent.pointerMove(frame, { clientX: 20, clientY: 15, pointerId: 1 });
    fireEvent.pointerMove(frame, { clientX: 40, clientY: 30, pointerId: 1 });
    expect(frame).toHaveStyle({ left: "80px", top: "60px" });
    expect(screen.getByTestId("crop-frame")).toBe(frame);
    expect(screen.getByTestId("thirds")).toBeInTheDocument();
    expect(useEditStore.getState().session?.past).toHaveLength(0);

    fireEvent.pointerUp(frame, { pointerId: 1 });
    expect(release).toHaveBeenCalledWith(1);
    expect(screen.queryByTestId("thirds")).not.toBeInTheDocument();
    expect(useEditStore.getState().session?.past).toHaveLength(1);
    // Both handlers receive the bubbled release; it must not create another history step.
    fireEvent.pointerUp(frame, { pointerId: 1 });
    expect(useEditStore.getState().session?.past).toHaveLength(1);
    // A single undo restores the entire gesture, not only its last pointer move.
    act(() => useEditStore.getState().undo());
    expect(frame).toHaveStyle({ left: "40px", top: "30px" });
    expect(useEditStore.getState().session?.crop).toEqual({ x: 0.1, y: 0.1, w: 0.5, h: 0.5 });
  });

  it("resizes through a handle without also starting a frame move, and commits on pointer cancel", () => {
    render(<CropStage geometry={geometry} />);
    const frame = screen.getByTestId("crop-frame");
    const handle = frame.querySelector<HTMLElement>('[data-handle="se"]')!;
    fireEvent.pointerDown(handle, { button: 0, clientX: 0, clientY: 0, pointerId: 2 });
    fireEvent.pointerMove(handle, { clientX: 40, clientY: 30, pointerId: 2 });
    expect(frame).toHaveStyle({ left: "40px", top: "30px", width: "240px", height: "180px" });
    fireEvent.pointerCancel(handle, { pointerId: 2 });
    expect(screen.queryByTestId("thirds")).not.toBeInTheDocument();
    expect(useEditStore.getState().session?.past).toHaveLength(1);
  });

  it("ignores non-primary presses and leaves no undo step for an unmoved drag", () => {
    render(<CropStage geometry={geometry} />);
    const frame = screen.getByTestId("crop-frame");
    fireEvent.pointerDown(frame, { button: 2, pointerId: 3 });
    fireEvent.pointerMove(frame, { clientX: 40, clientY: 30, pointerId: 3 });
    expect(screen.queryByTestId("thirds")).not.toBeInTheDocument();
    expect(frame).toHaveStyle({ left: "40px", top: "30px" });
    fireEvent.pointerDown(frame, { button: 0, clientX: 0, clientY: 0, pointerId: 4 });
    fireEvent.pointerUp(frame, { pointerId: 4 });
    expect(useEditStore.getState().session?.past).toHaveLength(0);
  });
});
