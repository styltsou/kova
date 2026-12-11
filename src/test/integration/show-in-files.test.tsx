import { screen } from "@testing-library/react";

import { describe, expect, it, vi } from "vitest";

import { reveal } from "@/lib/bindings";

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

describe("show in files", () => {
  it("reveals the viewed photo from the info panel", async () => {
    const user = renderApp();
    await findHeading("Pictures");
    await user.click(await screen.findByRole("button", { name: /^beach\.jpg/ }));
    await screen.findByRole("dialog", { name: "Viewing beach.jpg" });
    await user.keyboard("i");

    await user.click(await screen.findByRole("button", { name: "Show in Files" }));

    expect(reveal).toHaveBeenCalledWith(`${data.pictures}/beach.jpg`);
  });
});
