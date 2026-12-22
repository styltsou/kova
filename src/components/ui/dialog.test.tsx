import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";

function Harness() {
  const [open, setOpen] = useState(true);
  return (
    <>
      <header className="app-titlebar" data-testid="title-bar">
        <span data-testid="breadcrumb">Pictures</span>
      </header>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent aria-describedby={undefined} instant>
          <DialogTitle>Example</DialogTitle>
        </DialogContent>
      </Dialog>
    </>
  );
}

describe("Dialog and the title bar", () => {
  it("marks the document while open, so the title bar keeps its window controls", () => {
    render(<Harness />);
    expect(document.documentElement).toHaveAttribute("data-modal-open");

    fireEvent.click(screen.getByRole("button", { name: "Close settings" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(document.documentElement).not.toHaveAttribute("data-modal-open");
  });

  it("stays open when the title bar is pressed, and closes on a press elsewhere", async () => {
    render(<Harness />);
    // Radix starts listening for outside presses a tick after opening, and acts on the click.
    await new Promise((resolve) => setTimeout(resolve, 0));
    const press = (target: Element) => {
      fireEvent.pointerDown(target);
      fireEvent.click(target);
    };

    press(screen.getByTestId("breadcrumb"));
    expect(screen.getByRole("dialog", { name: "Example" })).toBeInTheDocument();

    press(document.body);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("does not cover the title bar", () => {
    render(<Harness />);
    const overlay = document.querySelector('[data-slot="dialog-overlay"]');
    expect(overlay).toHaveClass("top-(--titlebar-height)");
    expect(overlay).not.toHaveClass("inset-0");
  });
});
