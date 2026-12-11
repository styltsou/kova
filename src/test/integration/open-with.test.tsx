import { render, screen, within } from "@testing-library/react";

import { StrictMode } from "react";
import { describe, expect, it, vi } from "vitest";
import App from "@/App";
import { launchTarget } from "@/lib/bindings";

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

describe("open with", () => {
  it("does not replace the folder restored at startup when an external photo is opened", async () => {
    useUIStore.getState().navigateTo(data.pictures);
    vi.mocked(launchTarget).mockResolvedValueOnce({
      folder: data.screenshots,
      file: `${data.screenshots}/shot.png`,
    });

    renderApp();
    expect(await screen.findByRole("dialog", { name: "Viewing shot.png" })).toBeInTheDocument();
    const saved = JSON.parse(localStorage.getItem("kova-ui") ?? "{}");
    expect(saved.state.currentFolder).toBe(data.pictures);

    useUIStore.getState().navigateTo(data.screenshots);
    useUIStore.getState().navigateTo(data.pictures);
    useUIStore.getState().navigateTo(data.screenshots);
    const afterBrowsing = JSON.parse(localStorage.getItem("kova-ui") ?? "{}");
    expect(afterBrowsing.state.currentFolder).toBe(data.screenshots);
  });

  it("opens the folder and shows the photo Kova was launched with", async () => {
    vi.mocked(launchTarget).mockResolvedValueOnce({
      folder: data.screenshots,
      file: `${data.screenshots}/shot.png`,
    });

    renderApp();

    expect(await screen.findByRole("dialog", { name: "Viewing shot.png" })).toBeInTheDocument();
    const breadcrumb = screen.getByRole("navigation", { name: "Breadcrumb" });
    expect(within(breadcrumb).getByRole("button", { name: "Screenshots" })).toBeInTheDocument();
    expect(within(breadcrumb).getByText("shot.png")).toHaveAttribute("aria-current", "page");
  });

  it("opens just the folder when launched with a folder", async () => {
    vi.mocked(launchTarget).mockResolvedValueOnce({ folder: data.screenshots, file: null });

    renderApp();

    await findHeading("Screenshots");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  // The development build mounts effects twice, and Rust hands the target out only once.
  it("keeps the launch folder when effects run twice", async () => {
    vi.mocked(launchTarget).mockResolvedValueOnce({ folder: data.screenshots, file: null });

    render(
      <StrictMode>
        <App />
      </StrictMode>,
    );

    await findHeading("Screenshots");
  });

  it("says so when the photo is not in its folder after all", async () => {
    vi.mocked(launchTarget).mockResolvedValueOnce({
      folder: data.screenshots,
      file: `${data.screenshots}/gone.png`,
    });

    renderApp();

    expect(await screen.findByText("That photo could not be found.")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
