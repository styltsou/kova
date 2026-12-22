import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppIconSettings } from "@/features/app-icon/AppIconSettings";
import { appIconStatus, setAppIcon } from "@/lib/bindings";
import { queryClient } from "@/lib/query/query-client";
import type { AppIconStatus, AppIconSupport, AppIconVariant } from "@/types/app-icon";

vi.mock("@/lib/bindings", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/bindings")>()),
  appIconStatus: vi.fn(),
  setAppIcon: vi.fn(),
}));

const NAMES = ["Black on white", "White on black", "Violet on white", "Violet on black"];

/** A fake Rust side that remembers the picked icon. */
function backend(icon: AppIconVariant, support: AppIconSupport = "launcher") {
  let current: AppIconStatus = { icon, support };
  vi.mocked(appIconStatus).mockImplementation(async () => current);
  vi.mocked(setAppIcon).mockImplementation(async (next) => {
    current = { ...current, icon: next };
    return current;
  });
}

function renderSettings() {
  return render(
    <QueryClientProvider client={queryClient}>
      <AppIconSettings />
    </QueryClientProvider>,
  );
}

function tile(name: string) {
  return screen.getByRole("radio", { name });
}

beforeEach(() => {
  queryClient.clear();
});

afterEach(() => {
  vi.resetAllMocks();
});

describe("AppIconSettings", () => {
  it("shows the four icons with the saved one picked and where it changes", async () => {
    backend("light");
    renderSettings();

    expect(
      await screen.findByText("Changes Kova's icon in the Dock and the app grid."),
    ).toBeInTheDocument();
    expect(screen.getByRole("radiogroup", { name: "App icon" })).toBeInTheDocument();
    await waitFor(() => expect(tile("Black on white")).toBeEnabled());
    expect(tile("Black on white")).toHaveAttribute("aria-checked", "true");
    for (const name of NAMES.slice(1)) {
      expect(tile(name)).toHaveAttribute("aria-checked", "false");
    }
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
  });

  it("picks an icon with a click", async () => {
    backend("light");
    renderSettings();
    await waitFor(() => expect(tile("Violet on black")).toBeEnabled());

    await userEvent.click(tile("Violet on black"));

    expect(setAppIcon).toHaveBeenCalledWith("accent-dark");
    expect(tile("Violet on black")).toHaveAttribute("aria-checked", "true");
    expect(tile("Black on white")).toHaveAttribute("aria-checked", "false");
  });

  it("does nothing when the picked icon is clicked again", async () => {
    backend("dark");
    renderSettings();
    await waitFor(() => expect(tile("White on black")).toBeEnabled());

    await userEvent.click(tile("White on black"));

    expect(setAppIcon).not.toHaveBeenCalled();
  });

  it("moves between icons with the arrow keys like a radio group", async () => {
    backend("light");
    renderSettings();
    await waitFor(() => expect(tile("Black on white")).toBeEnabled());
    expect(tile("Black on white")).toHaveAttribute("tabindex", "0");
    expect(tile("White on black")).toHaveAttribute("tabindex", "-1");

    tile("Black on white").focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(setAppIcon).toHaveBeenLastCalledWith("dark");
    expect(tile("White on black")).toHaveFocus();

    await userEvent.keyboard("{End}");
    expect(setAppIcon).toHaveBeenLastCalledWith("accent-dark");
    await userEvent.keyboard("{ArrowRight}");
    expect(setAppIcon).toHaveBeenLastCalledWith("light");
    expect(tile("Black on white")).toHaveFocus();
  });

  it("says what changes when only the window icon can", async () => {
    backend("light", "window");
    renderSettings();
    expect(
      await screen.findByText(/Changes the taskbar icon while Kova is open/),
    ).toBeInTheDocument();
  });

  it("is turned off where this installation can't change its icon", async () => {
    backend("light", "none");
    renderSettings();

    expect(
      await screen.findByText("This installation of Kova can't change its icon."),
    ).toBeInTheDocument();
    for (const name of NAMES) {
      expect(tile(name)).toBeDisabled();
    }
  });

  it("shows an error and goes back to the saved icon when the change fails", async () => {
    backend("light");
    vi.mocked(setAppIcon).mockRejectedValue({
      code: "appIconFailed",
      message: "Kova couldn't change its icon.",
    });
    renderSettings();
    await waitFor(() => expect(tile("White on black")).toBeEnabled());

    await userEvent.click(tile("White on black"));

    expect(await screen.findByText("Kova couldn't change its icon.")).toBeInTheDocument();
    await waitFor(() => expect(tile("Black on white")).toHaveAttribute("aria-checked", "true"));
  });
});
