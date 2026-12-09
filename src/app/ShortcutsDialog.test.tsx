import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { ShortcutsDialog } from "@/app/ShortcutsDialog";
import { useUIStore } from "@/stores/ui-store";

describe("Keyboard shortcuts dialog", () => {
  beforeEach(() => {
    useUIStore.getState().setShortcutsOpen(false);
  });

  it("lists the shortcuts grouped by where they apply", () => {
    useUIStore.getState().setShortcutsOpen(true);
    render(<ShortcutsDialog />);

    expect(screen.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeInTheDocument();
    for (const heading of ["General", "View", "Photos", "Viewer", "Videos"]) {
      expect(screen.getByRole("heading", { name: heading })).toBeInTheDocument();
    }
    expect(screen.getByText("Command palette")).toBeInTheDocument();
    expect(screen.getByText("Move to Trash")).toBeInTheDocument();
    expect(screen.getByText("Play / pause")).toBeInTheDocument();
  });

  it("closes on Escape", async () => {
    const user = userEvent.setup();
    useUIStore.getState().setShortcutsOpen(true);
    render(<ShortcutsDialog />);

    await user.keyboard("{Escape}");
    await waitFor(() => expect(useUIStore.getState().shortcutsOpen).toBe(false));
  });

  it("closes with its close button", async () => {
    const user = userEvent.setup();
    useUIStore.getState().setShortcutsOpen(true);
    render(<ShortcutsDialog />);

    await user.click(screen.getByRole("button", { name: "Close keyboard shortcuts" }));
    await waitFor(() => expect(useUIStore.getState().shortcutsOpen).toBe(false));
  });
});
