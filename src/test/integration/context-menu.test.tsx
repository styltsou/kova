import { act, fireEvent, screen, waitFor } from "@testing-library/react";

import { describe, expect, it, onTestFinished, vi } from "vitest";

import {
  renameMedia,
  copyMediaFiles,
  clipboardMedia,
  copyFiles,
  pasteFiles,
  reveal,
  searchStatus,
  trashImages,
  undoFileActions,
} from "@/lib/bindings";

import { useUIStore } from "@/stores/ui-store";
import { data, searchData } from "@/test/app-data";
import { findHeading, renderApp } from "@/test/app-harness";

vi.mock("@/lib/bindings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/bindings")>();
  const { bindingsMock } = await import("@/test/app-data");
  return { ...actual, ...bindingsMock() };
});

vi.mock("@/lib/tauri/dialog", () => ({
  chooseFolder: vi.fn(async () => null),
}));

describe("image context menu", () => {
  it("copies the clicked photo's path and shows it in the file manager", async () => {
    const user = renderApp();
    // user-event installs its own clipboard when it is set up, so watch that one.
    const writeText = vi.spyOn(navigator.clipboard, "writeText");
    await findHeading("Pictures");
    fireEvent.contextMenu(await screen.findByRole("button", { name: /^IMG_2\.jpg/ }));
    expect(useUIStore.getState().selectedPaths).toEqual([]);
    expect(useUIStore.getState().focusedPath).toBe(`${data.pictures}/IMG_2.jpg`);
    await user.click(await screen.findByRole("menuitem", { name: /^Copy path/ }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(`${data.pictures}/IMG_2.jpg`));
    expect(await screen.findByText("Copied path")).toBeInTheDocument();

    fireEvent.contextMenu(await screen.findByRole("button", { name: /^IMG_2\.jpg/ }));
    await user.click(await screen.findByRole("menuitem", { name: /^Show in Files/ }));
    expect(reveal).toHaveBeenCalledWith(`${data.pictures}/IMG_2.jpg`);
  });
  it("reports clipboard failures", async () => {
    vi.mocked(copyMediaFiles).mockRejectedValueOnce({
      code: "internal",
      message: "Clipboard unavailable.",
    });
    const user = renderApp();
    await findHeading("Pictures");
    fireEvent.contextMenu(await screen.findByRole("button", { name: /^IMG_2\.jpg/ }));
    await user.click(await screen.findByRole("menuitem", { name: /^Copy image/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Clipboard unavailable.");
  });
  it("copies the clicked file to the clipboard", async () => {
    const user = renderApp();
    await findHeading("Pictures");
    fireEvent.contextMenu(await screen.findByRole("button", { name: /^IMG_2\.jpg/ }));
    await user.click(await screen.findByRole("menuitem", { name: /^Copy image/ }));
    await waitFor(() =>
      expect(copyMediaFiles).toHaveBeenCalledWith([`${data.pictures}/IMG_2.jpg`]),
    );
    expect(await screen.findByText("Copied “IMG_2.jpg”")).toBeInTheDocument();
  });
  it("Ctrl+V pastes photos without selecting them or replacing the existing selection", async () => {
    vi.mocked(pasteFiles).mockResolvedValueOnce({
      copied: [
        { path: "/elsewhere/a.jpg", newPath: `${data.pictures}/a.jpg`, token: "paste:a" },
        { path: "/elsewhere/b.jpg", newPath: `${data.pictures}/b.jpg`, token: "paste:b" },
      ],
      failed: [],
      skipped: 1,
    });
    // The pasted files show up in the folder's listing once it is read again.
    const pasted = ["a", "b"].map((name) => ({
      path: `${data.pictures}/${name}.jpg`,
      name: `${name}.jpg`,
      size: 10,
      modifiedAtMs: 9_000,
      kind: "jpeg" as const,
    }));
    const images = data.listings[data.pictures]?.images ?? [];
    images.push(...pasted);
    onTestFinished(() => {
      for (const entry of pasted) images.splice(images.indexOf(entry), 1);
    });
    const user = renderApp();
    await findHeading("Pictures");
    act(() => useUIStore.getState().selectOnly(`${data.pictures}/IMG_2.jpg`));
    await user.keyboard("{Control>}v{/Control}");
    await waitFor(() => expect(pasteFiles).toHaveBeenCalledWith(data.pictures));
    expect(
      await screen.findByText(/^Pasted 2 photos\. Skipped 1 that isn't supported/),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(useUIStore.getState().selectedPaths).toEqual([`${data.pictures}/IMG_2.jpg`]),
    );
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(undoFileActions).toHaveBeenCalledWith(["paste:a", "paste:b"]));
  });

  it("says so when there is nothing to paste, and never pastes into a text field", async () => {
    vi.mocked(searchStatus).mockImplementationOnce(async () => searchData.status(true));
    vi.mocked(searchStatus).mockImplementation(async () => searchData.status(true));
    const user = renderApp();
    await findHeading("Pictures");
    await user.keyboard("{Control>}v{/Control}");
    expect(await screen.findByText("Nothing to paste")).toBeInTheDocument();

    vi.mocked(pasteFiles).mockClear();
    await user.keyboard("{Control>}f{/Control}");
    await screen.findByRole("searchbox", { name: "Search photos" });
    await user.keyboard("{Control>}v{/Control}");
    expect(pasteFiles).not.toHaveBeenCalled();
  });

  it("offers Paste on empty gallery space only when the clipboard holds photos", async () => {
    const user = renderApp();
    await findHeading("Pictures");
    fireEvent.contextMenu(screen.getByRole("main"));
    expect(await screen.findByRole("menuitem", { name: /^Paste/ })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await user.keyboard("{Escape}");

    vi.mocked(clipboardMedia).mockResolvedValueOnce(["/elsewhere/a.jpg"]);
    fireEvent.contextMenu(screen.getByRole("main"));
    const paste = await screen.findByRole("menuitem", { name: /^Paste/ });
    await waitFor(() => expect(paste).not.toHaveAttribute("aria-disabled", "true"));
    await user.click(paste);
    await waitFor(() => expect(pasteFiles).toHaveBeenCalledWith(data.pictures));
  });

  it("shows each action's real shortcut in the menus, and Ctrl+C and F2 do what their items do", async () => {
    const user = renderApp();
    await findHeading("Pictures");
    const tile = await screen.findByRole("button", { name: /^IMG_2\.jpg/ });
    fireEvent.contextMenu(tile);
    expect(await screen.findByRole("menuitem", { name: /^Rename… *F2$/ })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /^Copy image *Ctrl\+C$/ })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /^Duplicate *Ctrl\+D$/ })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /^Copy path$/ })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /^Move to Trash *Del$/ })).toBeInTheDocument();
    await user.keyboard("{Escape}");

    act(() => useUIStore.getState().selectOnly(`${data.pictures}/IMG_2.jpg`));
    await user.keyboard("{Control>}c{/Control}");
    await waitFor(() =>
      expect(copyMediaFiles).toHaveBeenCalledWith([`${data.pictures}/IMG_2.jpg`]),
    );
    await user.keyboard("{F2}");
    expect(await screen.findByRole("textbox", { name: "Name" })).toBeInTheDocument();
  });

  it("runs a menu item by its exact shortcut while the menu is open, not by the bare key", async () => {
    const user = renderApp();
    await findHeading("Pictures");
    const tile = await screen.findByRole("button", { name: /^IMG_2\.jpg/ });

    // A bare letter is the menu's type-to-jump, never an action.
    fireEvent.contextMenu(tile);
    await screen.findByRole("menu");
    await user.keyboard("d");
    expect(copyFiles).not.toHaveBeenCalled();
    await user.keyboard("{Escape}");

    fireEvent.contextMenu(tile);
    await screen.findByRole("menu");
    await user.keyboard("{Control>}d{/Control}");
    await waitFor(() =>
      expect(copyFiles).toHaveBeenCalledWith([`${data.pictures}/IMG_2.jpg`], data.pictures),
    );
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
    // The menu ran it, and the grid's own Ctrl+D did not run it again.
    expect(copyFiles).toHaveBeenCalledTimes(1);

    fireEvent.contextMenu(tile);
    await screen.findByRole("menu");
    await user.keyboard("{Control>}c{/Control}");
    await waitFor(() =>
      expect(copyMediaFiles).toHaveBeenCalledWith([`${data.pictures}/IMG_2.jpg`]),
    );
    expect(copyMediaFiles).toHaveBeenCalledTimes(1);

    fireEvent.contextMenu(tile);
    await screen.findByRole("menu");
    await user.keyboard("{F2}");
    expect(await screen.findByRole("textbox", { name: "Name" })).toBeInTheDocument();
  });

  it("right-click targets an unchecked tile without changing the selection, including empty space", async () => {
    const user = renderApp();
    await findHeading("Pictures");
    act(() => useUIStore.getState().selectOnly(`${data.pictures}/IMG_10.jpg`));
    fireEvent.contextMenu(await screen.findByRole("button", { name: /^IMG_2\.jpg/ }));
    expect(await screen.findByRole("menuitem", { name: /^Copy image/ })).toBeInTheDocument();
    expect(useUIStore.getState().selectedPaths).toEqual([`${data.pictures}/IMG_10.jpg`]);
    await user.click(screen.getByRole("menuitem", { name: /^Copy image/ }));
    await waitFor(() =>
      expect(copyMediaFiles).toHaveBeenCalledWith([`${data.pictures}/IMG_2.jpg`]),
    );
    expect(useUIStore.getState().selectedPaths).toEqual([`${data.pictures}/IMG_10.jpg`]);

    // The folder's background menu does not change the checked group either.
    fireEvent.contextMenu(screen.getByRole("main"));
    await screen.findByRole("menuitem", { name: /^New folder/ });
    expect(useUIStore.getState().selectedPaths).toEqual([`${data.pictures}/IMG_10.jpg`]);
  });

  it("acts only on the clicked tile even when it belongs to a mixed selection", async () => {
    const user = renderApp();
    const writeText = vi.spyOn(navigator.clipboard, "writeText");
    await findHeading("Pictures");
    const photos = [`${data.pictures}/IMG_2.jpg`, `${data.pictures}/IMG_10.jpg`];
    const folder = `${data.pictures}/Screenshots`;
    // Duplicate selects its copies afterwards, so each round selects the three again.
    const open = async () => {
      act(() => useUIStore.getState().selectAll([...photos, folder]));
      fireEvent.contextMenu(await screen.findByRole("button", { name: /^IMG_2\.jpg/ }));
      return screen.findByRole("menu");
    };
    await open();
    expect(useUIStore.getState().selectedPaths).toEqual([...photos, folder]);
    expect(screen.getByRole("menuitem", { name: /^Rename…/ })).not.toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(screen.queryByRole("menuitem", { name: /^Flatten folder/ })).toBeNull();
    await user.click(screen.getByRole("menuitem", { name: /^Copy image *Ctrl\+C$/ }));
    await waitFor(() => expect(copyMediaFiles).toHaveBeenCalledWith([photos[0]]));
    expect(await screen.findByText("Copied “IMG_2.jpg”")).toBeInTheDocument();

    await open();
    await user.click(screen.getByRole("menuitem", { name: /^Duplicate/ }));
    await waitFor(() => expect(copyFiles).toHaveBeenCalledWith([photos[0]], data.pictures));

    await open();
    await user.click(screen.getByRole("menuitem", { name: /^Copy path/ }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(photos[0]));

    await open();
    await user.click(screen.getByRole("menuitem", { name: /^Show in Files/ }));
    expect(reveal).toHaveBeenCalledWith(photos[0]);

    // The checked folder does not turn a single photo's Trash action into a bulk action.
    await open();
    await user.click(screen.getByRole("menuitem", { name: /^Move to Trash *Del$/ }));
    await waitFor(() => expect(trashImages).toHaveBeenCalledWith([photos[0]]));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("Ctrl+C copies every selected photo and video, and leaves folders out", async () => {
    const user = renderApp();
    await findHeading("Pictures");
    const photos = [`${data.pictures}/IMG_2.jpg`, `${data.pictures}/IMG_10.jpg`];
    act(() => useUIStore.getState().selectAll([...photos, `${data.pictures}/Screenshots`]));
    await user.keyboard("{Control>}c{/Control}");
    await waitFor(() => expect(copyMediaFiles).toHaveBeenCalledWith(photos));
  });

  it("Ctrl+D duplicates the selected photos, and ignores a selected folder", async () => {
    const user = renderApp();
    await findHeading("Pictures");
    await user.keyboard("{Control>}");
    await user.click(await screen.findByRole("button", { name: /^IMG_2\.jpg/ }));
    await user.click(screen.getByRole("button", { name: "Folder Screenshots" }));
    await user.keyboard("{/Control}{Control>}d{/Control}");
    await waitFor(() =>
      expect(copyFiles).toHaveBeenCalledWith([`${data.pictures}/IMG_2.jpg`], data.pictures),
    );
  });

  it("duplicates the clicked photo next to itself and offers Undo", async () => {
    const user = renderApp();
    await findHeading("Pictures");
    fireEvent.contextMenu(await screen.findByRole("button", { name: /^IMG_2\.jpg/ }));
    await user.click(await screen.findByRole("menuitem", { name: /^Duplicate/ }));
    await waitFor(() =>
      expect(copyFiles).toHaveBeenCalledWith([`${data.pictures}/IMG_2.jpg`], data.pictures),
    );
    expect(await screen.findByText("Duplicated IMG_2 copy.jpg")).toBeInTheDocument();
    // The copy is one undo step, handed to Rust by token.
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() =>
      expect(undoFileActions).toHaveBeenCalledWith([`copy:${data.pictures}/IMG_2.jpg`]),
    );
  });
  it("moves the clicked photo to Trash and offers Undo", async () => {
    const user = renderApp();
    await findHeading("Pictures");
    vi.mocked(trashImages).mockClear();
    fireEvent.contextMenu(await screen.findByRole("button", { name: /^IMG_2\.jpg/ }));
    await user.click(await screen.findByRole("menuitem", { name: /^Move to Trash/ }));
    await waitFor(() => expect(trashImages).toHaveBeenCalledWith([`${data.pictures}/IMG_2.jpg`]));
    expect(await screen.findByRole("button", { name: "Undo" })).toBeInTheDocument();
  });
  it("renames the clicked image while preserving its extension", async () => {
    const user = renderApp();
    await findHeading("Pictures");
    fireEvent.contextMenu(await screen.findByRole("button", { name: /^IMG_2\.jpg/ }));
    await user.click(await screen.findByRole("menuitem", { name: /^Rename…/ }));
    const field = await screen.findByRole("textbox", { name: "Name" });
    expect(field).toHaveValue("IMG_2");
    await user.clear(field);
    await user.type(field, "holiday{Enter}");
    await waitFor(() =>
      expect(renameMedia).toHaveBeenCalledWith(`${data.pictures}/IMG_2.jpg`, "holiday"),
    );
  });
});
