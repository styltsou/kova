import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { describe, expect, it, vi } from "vitest";

import { useUIStore } from "@/stores/ui-store";
import { data } from "@/test/app-data";
import { findHeading, renderApp } from "@/test/app-harness";

vi.mock("@/lib/bindings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/bindings")>();
  const { bindingsMock } = await import("@/test/app-data");
  return { ...actual, ...bindingsMock() };
});

vi.mock("@/lib/tauri/dialog", () => ({
  chooseFolder: vi.fn(async () => null),
}));

describe("selection contract (docs/interaction.md)", () => {
  const checkState = (tile: HTMLElement) =>
    tile.querySelector("[data-selection-check]")?.getAttribute("data-selection-check");

  async function setup() {
    const user = renderApp();
    await findHeading("Pictures");
    return {
      user,
      folder: screen.getByRole("button", { name: "Folder Screenshots" }),
      beach: await screen.findByRole("button", { name: /^beach\.jpg/ }),
      img2: await screen.findByRole("button", { name: /^IMG_2\.jpg/ }),
      img10: await screen.findByRole("button", { name: /^IMG_10\.jpg/ }),
    };
  }

  const ctrlClick = async (user: ReturnType<typeof userEvent.setup>, element: HTMLElement) => {
    await user.keyboard("{Control>}");
    await user.click(element);
    await user.keyboard("{/Control}");
  };

  it.each(["blur", "kova:window-pointer-left"])(
    "keeps selection, checks and keyboard focus when hover resets on %s",
    async (event) => {
      const { user, img2, beach } = await setup();
      await ctrlClick(user, img2);
      await user.keyboard("{ArrowRight}");
      const selected = useUIStore.getState().selectedPaths;
      const focused = useUIStore.getState().focusedPath;
      const active = document.activeElement;
      expect(focused).not.toBeNull();
      expect(active).toHaveAttribute("data-gallery-index");

      act(() => window.dispatchEvent(new Event(event)));

      expect(document.documentElement).toHaveAttribute("data-hover-suspended");
      expect(useUIStore.getState().selectedPaths).toEqual(selected);
      expect(useUIStore.getState().focusedPath).toBe(focused);
      expect(document.activeElement).toBe(active);
      expect(checkState(img2)).toBe("checked");
      expect(checkState(beach)).toBe("empty");
      expect(img2).toHaveAttribute("aria-pressed", "true");
    },
  );

  it("shows no check at idle or on hover, and a plain click opens without checking", async () => {
    const { user, beach, img2 } = await setup();

    expect(checkState(beach)).toBe("hidden");
    await user.hover(beach);
    expect(checkState(beach)).toBe("hidden");
    expect(beach.querySelector("[data-selection-check]")?.className).not.toContain("group-hover");

    await user.click(img2);

    expect(await screen.findByRole("dialog", { name: "Viewing IMG_2.jpg" })).toBeInTheDocument();
    expect(useUIStore.getState().selectedPaths).toEqual([]);
    expect(checkState(img2)).toBe("hidden");
  });

  it("checks only on Ctrl+click, and then every other tile shows an empty check", async () => {
    const { user, folder, beach, img2, img10 } = await setup();

    await ctrlClick(user, img2);

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(checkState(img2)).toBe("checked");
    expect(checkState(beach)).toBe("empty");
    expect(checkState(img10)).toBe("empty");
    expect(checkState(folder)).toBe("empty");
  });

  it("in selection mode a plain click selects instead of opening, and clicking again unselects", async () => {
    const { user, beach, img2, img10 } = await setup();
    await ctrlClick(user, img2);

    await user.click(beach);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(checkState(beach)).toBe("checked");
    expect(screen.getByText("2 items selected")).toBeInTheDocument();

    await user.click(img2);
    expect(checkState(img2)).toBe("empty");
    expect(screen.getByText("1 item selected")).toBeInTheDocument();

    // Unchecking the last one leaves selection mode: the next plain click opens again.
    await user.click(beach);
    expect(checkState(beach)).toBe("hidden");
    expect(checkState(img10)).toBe("hidden");
    await waitFor(() => expect(screen.queryByText(/items? selected/)).not.toBeInTheDocument());

    await user.click(img10);
    expect(await screen.findByRole("dialog", { name: "Viewing IMG_10.jpg" })).toBeInTheDocument();
  });

  it("in selection mode a plain click on a folder selects it instead of navigating", async () => {
    const { user, folder, img2 } = await setup();
    await ctrlClick(user, img2);

    await user.click(folder);

    expect(checkState(folder)).toBe("checked");
    expect(screen.getByRole("heading", { level: 1, name: "Pictures" })).toBeInTheDocument();
  });

  it("Escape clears everything and leaves selection mode", async () => {
    const { user, beach, img2 } = await setup();
    await ctrlClick(user, img2);
    await user.click(beach);

    await user.keyboard("{Escape}");

    await waitFor(() => expect(screen.queryByText(/items? selected/)).not.toBeInTheDocument());
    expect(checkState(img2)).toBe("hidden");
    expect(checkState(beach)).toBe("hidden");

    await user.click(img2);
    expect(await screen.findByRole("dialog", { name: "Viewing IMG_2.jpg" })).toBeInTheDocument();
  });

  it("Shift+click starts a selection when there is nothing to extend from", async () => {
    const { user, img2 } = await setup();

    await user.keyboard("{Shift>}");
    await user.click(img2);
    await user.keyboard("{/Shift}");

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(checkState(img2)).toBe("checked");
  });

  it("Space toggles the focused tile exactly once, and Enter still opens in selection mode", async () => {
    const { user, beach } = await setup();

    await user.click(screen.getByRole("region", { name: "Pictures" }));
    await user.keyboard("{ArrowRight} ");
    expect(checkState(beach)).toBe("checked");
    expect(screen.getByText("1 item selected")).toBeInTheDocument();

    await user.keyboard("{Enter}");
    expect(await screen.findByRole("dialog", { name: "Viewing beach.jpg" })).toBeInTheDocument();
    expect(useUIStore.getState().selectedPaths).toEqual([`${data.pictures}/beach.jpg`]);
  });
});
