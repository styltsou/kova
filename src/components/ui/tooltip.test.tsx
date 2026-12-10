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

function renderTip(delayDuration = 0) {
  render(
    <TooltipProvider delayDuration={delayDuration}>
      <Tip label="Helpful hint">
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

it("does not reveal a pending tooltip after leaving and returning elsewhere", async () => {
  vi.useFakeTimers();
  const trigger = renderTip(350);
  fireEvent.pointerMove(trigger, { pointerType: "mouse" });
  act(() => vi.advanceTimersByTime(100));
  act(() => window.dispatchEvent(new Event("kova:window-pointer-left")));
  fireEvent.pointerMove(screen.getByRole("button", { name: "Another control" }), {
    pointerType: "mouse",
  });
  await act(async () => vi.advanceTimersByTimeAsync(500));
  expect(screen.queryByRole("tooltip")).toBeNull();
});

it("keeps keyboard tooltips available while pointer hover is suspended", async () => {
  const user = userEvent.setup();
  renderTip();
  act(() => window.dispatchEvent(new Event("kova:window-pointer-left")));
  await user.tab();
  expect(await screen.findByRole("tooltip")).toHaveTextContent("Helpful hint");
  act(() => window.dispatchEvent(new Event("kova:window-pointer-left")));
  expect(screen.getByRole("tooltip")).toHaveTextContent("Helpful hint");
});
