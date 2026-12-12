import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ImageStage } from "@/features/viewer/image/ImageStage";

function props() {
  return {
    src: "media://localhost/first",
    name: "First",
    placeholderSrc: "thumb://localhost/first",
    placeholderShown: true,
    tileSrc: "thumb://localhost/first",
    natural: null as { width: number; height: number } | null,
    current: { scale: 0.5, offset: { x: 0, y: 0 } },
    container: { width: 800, height: 600 },
    meta: undefined,
    onPlaceholderShown: vi.fn(),
    onNatural: vi.fn(),
    onFailed: vi.fn(),
  };
}

describe("viewer decoded image swap", () => {
  it("keeps the animated area and full image mounted while replacing the thumbnail", async () => {
    const initial = props();
    const tree = (next: ReturnType<typeof props>) => (
      <div data-testid="animated-area">
        <ImageStage {...next} />
      </div>
    );
    const { rerender } = render(tree(initial));
    const area = screen.getByTestId("animated-area");
    const image = screen.getByAltText("First");
    let finish = () => {};
    Object.defineProperties(image, {
      naturalWidth: { value: 1600 },
      naturalHeight: { value: 1200 },
      decode: {
        value: () =>
          new Promise<void>((resolve) => {
            finish = resolve;
          }),
      },
    });
    fireEvent.load(image);
    expect(initial.onNatural).not.toHaveBeenCalled();
    expect(screen.getByTestId("viewer-placeholder")).toBeInTheDocument();
    await act(async () => finish());
    expect(initial.onNatural).toHaveBeenCalledExactlyOnceWith({ width: 1600, height: 1200 });
    rerender(tree({ ...initial, natural: { width: 1600, height: 1200 } }));
    expect(screen.getByTestId("animated-area")).toBe(area);
    expect(screen.getByAltText("First")).toBe(image);
    expect(image).toHaveClass("opacity-100");
    expect(screen.queryByTestId("viewer-placeholder")).toBeNull();
  });

  it("ignores an old decode completion after stepping to another image", async () => {
    const initial = props();
    const { rerender } = render(<ImageStage {...initial} />);
    const first = screen.getByAltText("First");
    let finish = () => {};
    Object.defineProperty(first, "decode", {
      value: () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    });
    fireEvent.load(first);
    rerender(<ImageStage {...initial} src="media://localhost/second" name="Second" />);
    expect(first.isConnected).toBe(false);
    await act(async () => finish());
    expect(initial.onNatural).not.toHaveBeenCalled();
    expect(screen.getByAltText("Second")).toHaveClass("opacity-0");
  });
});
