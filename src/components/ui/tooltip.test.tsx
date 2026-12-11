import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Tip, TooltipProvider } from "@/components/ui/tooltip";
import { installHoverLifecycle } from "@/lib/hover";

let dispose: () => void;
beforeEach(() => {
  dispose = installHoverLifecycle();
});
afterEach(() => {
  dispose();
  vi.useRealTimers();
});

function renderTip(delayDuration = 0, followCursor = false) {
  render(
    <TooltipProvider delayDuration={delayDuration}>
      <Tip label="Helpful hint" followCursor={followCursor}>
        <button>Hover me</button>
      </Tip>
      <button>Another control</button>
    </TooltipProvider>,
  );
  return screen.getByRole("button", { name: "Hover me" });
}

it.each(["blur", "kova:window-pointer-left"])(
  "dismisses a hovered tooltip on %s",
  async (event) => {
    const user = userEvent.setup();
    const trigger = renderTip();
    await user.hover(trigger);
    expect(await screen.findByRole("tooltip")).toHaveTextContent("Helpful hint");
    act(() => window.dispatchEvent(new Event(event)));
    expect(screen.queryByRole("tooltip")).toBeNull();
  },
);

it.each([false, true])(
  "does not revive a pending tooltip after window leave (cursor: %s)",
  async (followCursor) => {
    vi.useFakeTimers();
    const trigger = renderTip(350, followCursor);
    fireEvent.pointerMove(trigger, { pointerType: "mouse" });
    act(() => vi.advanceTimersByTime(100));
    act(() => window.dispatchEvent(new Event("kova:window-pointer-left")));
    fireEvent.pointerMove(screen.getByRole("button", { name: "Another control" }), {
      pointerType: "mouse",
    });
    await act(async () => vi.advanceTimersByTimeAsync(500));
    expect(screen.queryByRole("tooltip")).toBeNull();
  },
);

it("dismisses the shared cursor tooltip immediately on scroll", async () => {
  const user = userEvent.setup();
  const trigger = renderTip(0, true);
  await user.hover(trigger);
  expect(await screen.findByRole("tooltip")).toHaveTextContent("Helpful hint");
  fireEvent.scroll(window);
  expect(screen.queryByRole("tooltip")).toBeNull();
});

it("keeps keyboard tooltips available while pointer hover is suspended", async () => {
  const user = userEvent.setup();
  renderTip(0, true);
  act(() => window.dispatchEvent(new Event("kova:window-pointer-left")));
  await user.tab();
  expect(await screen.findByRole("tooltip")).toHaveTextContent("Helpful hint");
  act(() => window.dispatchEvent(new Event("kova:window-pointer-left")));
  expect(screen.getByRole("tooltip")).toHaveTextContent("Helpful hint");
});

it("waits for the first cursor tooltip, then opens the next instantly across a gap", async () => {
  vi.useFakeTimers();
  render(
    <TooltipProvider delayDuration={600} skipDelayDuration={500}>
      <Tip label="First filename" followCursor>
        <button>First</button>
      </Tip>
      <Tip label="Second filename" followCursor>
        <button>Second</button>
      </Tip>
    </TooltipProvider>,
  );
  const first = screen.getByRole("button", { name: "First" });
  const second = screen.getByRole("button", { name: "Second" });
  fireEvent.pointerMove(first, { pointerType: "mouse", clientX: 100, clientY: 100 });
  await act(async () => vi.advanceTimersByTimeAsync(599));
  expect(screen.queryByRole("tooltip")).toBeNull();
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(screen.getByRole("tooltip")).toHaveTextContent("First filename");
  const surface = screen.getByRole("tooltip");
  fireEvent.pointerLeave(first, { pointerType: "mouse" });
  await act(async () => vi.advanceTimersByTimeAsync(50));
  expect(screen.getByRole("tooltip")).toBe(surface);
  fireEvent.pointerMove(second, { pointerType: "mouse", clientX: 200, clientY: 100 });
  await act(async () => vi.advanceTimersByTimeAsync(0));
  expect(screen.getByRole("tooltip")).toHaveTextContent("Second filename");
  expect(screen.getByRole("tooltip")).toBe(surface);
  fireEvent.pointerLeave(second, { pointerType: "mouse" });
  await act(async () => vi.advanceTimersByTimeAsync(501));
  fireEvent.pointerMove(first, { pointerType: "mouse", clientX: 100, clientY: 100 });
  await act(async () => vi.advanceTimersByTimeAsync(599));
  expect(screen.queryByRole("tooltip")).toBeNull();
});
