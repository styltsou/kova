import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { closeTree, listFolder, loadMetadata, openTree } from "@/lib/bindings";

import { clearTreeListingCache } from "@/features/tree/use-tree-listing";

import { useUIStore } from "@/stores/ui-store";
import { TreeMessage, TreeRow } from "@/types/gallery";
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

describe("all photos", () => {
  const trips = `${data.pictures}/2024/Japan`;

  /** Answer `open_tree` with one finished listing: `root` gets the photos, others are empty. */
  function mockTree(dirs: string[], rows: TreeRow[], skippedDirs = 0) {
    let session = 0;
    vi.mocked(openTree).mockImplementation(async (path, _sort, _grouped, _hidden, send) => {
      session += 1;
      const found = path === data.pictures ? rows : [];
      const base = { session, generation: 1 };
      const messages: TreeMessage[] = [
        { type: "begin", ...base, root: path, total: found.length },
        { type: "chunk", ...base, dirs: path === data.pictures ? dirs : [""], rows: found },
        { type: "done", ...base, truncated: false, skippedDirs },
      ];
      messages.forEach(send);
      return { root: path, session };
    });
  }

  beforeEach(() => {
    clearTreeListingCache();
    vi.mocked(openTree).mockReset();
    mockTree(
      ["", "2024/Japan"],
      [
        [0, "top.jpg", 10, 1_000, "jpeg"],
        [1, "kyoto.jpg", 20, 2_000, "jpeg"],
      ],
    );
  });

  async function openAllPhotos() {
    const user = renderApp();
    await findHeading("Pictures");
    await user.click(screen.getByRole("button", { name: "Main menu" }));
    await user.click(await screen.findByRole("menuitemcheckbox", { name: /^Flat view/ }));
    await screen.findByRole("button", { name: /^kyoto\.jpg/ });
    return user;
  }

  it("shows every photo without folder tiles and persists the choice", async () => {
    await openAllPhotos();

    expect(screen.getByRole("button", { name: /^top\.jpg/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Folder Screenshots" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "All photos" })).not.toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Main menu" }));
    expect(await screen.findByRole("menuitemcheckbox", { name: /^Flat view/ })).toBeChecked();
    await user.keyboard("{Escape}");
    expect(localStorage.getItem("kova-ui")).toContain('"viewMode":"allPhotos"');
    await waitFor(() => expect(loadMetadata).toHaveBeenCalledWith(expect.any(Array), true));
  });

  it("says how many folders or files could not be read", async () => {
    mockTree([""], [[0, "kyoto.jpg", 20, 2_000, "jpeg"]], 2);
    await openAllPhotos();

    expect(
      screen.getByText("2 folders or files couldn't be read, so they aren't shown"),
    ).toBeInTheDocument();
  });

  it("says nothing about unreadable folders when everything was read", async () => {
    await openAllPhotos();

    expect(screen.queryByText(/couldn't be read/)).not.toBeInTheDocument();
  });

  // `list_folder` closes the tree session in Rust, so one sent while switching kills the search.
  it("does not list the folder again when turning on Flat view", async () => {
    const user = renderApp();
    await findHeading("Pictures");
    vi.mocked(listFolder).mockClear();

    await user.click(screen.getByRole("button", { name: "Main menu" }));
    await user.click(await screen.findByRole("menuitemcheckbox", { name: /^Flat view/ }));
    await screen.findByRole("button", { name: /^kyoto\.jpg/ });
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));

    expect(listFolder).not.toHaveBeenCalled();
  });

  it("toggles browse modes in both directions with Ctrl+1", async () => {
    const user = renderApp();
    await findHeading("Pictures");

    await user.keyboard("{Control>}1{/Control}");
    await screen.findByRole("button", { name: /^kyoto\.jpg/ });
    expect(localStorage.getItem("kova-ui")).toContain('"viewMode":"allPhotos"');

    await user.keyboard("{Control>}2{/Control}");
    expect(useUIStore.getState().layout).toBe("masonry");
    expect(useUIStore.getState().viewMode).toBe("allPhotos");

    await user.keyboard("{Control>}1{/Control}");
    await screen.findByRole("button", { name: "Folder Screenshots" });
    expect(closeTree).toHaveBeenCalled();
    expect(useUIStore.getState().viewMode).toBe("folders");
  });

  it("turns Flat view off again from the main menu", async () => {
    const user = await openAllPhotos();
    await user.click(screen.getByRole("button", { name: "Main menu" }));
    await user.click(await screen.findByRole("menuitemcheckbox", { name: /^Flat view/ }));
    await screen.findByRole("button", { name: "Folder Screenshots" });
    expect(localStorage.getItem("kova-ui")).toContain('"viewMode":"folders"');
  });

  it("says so when there are no photos anywhere below", async () => {
    mockTree([""], []);
    const user = renderApp();
    await findHeading("Pictures");

    await user.keyboard("{Control>}1{/Control}");

    expect(
      await screen.findByText("No photos or videos in this folder or its subfolders"),
    ).toBeInTheDocument();
  });

  it("steps across folders in the viewer and opens a photo's folder", async () => {
    const user = await openAllPhotos();

    await user.click(screen.getByRole("button", { name: /^top\.jpg/ }));
    await screen.findByRole("dialog", { name: "Viewing top.jpg" });
    await user.keyboard("{ArrowRight}");
    await screen.findByRole("dialog", { name: "Viewing kyoto.jpg" });

    await user.keyboard("i");
    await user.click(screen.getByRole("button", { name: "2024 › Japan" }));

    await findOpenFolder(trips);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(useUIStore.getState().viewMode).toBe("allPhotos");
  });

  async function findOpenFolder(path: string) {
    await screen.findByRole("heading", { level: 1, name: "Japan" });
    expect(useUIStore.getState().currentFolder).toBe(path);
  }
});
