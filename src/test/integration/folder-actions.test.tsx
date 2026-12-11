import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";

import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  createFolder,
  renameFolder,
  flattenFolder,
  trashFolder,
  reveal,
  undoFileActions,
} from "@/lib/bindings";

import { useUIStore } from "@/stores/ui-store";
import { FolderActionResult } from "@/types/gallery";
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

describe("folder actions", () => {
  beforeEach(() => {
    vi.mocked(createFolder).mockClear();
    vi.mocked(renameFolder).mockClear();
    vi.mocked(flattenFolder).mockClear();
    vi.mocked(trashFolder).mockClear();
    vi.mocked(undoFileActions).mockClear();
  });

  it("shows a folder in the file manager from its menu", async () => {
    await folderMenu("Show in Files");
    expect(reveal).toHaveBeenCalledWith(data.screenshots);
  });

  async function folderMenu(action: string) {
    const user = renderApp();
    await findHeading("Pictures");
    fireEvent.contextMenu(screen.getByRole("button", { name: "Folder Screenshots" }));
    expect(await screen.findByRole("menuitem", { name: /^Rename…/ })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /^Flatten folder/ })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /^Move to Trash…/ })).toBeInTheDocument();
    await user.click(screen.getByRole("menuitem", { name: new RegExp(`^${action}`) }));
    return user;
  }

  it("closes Rename from its close button without changing files", async () => {
    const user = await folderMenu("Rename…");
    const dialog = await screen.findByRole("dialog");
    expect(dialog).not.toHaveAccessibleDescription();
    await user.click(within(dialog).getByRole("button", { name: "Close dialog" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(renameFolder).not.toHaveBeenCalled();
    expect(flattenFolder).not.toHaveBeenCalled();
    expect(useUIStore.getState().currentFolder).toBe(data.pictures);
  });

  it("creates a folder from the main menu with its name focused", async () => {
    const user = renderApp();
    await findHeading("Pictures");
    await user.click(screen.getByRole("button", { name: "Main menu" }));
    await user.click(await screen.findByRole("menuitem", { name: /^New folder…/ }));
    const dialog = await screen.findByRole("dialog", { name: "New folder" });
    expect(within(dialog).getByRole("button", { name: "Close dialog" })).toBeInTheDocument();
    const field = within(dialog).getByRole("textbox", { name: "Folder name" });
    await waitFor(() => expect(field).toHaveFocus());
    await user.clear(field);
    await user.type(field, "References{Enter}");
    await waitFor(() => expect(createFolder).toHaveBeenCalledWith(data.pictures, "References"));
    expect(await screen.findByText("Created “References”")).toBeInTheDocument();
  });

  it("offers New folder on empty gallery space", async () => {
    const user = renderApp();
    await findHeading("Pictures");
    fireEvent.contextMenu(screen.getByRole("main"));
    await user.click(await screen.findByRole("menuitem", { name: /^New folder…/ }));
    await screen.findByRole("dialog", { name: "New folder" });
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(createFolder).not.toHaveBeenCalled();
  });

  it("offers Flat view and Masonry layout on empty gallery space, as the main menu does", async () => {
    const user = renderApp();
    await findHeading("Pictures");
    fireEvent.contextMenu(screen.getByRole("main"));
    const masonry = await screen.findByRole("menuitemcheckbox", { name: /^Masonry layout/ });
    // Layout comes first, then Flat view.
    const [first, second] = screen.getAllByRole("menuitemcheckbox");
    expect(first).toBe(masonry);
    expect(second).toHaveAccessibleName(/^Flat view/);
    expect(masonry).not.toBeChecked();
    expect(screen.getByRole("menuitemcheckbox", { name: /^Flat view/ })).not.toBeChecked();
    await user.click(masonry);
    expect(useUIStore.getState().layout).toBe("masonry");

    fireEvent.contextMenu(screen.getByRole("main"));
    expect(await screen.findByRole("menuitemcheckbox", { name: /^Masonry layout/ })).toBeChecked();
    expect(screen.getByRole("menuitemcheckbox", { name: /^Flat view/ })).not.toBeChecked();
  });

  it("renames the clicked folder and keeps pinned paths in sync through Undo", async () => {
    const user = await folderMenu("Rename…");
    act(() => useUIStore.getState().togglePinned(data.screenshots));
    const dialog = await screen.findByRole("dialog", { name: "Rename “Screenshots”" });
    const field = within(dialog).getByRole("textbox", { name: "Folder name" });
    expect(field).toHaveValue("Screenshots");
    await user.clear(field);
    await user.type(field, "Captures{Enter}");
    const renamed = `${data.pictures}/Captures`;
    expect(await screen.findByText("Renamed “Screenshots” to “Captures”")).toBeInTheDocument();
    expect(renameFolder).toHaveBeenCalledWith(data.screenshots, "Captures");
    expect(useUIStore.getState().pinnedFolders).toContain(renamed);
    vi.mocked(undoFileActions).mockResolvedValueOnce({
      restored: [{ path: data.screenshots, token: "folder-rename" }],
      failed: [],
      pathChanges: [{ from: renamed, to: data.screenshots }],
    });
    await user.keyboard("{Control>}z{/Control}");
    expect(await screen.findByText("Folder rename undone")).toBeInTheDocument();
    expect(undoFileActions).toHaveBeenCalledWith(["folder-rename"]);
    expect(useUIStore.getState().pinnedFolders).toContain(data.screenshots);
  });

  it("keeps rename failures in the dialog and ignores other app shortcuts there", async () => {
    vi.mocked(renameFolder).mockRejectedValueOnce({
      code: "moveFailed",
      message: "That name is already taken.",
    });
    const user = await folderMenu("Rename…");
    const field = await screen.findByRole("textbox", { name: "Folder name" });
    await user.clear(field);
    await user.type(field, "Taken{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent("That name is already taken.");
    await user.click(screen.getByRole("heading", { name: "Rename “Screenshots”" }));
    await user.keyboard("{Control>}12{/Control}");
    expect(useUIStore.getState().viewMode).toBe("folders");
    expect(useUIStore.getState().layout).toBe("grid");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(useUIStore.getState().currentFolder).toBe(data.pictures);
  });

  it("confirms folder Trash in an alert dialog with Cancel focused and sends only the folder after confirmation", async () => {
    const user = await folderMenu("Move to Trash…");
    const dialog = await screen.findByRole("alertdialog", {
      name: "Move “Screenshots” to Trash?",
    });
    expect(dialog).not.toHaveAccessibleDescription();
    await waitFor(() =>
      expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus(),
    );
    expect(trashFolder).not.toHaveBeenCalled();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(trashFolder).not.toHaveBeenCalled();
    fireEvent.contextMenu(screen.getByRole("button", { name: "Folder Screenshots" }));
    await user.click(await screen.findByRole("menuitem", { name: /^Move to Trash…/ }));
    const confirm = await screen.findByRole("alertdialog");
    await user.click(within(confirm).getByRole("button", { name: "Move to Trash" }));
    expect(
      await screen.findByText("Moved “Screenshots” and its contents to Trash"),
    ).toBeInTheDocument();
    expect(trashFolder).toHaveBeenCalledExactlyOnceWith(data.screenshots);
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(await screen.findByText("Folder restored")).toBeInTheDocument();
    expect(undoFileActions).toHaveBeenCalledWith(["folder-trash"]);
  });

  it("flattens immediately without a confirmation and offers Undo", async () => {
    const user = await folderMenu("Flatten folder");
    expect(await screen.findByText("Flattened “Screenshots”")).toBeInTheDocument();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(flattenFolder).toHaveBeenCalledExactlyOnceWith(data.screenshots);
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(await screen.findByText("Folder structure restored")).toBeInTheDocument();
    expect(undoFileActions).toHaveBeenCalledWith(["folder-flatten"]);
  });

  it("reports Rust's conflict refusal without opening a confirmation", async () => {
    vi.mocked(flattenFolder).mockRejectedValueOnce({
      code: "moveFailed",
      message: "A file or folder with that name already exists. Nothing was overwritten.",
    });
    await folderMenu("Flatten folder");
    expect(await screen.findByRole("alert")).toHaveTextContent("Nothing was overwritten");
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(flattenFolder).toHaveBeenCalledExactlyOnceWith(data.screenshots);
    expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument();
  });

  it("shows progress and disables repeat folder actions while flattening", async () => {
    let finish: ((result: FolderActionResult) => void) | undefined;
    vi.mocked(flattenFolder).mockImplementationOnce(
      () =>
        new Promise<FolderActionResult>((resolve) => {
          finish = resolve;
        }),
    );
    const user = await folderMenu("Flatten folder");
    expect(await screen.findByRole("status")).toHaveTextContent("Flattening “Screenshots”…");
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    fireEvent.contextMenu(screen.getByRole("button", { name: "Folder Screenshots" }));
    for (const name of ["Rename…", "Flatten folder", "Move to Trash…"]) {
      expect(await screen.findByRole("menuitem", { name: new RegExp(`^${name}`) })).toHaveAttribute(
        "aria-disabled",
        "true",
      );
    }
    await user.click(screen.getByRole("menuitem", { name: /^Flatten folder/ }));
    expect(flattenFolder).toHaveBeenCalledExactlyOnceWith(data.screenshots);
    await user.keyboard("{Escape}");
    await act(async () =>
      finish?.({ path: data.screenshots, token: "folder-flatten", warning: null, pathChanges: [] }),
    );
    expect(await screen.findByText("Flattened “Screenshots”")).toBeInTheDocument();
    fireEvent.contextMenu(screen.getByRole("button", { name: "Folder Screenshots" }));
    expect(await screen.findByRole("menuitem", { name: /^Flatten folder/ })).not.toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });

  it("keeps partial flattening undoable and surfaces the warning", async () => {
    vi.mocked(flattenFolder).mockResolvedValueOnce({
      path: data.screenshots,
      token: "partial-flatten",
      warning: "Only some items moved. Use Undo to put them back.",
      pathChanges: [],
    });
    const user = await folderMenu("Flatten folder");
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(await screen.findByRole("alert")).toHaveTextContent("Only some items moved");
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(await screen.findByText("Folder structure restored")).toBeInTheDocument();
    expect(undoFileActions).toHaveBeenCalledWith(["partial-flatten"]);
  });
});
