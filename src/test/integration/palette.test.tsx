import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";

import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  createFolder,
  renameFolder,
  renameMedia,
  trashFolder,
  listFolder,
  searchPhotos,
  searchNames,
  searchStatus,
  trashImages,
  undoFileActions,
} from "@/lib/bindings";

import { useFolderActionStore } from "@/features/folders/folder-action-store";

import { useSearchStore } from "@/features/search/search-store";
import { useUIStore } from "@/stores/ui-store";
import { FolderActionResult } from "@/types/gallery";
import { data, searchData } from "@/test/app-data";
import { findHeading, renderApp } from "@/test/app-harness";
import { holdMeaningPause } from "@/test/meaning-pause";

vi.mock("@/lib/bindings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/bindings")>();
  const { bindingsMock } = await import("@/test/app-data");
  return { ...actual, ...bindingsMock() };
});

vi.mock("@/lib/tauri/dialog", () => ({
  chooseFolder: vi.fn(async () => null),
}));

describe("command palette (docs/interaction.md)", () => {
  let meaningPause: () => Promise<void> = async () => undefined;

  beforeEach(() => {
    meaningPause = holdMeaningPause();
    vi.mocked(searchStatus).mockImplementation(async () => searchData.status(true));
    vi.mocked(searchPhotos).mockImplementation(async (request: number, query: string) =>
      searchData.results(request, query),
    );
    vi.mocked(searchPhotos).mockClear();
    vi.mocked(searchNames).mockReset();
    vi.mocked(searchNames).mockResolvedValue({ folders: [], files: [] });
    vi.mocked(trashImages).mockClear();
    vi.mocked(createFolder).mockClear();
    vi.mocked(renameFolder).mockClear();
    vi.mocked(renameMedia).mockClear();
    vi.mocked(trashFolder).mockClear();
  });

  async function openPalette() {
    const user = renderApp();
    await findHeading("Pictures");
    await user.keyboard("{Control>}k{/Control}");
    const dialog = await screen.findByRole("dialog", { name: "Search" });
    return { user, dialog };
  }

  it("Ctrl+K and Ctrl+P open and close it", async () => {
    const { user } = await openPalette();
    await user.keyboard("{Control>}k{/Control}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await user.keyboard("{Control>}p{/Control}");
    await screen.findByRole("dialog", { name: "Search" });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("Tab switches to actions and Backspace on an empty field returns", async () => {
    const { user } = await openPalette();
    await user.keyboard("{Tab}");
    const actions = await screen.findByRole("dialog", { name: "Actions" });
    expect(within(actions).getByRole("option", { name: /New folder/ })).toBeInTheDocument();
    expect(within(actions).getByRole("option", { name: /Rename folder/ })).toBeInTheDocument();
    expect(within(actions).queryByRole("option", { name: /^Paste/ })).toBeNull();
    // Refresh is F5 only; it has no palette or menu entry (2026-12-11).
    expect(within(actions).queryByRole("option", { name: /^Refresh/ })).toBeNull();
    expect(within(actions).queryByRole("option", { name: /Rotate right/ })).not.toBeInTheDocument();
    await user.keyboard("{Backspace}");
    await screen.findByRole("dialog", { name: "Search" });
  });

  it("finds folders by name and opens the highlighted one", async () => {
    const { user } = await openPalette();
    await user.keyboard("screen");
    await screen.findByRole("option", { name: "Folder Screenshots" });
    await user.keyboard("{Enter}");
    await findHeading("Screenshots");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("Alt+Enter opens a folder's own actions beside it", async () => {
    const { user, dialog } = await openPalette();
    expect(within(dialog).getByText("for options")).toBeInTheDocument();
    await user.keyboard("screen");
    await screen.findByRole("option", { name: "Folder Screenshots" });
    await user.keyboard("{Alt>}{Enter}{/Alt}");
    const menu = await screen.findByRole("listbox", { name: "Screenshots" });
    expect(
      within(menu)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["Rename1", "Flatten folder2", "Copy path3", "Show in Files4", "Move to Trash5"]);
    await user.keyboard("{Enter}");
    expect(
      await within(menu).findByRole("group", { name: "Rename “Screenshots”" }),
    ).toBeInTheDocument();
    expect(dialog).toHaveAccessibleName("Search");
    expect(within(menu).getByRole("option", { name: "Flatten folder2" })).toBeInTheDocument();
    expect(within(dialog).getByRole("combobox")).toHaveValue("screen");
    expect(within(dialog).getByRole("textbox", { name: "Folder name" })).toHaveFocus();
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    await user.keyboard("{Escape}");
    expect(within(menu).getByRole("option", { name: "Rename1" })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(dialog).toHaveAccessibleName("Search");
    expect(within(dialog).getByRole("combobox")).toHaveValue("screen");
    expect(within(dialog).getByRole("option", { selected: true })).toHaveAccessibleName(
      "Folder Screenshots",
    );
  });

  it("creates a folder in place with its initial name selected", async () => {
    const { user, dialog } = await openPalette();
    await user.keyboard("{Tab}");
    const queryField = within(dialog).getByRole("combobox");
    const otherRow = within(dialog).getByRole("option", { name: /Open folder/ });
    const footer = within(dialog).getByText("to search");
    await user.click(within(dialog).getByRole("option", { name: /New folder/ }));
    expect(await within(dialog).findByRole("group", { name: "New folder" })).toBeInTheDocument();
    expect(dialog).toHaveAccessibleName("Actions");
    expect(queryField).toHaveValue("");
    expect(within(dialog).getByRole("combobox")).toBe(queryField);
    expect(within(dialog).getByRole("option", { name: /Open folder/ })).toBe(otherRow);
    expect(footer).toBeInTheDocument();
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    const field = within(dialog).getByRole<HTMLInputElement>("textbox", { name: "Folder name" });
    expect(field).toHaveFocus();
    expect(field.value.slice(field.selectionStart ?? 0, field.selectionEnd ?? 0)).toBe(
      "New folder",
    );
    await user.keyboard("References");
    expect(queryField).toHaveValue("");
    expect(otherRow).toBeInTheDocument();
    expect(footer).toBeInTheDocument();
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(createFolder).toHaveBeenCalledExactlyOnceWith(data.pictures, "References"),
    );
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    expect(await screen.findByText("Created “References”")).toBeInTheDocument();
  });

  it("Escape and Cancel return to the command and query without changing files", async () => {
    const { user, dialog } = await openPalette();
    await user.keyboard("{Tab}new folder{Enter}");
    await screen.findByRole("textbox", { name: "Folder name" });
    await user.keyboard("{Tab}");
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus();
    await user.keyboard("{Tab}");
    expect(within(dialog).getByRole("button", { name: "Create folder" })).toHaveFocus();
    expect(dialog).toHaveAccessibleName("Actions");
    await user.keyboard("{Escape}");
    expect(dialog).toHaveAccessibleName("Actions");
    const field = within(dialog).getByRole("combobox");
    expect(field).toHaveValue("new folder");
    expect(field).toHaveFocus();
    expect(within(dialog).getByRole("option", { selected: true })).toHaveTextContent("New folder");
    await user.keyboard("{Enter}");
    await user.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(within(dialog).getByRole("combobox")).toHaveValue("new folder");
    expect(createFolder).not.toHaveBeenCalled();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
  });

  it("keeps the query field usable while a row is being edited", async () => {
    const { user, dialog } = await openPalette();
    await user.keyboard("{Tab}");
    const queryField = within(dialog).getByRole("combobox");
    await user.click(within(dialog).getByRole("option", { name: /New folder/ }));
    expect(within(dialog).getByRole("textbox", { name: "Folder name" })).toHaveFocus();
    await user.click(queryField);
    await user.type(queryField, "settings");
    expect(within(dialog).getByRole("combobox")).toBe(queryField);
    expect(queryField).toHaveValue("settings");
    expect(within(dialog).queryByRole("textbox", { name: "Folder name" })).toBeNull();
    expect(within(dialog).getByRole("option", { name: /Settings/ })).toBeInTheDocument();
    expect(createFolder).not.toHaveBeenCalled();
  });

  it("renames the current folder inside the palette", async () => {
    const { user, dialog } = await openPalette();
    await user.keyboard("{Tab}rename folder{Enter}");
    expect(
      await within(dialog).findByRole("group", { name: "Rename “Pictures”" }),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole("combobox")).toHaveValue("rename folder");
    await user.keyboard("Photos{Enter}");
    await waitFor(() =>
      expect(renameFolder).toHaveBeenCalledExactlyOnceWith(data.pictures, "Photos"),
    );
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    expect(useUIStore.getState().currentFolder).toBe("/home/user/Photos");
  });

  it("renames a result's photo stem in place, keeping validation, errors and retry", async () => {
    vi.mocked(renameMedia).mockRejectedValueOnce({
      code: "moveFailed",
      message: "That name is already taken.",
    });
    const { user, dialog } = await openPalette();
    await user.keyboard("zzzz");
    await meaningPause();
    await within(dialog).findByRole("option", { name: "beach.jpg" });
    await user.keyboard("{Alt>}{Enter}{/Alt}1");
    expect(
      await within(dialog).findByRole("group", { name: "Rename “beach.jpg”" }),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole("combobox")).toHaveValue("zzzz");
    expect(within(dialog).getByRole("option", { name: "shot.png" })).toBeInTheDocument();
    const field = within(dialog).getByRole<HTMLInputElement>("textbox", { name: "Name" });
    expect(field).toHaveValue("beach");
    expect(within(dialog).getByRole("button", { name: "Rename" })).toBeDisabled();
    await user.clear(field);
    await user.type(field, "../bad{Enter}");
    expect(renameMedia).not.toHaveBeenCalled();
    await user.clear(field);
    await user.type(field, "Sunset{Enter}");
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "That name is already taken.",
    );
    expect(field).toHaveValue("Sunset");
    await waitFor(() => expect(field).toHaveFocus());
    await user.keyboard("{Enter}");
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    expect(renameMedia).toHaveBeenCalledTimes(2);
    expect(renameMedia).toHaveBeenLastCalledWith(`${data.pictures}/beach.jpg`, "Sunset");
    expect(await screen.findByRole("button", { name: "Undo" })).toBeInTheDocument();
  });

  it("runs a naming step once and prevents dismissal while it is pending", async () => {
    let finish = (_result: FolderActionResult) => {};
    vi.mocked(createFolder).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const { user, dialog } = await openPalette();
    await user.keyboard("{Tab}new folder{Enter}");
    const field = await screen.findByRole("textbox", { name: "Folder name" });
    fireEvent.keyDown(field, { key: "Enter", repeat: true });
    expect(createFolder).not.toHaveBeenCalled();
    fireEvent.keyDown(field, { key: "Enter", isComposing: true });
    expect(createFolder).not.toHaveBeenCalled();
    await user.keyboard("References{Enter}");
    expect(createFolder).toHaveBeenCalledTimes(1);
    const submit = within(dialog).getByRole("button", { name: "Create folder" });
    expect(submit).toBeDisabled();
    fireEvent.submit(submit.closest("form")!);
    await user.keyboard("{Escape}{Control>}k{/Control}");
    expect(dialog).toBeInTheDocument();
    expect(createFolder).toHaveBeenCalledTimes(1);
    await act(async () =>
      finish({ path: `${data.pictures}/References`, token: null, warning: null, pathChanges: [] }),
    );
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
  });

  it("right-click on a photo opens its actions, and a number runs one", async () => {
    const { user, dialog } = await openPalette();
    await user.keyboard("zzzz");
    await meaningPause();
    const beach = await within(dialog).findByRole("option", { name: "beach.jpg" });
    await user.pointer({ keys: "[MouseRight]", target: beach });
    const menu = await screen.findByRole("listbox", { name: "beach.jpg" });
    expect(within(menu).getAllByRole("option")).toHaveLength(6);
    await user.keyboard("6");
    await waitFor(() =>
      expect(trashImages).toHaveBeenCalledWith([expect.stringMatching(/beach\.jpg$/)]),
    );
    expect(screen.queryByRole("dialog", { name: "Search" })).not.toBeInTheDocument();
  });

  it("offers Alt+Enter only on the Search tab", async () => {
    const { user, dialog } = await openPalette();
    await user.keyboard("{Tab}");
    await screen.findByRole("dialog", { name: "Actions" });
    expect(within(dialog).queryByText("for options")).toBeNull();
    expect(within(dialog).queryByText("to navigate")).toBeNull();
  });

  it("searches photos in every searchable folder after a pause, and opens one", async () => {
    const { user, dialog } = await openPalette();
    await user.keyboard("zzzz");
    expect(searchPhotos).not.toHaveBeenCalled();
    await meaningPause();
    await within(dialog).findByRole("option", { name: "beach.jpg" });
    expect(searchPhotos).toHaveBeenCalledTimes(1);
    expect(searchPhotos).toHaveBeenCalledWith(expect.any(Number), "zzzz", null, 12);
    await user.keyboard("{Enter}");
    await screen.findByRole("dialog", { name: "Viewing beach.jpg" });
  });

  it("shows recently opened photos: where a visit started and ended, not what was stepped past", async () => {
    const user = renderApp();
    await findHeading("Pictures");
    await user.click(await screen.findByRole("button", { name: /^beach\.jpg/ }));
    await screen.findByRole("dialog", { name: "Viewing beach.jpg" });
    await user.keyboard("{ArrowRight}{ArrowRight}");
    const last = useUIStore.getState().viewerPath?.split("/").pop() ?? "";
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    await user.keyboard("{Control>}k{/Control}");
    const dialog = await screen.findByRole("dialog", { name: "Search" });
    expect(within(dialog).getByText("Recent photos")).toBeInTheDocument();
    const names = within(dialog)
      .getAllByRole("option")
      .map((option) => option.getAttribute("aria-label") ?? "")
      .filter((name) => !name.startsWith("Folder "));
    expect(names).toEqual([last, "beach.jpg"]);

    await user.click(within(dialog).getByRole("option", { name: "beach.jpg" }));
    await screen.findByRole("dialog", { name: "Viewing beach.jpg" });
  });

  it("moves through folders and photos as a grid", async () => {
    const { user, dialog } = await openPalette();
    await user.keyboard("zzzz");
    await meaningPause();
    await within(dialog).findByRole("option", { name: "beach.jpg" });
    const current = () => within(dialog).getByRole("option", { selected: true });
    expect(current()).toHaveAccessibleName("beach.jpg");
    // In the words, Right moves the text cursor, not the highlight (T6b).
    await user.keyboard("{ArrowRight}");
    expect(current()).toHaveAccessibleName("beach.jpg");
    // Down goes into the results; there every arrow moves between them.
    await user.keyboard("{ArrowDown}{ArrowRight}");
    expect(current()).toHaveAccessibleName("shot.png");
    // Left stops at the first result; Up from the first row goes back to the words.
    await user.keyboard("{ArrowLeft}{ArrowLeft}");
    expect(current()).toHaveAccessibleName("beach.jpg");
    await user.keyboard("{ArrowUp}{ArrowRight}");
    expect(current()).toHaveAccessibleName("beach.jpg");
  });

  it("drops a photo moved to the Trash from the recent photos", async () => {
    const user = renderApp();
    await findHeading("Pictures");
    await user.click(await screen.findByRole("button", { name: /^beach\.jpg/ }));
    await screen.findByRole("dialog", { name: "Viewing beach.jpg" });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(useUIStore.getState().recentPhotos.map((photo) => photo.name)).toEqual(["beach.jpg"]);

    await user.keyboard("{Control>}");
    await user.click(screen.getByRole("button", { name: /^beach\.jpg/ }));
    await user.keyboard("{/Control}{Delete}");
    await waitFor(() => expect(useUIStore.getState().recentPhotos).toEqual([]));
  });

  it("offers the selection's actions, and Move to Trash uses the usual pipeline", async () => {
    const user = renderApp();
    await findHeading("Pictures");
    await user.keyboard("{Control>}");
    await user.click(await screen.findByRole("button", { name: /^beach\.jpg/ }));
    await user.keyboard("k{/Control}{Tab}");
    const selection = await screen.findByRole("group", { name: /^Selection/ });
    const folder = screen.getByRole("group", { name: /^This folder/ });
    expect(within(folder).getByRole("option", { name: /^Move to Trash/ })).toBeInTheDocument();
    await user.click(within(selection).getByRole("option", { name: /^Move to Trash/ }));
    await waitFor(() => expect(trashImages).toHaveBeenCalledWith([`${data.pictures}/beach.jpg`]));
    expect(trashFolder).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("lists strong name matches first, then close photos by meaning, without repeats", async () => {
    vi.mocked(searchNames).mockResolvedValue({
      folders: [],
      files: [
        {
          path: `${data.pictures}/IMG_10.jpg`,
          name: "IMG_10.jpg",
          size: 100,
          modifiedAtMs: 1_000,
          kind: "jpeg",
          strong: true,
        },
      ],
    });
    const { user, dialog } = await openPalette();
    await user.keyboard("img");
    await meaningPause();

    const beach = await within(dialog).findByRole("option", { name: "beach.jpg" });
    // One list, without a heading.
    expect(within(dialog).queryByText("Photos")).toBeNull();
    const options = within(beach.closest<HTMLElement>("[cmdk-group]") ?? beach)
      .getAllByRole("option")
      .map((option) => option.getAttribute("aria-label"));
    // IMG_10.jpg also came back by meaning; it is listed once, first, for its name.
    expect(options).toEqual(["IMG_10.jpg", "beach.jpg", "shot.png"]);
    expect(searchNames).toHaveBeenCalledWith("img", null, 24);
  });

  it("shows no photos below the close-match floor, and invites a better description", async () => {
    vi.mocked(searchPhotos).mockImplementation(async (request: number, query: string) => {
      const results = searchData.results(request, query);
      return { ...results, hits: results.hits.map((hit) => ({ ...hit, close: false })) };
    });
    const { user, dialog } = await openPalette();
    await user.keyboard("zzzz");
    await meaningPause();
    // The same empty state as the folder search: its title, its line and the still.
    expect(await within(dialog).findByText("No results available")).toBeInTheDocument();
    expect(within(dialog).getByText("sunset over the sea")).toBeInTheDocument();
    expect(
      within(dialog).getByText(/Try part of a file name, or describe the photo/),
    ).toBeInTheDocument();
    expect(within(dialog).queryByRole("option", { name: "beach.jpg" })).toBeNull();
    expect(within(dialog).queryByText(/Loose matches/)).toBeNull();
  });

  it("offers Move to Trash for a selection of folders only", async () => {
    vi.mocked(trashFolder).mockClear();
    const user = renderApp();
    await findHeading("Pictures");
    await user.keyboard("{Control>}");
    await user.click(await screen.findByRole("button", { name: "Folder Screenshots" }));
    await user.keyboard("k{/Control}{Tab}");

    const palette = await screen.findByRole("dialog");
    expect(within(palette).getByText("Screenshots")).toBeInTheDocument();
    // Photo commands need a photo.
    expect(within(palette).queryByRole("option", { name: /Rotate right/ })).toBeNull();
    await user.click(
      within(within(palette).getByRole("group", { name: /^Selection/ })).getByRole("option", {
        name: /^Move to Trash/,
      }),
    );

    const confirm = await within(palette).findByRole("group", {
      name: "Move “Screenshots” to Trash?",
    });
    expect(within(palette).getByRole("combobox")).toHaveValue("");
    expect(within(palette).getByRole("option", { name: /New folder/ })).toBeInTheDocument();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(within(confirm).getByRole("button", { name: "Cancel" })).toHaveFocus();
    expect(trashFolder).not.toHaveBeenCalled();
    await user.click(within(confirm).getByRole("button", { name: "Cancel" }));
    expect(palette).toHaveAccessibleName("Actions");
    await user.click(
      within(within(palette).getByRole("group", { name: /^Selection/ })).getByRole("option", {
        name: /^Move to Trash/,
      }),
    );
    await user.click(within(palette).getByRole("button", { name: "Move to Trash" }));
    await waitFor(() => expect(trashFolder).toHaveBeenCalledWith(data.screenshots));
    expect(trashImages).not.toHaveBeenCalled();
  });

  it("confirms folder Trash from a result's options inside the same palette", async () => {
    const { user, dialog } = await openPalette();
    await user.keyboard("screen");
    await screen.findByRole("option", { name: "Folder Screenshots" });
    await user.keyboard("{Alt>}{Enter}{/Alt}5");
    expect(
      await within(dialog).findByRole("group", { name: "Move “Screenshots” to Trash?" }),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole("combobox")).toHaveValue("screen");
    expect(within(dialog).getByRole("option", { name: "Rename1" })).toBeInTheDocument();
    expect(trashFolder).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Move to Trash" }));
    await waitFor(() => expect(trashFolder).toHaveBeenCalledExactlyOnceWith(data.screenshots));
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    expect(await screen.findByRole("button", { name: "Undo" })).toBeInTheDocument();
  });

  async function openCurrentFolderActions(search = false) {
    useUIStore.setState({
      currentFolder: data.screenshots,
      restoreFolder: data.screenshots,
      history: [data.pictures, data.screenshots],
      historyIndex: 1,
    });
    const user = renderApp();
    await findHeading("Screenshots");
    if (search) act(() => useSearchStore.getState().enter(data.screenshots));
    await user.keyboard("{Control>}k{/Control}{Tab}");
    const dialog = await screen.findByRole("dialog", { name: "Actions" });
    return { user, dialog };
  }

  it("confirms the current folder in its row, then opens the parent and offers Undo", async () => {
    vi.mocked(undoFileActions).mockClear();
    let finish = (_result: FolderActionResult) => {};
    vi.mocked(trashFolder).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const { user, dialog } = await openCurrentFolderActions(true);
    await user.click(within(dialog).getByRole("option", { name: /^Move to Trash/ }));
    const confirmation = within(dialog).getByRole("group", {
      name: "Move “Screenshots” to Trash?",
    });
    expect(within(confirmation).getByText("Move to Trash")).toBeVisible();
    expect(within(confirmation).queryByText("Move “Screenshots” to Trash?")).toBeNull();
    expect(within(confirmation).getByRole("button", { name: "Cancel" })).toHaveFocus();
    expect(within(dialog).getByRole("option", { name: /New folder/ })).toBeInTheDocument();
    expect(trashFolder).not.toHaveBeenCalled();
    expect(useUIStore.getState().currentFolder).toBe(data.screenshots);
    await user.click(within(confirmation).getByRole("button", { name: "Move to Trash" }));
    expect(trashFolder).toHaveBeenCalledExactlyOnceWith(data.screenshots);
    expect(trashImages).not.toHaveBeenCalled();
    expect(useUIStore.getState().currentFolder).toBe(data.screenshots);
    expect(dialog).toBeInTheDocument();
    await act(async () =>
      finish({ path: data.screenshots, token: "folder-trash", warning: null, pathChanges: [] }),
    );
    await findHeading("Pictures");
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    expect(useUIStore.getState().restoreFolder).toBe(data.pictures);
    expect(useUIStore.getState().history).not.toContain(data.screenshots);
    expect(useSearchStore.getState().active).toBe(false);
    await user.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(undoFileActions).toHaveBeenCalledWith(["folder-trash"]));
    expect(await screen.findByText("Folder restored")).toBeInTheDocument();
    expect(useUIStore.getState().currentFolder).toBe(data.pictures);
  });

  it("keeps the current folder on Cancel or Escape from its Trash confirmation", async () => {
    const { user, dialog } = await openCurrentFolderActions();
    await user.click(within(dialog).getByRole("option", { name: /^Move to Trash/ }));
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(within(dialog).getByRole("option", { name: /^Move to Trash/ })).toBeInTheDocument();
    await user.keyboard("{Enter}{Escape}");
    expect(within(dialog).getByRole("option", { name: /^Move to Trash/ })).toBeInTheDocument();
    expect(trashFolder).not.toHaveBeenCalled();
    expect(useUIStore.getState().currentFolder).toBe(data.screenshots);
  });

  it("keeps a failed current-folder move in the row without navigating", async () => {
    vi.mocked(trashFolder).mockRejectedValueOnce({
      code: "trashFailed",
      message: "The folder could not be moved.",
    });
    const { user, dialog } = await openCurrentFolderActions();
    await user.click(within(dialog).getByRole("option", { name: /^Move to Trash/ }));
    await user.click(within(dialog).getByRole("button", { name: "Move to Trash" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "The folder could not be moved.",
    );
    expect(useUIStore.getState().currentFolder).toBe(data.screenshots);
    expect(useUIStore.getState().restoreFolder).toBe(data.screenshots);
    expect(within(dialog).getByRole("button", { name: "Move to Trash" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("does not offer to trash the filesystem root", async () => {
    useUIStore.setState({ currentFolder: "/", history: ["/"], historyIndex: 0 });
    vi.mocked(listFolder).mockResolvedValueOnce({ path: "/", folders: [], images: [] });
    const user = renderApp();
    await screen.findByRole("heading", { level: 1, name: "/" });
    await user.keyboard("{Control>}k{/Control}{Tab}");
    const dialog = await screen.findByRole("dialog", { name: "Actions" });
    expect(within(dialog).queryByRole("option", { name: /^Move to Trash/ })).toBeNull();
  });

  it.each([data.screenshots, data.pictures, `${data.screenshots}/Trip`])(
    "withholds current-folder Trash while a related folder is being flattened: %s",
    async (path) => {
      useFolderActionStore.setState({ flatteningPaths: [path] });
      const { dialog } = await openCurrentFolderActions();
      expect(within(dialog).queryByRole("option", { name: /^Move to Trash/ })).toBeNull();
      act(() => useFolderActionStore.setState({ flatteningPaths: [] }));
      expect(within(dialog).getByRole("option", { name: /^Move to Trash/ })).toBeInTheDocument();
    },
  );

  it("confirms a mixed selection in place and keeps one Undo for the whole selection", async () => {
    vi.mocked(undoFileActions).mockClear();
    const user = renderApp();
    await findHeading("Pictures");
    await user.keyboard("{Control>}ak{/Control}{Tab}");
    const dialog = await screen.findByRole("dialog", { name: "Actions" });
    await user.click(
      within(within(dialog).getByRole("group", { name: /^Selection/ })).getByRole("option", {
        name: /^Move to Trash/,
      }),
    );
    expect(
      within(dialog).getByRole("group", { name: "Move 3 photos and 1 folder to Trash?" }),
    ).toBeInTheDocument();
    expect(dialog).toHaveAccessibleName("Actions");
    expect(trashImages).not.toHaveBeenCalled();
    expect(trashFolder).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Move to Trash" }));
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    expect(trashImages).toHaveBeenCalledWith([
      `${data.pictures}/beach.jpg`,
      `${data.pictures}/IMG_2.jpg`,
      `${data.pictures}/IMG_10.jpg`,
    ]);
    expect(trashFolder).toHaveBeenCalledWith(data.screenshots);
    await user.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() =>
      expect(undoFileActions).toHaveBeenCalledWith([
        `tok:${data.pictures}/beach.jpg`,
        `tok:${data.pictures}/IMG_2.jpg`,
        `tok:${data.pictures}/IMG_10.jpg`,
        "folder-trash",
      ]),
    );
  });

  it("keeps the confirmation threshold for 20 photos inside the palette", async () => {
    useUIStore.setState({ currentFolder: data.many, history: [data.many], historyIndex: 0 });
    const user = renderApp();
    await findHeading("Many");
    await screen.findAllByRole("button", { name: /^photo-/ });
    const photos = Array.from({ length: 20 }, (_, index) => `${data.many}/photo-${index}.jpg`);
    act(() => useUIStore.setState({ selectedPaths: photos }));
    await user.keyboard("{Control>}k{/Control}{Tab}");
    const dialog = await screen.findByRole("dialog", { name: "Actions" });
    await user.click(
      within(within(dialog).getByRole("group", { name: /^Selection/ })).getByRole("option", {
        name: /^Move to Trash/,
      }),
    );
    expect(
      within(dialog).getByRole("group", { name: "Move 20 photos to Trash?" }),
    ).toBeInTheDocument();
    expect(trashImages).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Move to Trash" }));
    await waitFor(() => expect(trashImages).toHaveBeenCalledExactlyOnceWith(photos));
    expect(trashFolder).not.toHaveBeenCalled();
  });

  it("Search in folder leaves the keyboard in the search field", async () => {
    const { user } = await openPalette();
    await user.keyboard("{Tab}search in");
    expect(screen.getByRole("option", { name: /^Search in folder/ })).toBeInTheDocument();
    await user.keyboard("{Enter}");
    const field = await screen.findByRole("searchbox", { name: "Search photos" });
    await waitFor(() => expect(field).toHaveFocus());
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(field).toHaveFocus();
  });

  /** Opens a picker from the Actions tab by typing its name. */
  async function openPicker(user: ReturnType<typeof renderApp>, typed: string, name: string) {
    await user.keyboard(`{Tab}${typed}`);
    await user.keyboard("{Enter}");
    return screen.findByRole("listbox", { name });
  }

  it("picks the theme from a popover beside its row", async () => {
    const { user } = await openPalette();
    const list = await openPicker(user, "dark", "Change theme");
    // The palette stays open behind it, on the Actions tab.
    expect(screen.getByRole("dialog", { name: "Actions" })).toBeInTheDocument();
    await user.click(within(list).getByRole("option", { name: /^Dark/ }));
    expect(useUIStore.getState().theme).toBe("dark");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("previews the highlighted theme; Escape closes the popover and puts it back", async () => {
    useUIStore.setState({ theme: "light" });
    const { user } = await openPalette();
    const root = document.documentElement;
    const list = await openPicker(user, "dark", "Change theme");
    // It opens on the current theme, so nothing changes yet.
    expect(within(list).getByRole("option", { selected: true })).toHaveTextContent("Light");
    expect(root).not.toHaveClass("dark");

    await user.keyboard("{ArrowDown}");
    expect(root).toHaveClass("dark");
    expect(useUIStore.getState().theme).toBe("light");

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox", { name: "Change theme" })).toBeNull();
    expect(screen.getByRole("dialog", { name: "Actions" })).toBeInTheDocument();
    expect(root).not.toHaveClass("dark");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(useUIStore.getState().theme).toBe("light");
  });

  it("keeps the previewed theme on Enter; Backspace or Left drops it", async () => {
    useUIStore.setState({ theme: "light" });
    const { user } = await openPalette();
    const root = document.documentElement;
    await openPicker(user, "dark", "Change theme");
    await user.keyboard("{ArrowDown}");
    expect(root).toHaveClass("dark");
    await user.keyboard("{Backspace}");
    expect(screen.queryByRole("listbox", { name: "Change theme" })).toBeNull();
    expect(root).not.toHaveClass("dark");

    await user.keyboard("{Enter}");
    await screen.findByRole("listbox", { name: "Change theme" });
    await user.keyboard("{ArrowDown}{ArrowLeft}");
    expect(screen.queryByRole("listbox", { name: "Change theme" })).toBeNull();
    expect(root).not.toHaveClass("dark");

    await user.keyboard("{Enter}");
    await screen.findByRole("listbox", { name: "Change theme" });
    await user.keyboard("{ArrowDown}{Enter}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(useUIStore.getState().theme).toBe("dark");
    expect(root).toHaveClass("dark");
  });

  it("chooses by number, and typing moves the highlight without filtering or touching the field", async () => {
    useUIStore.setState({ theme: "light" });
    const { user } = await openPalette();
    const list = await openPicker(user, "change theme", "Change theme");
    const field = screen.getByRole("combobox");
    await user.keyboard("sys");
    expect(field).toHaveValue("change theme");
    expect(within(list).getAllByRole("option")).toHaveLength(3);
    expect(within(list).getByRole("option", { selected: true })).toHaveTextContent("System");
    // No match keeps the highlight where it was, and every row stays.
    await user.keyboard("q");
    expect(within(list).getAllByRole("option")).toHaveLength(3);
    expect(within(list).getByRole("option", { selected: true })).toHaveTextContent("System");

    await user.keyboard("2");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(useUIStore.getState().theme).toBe("dark");
  });

  it("opens the theme popover on the current theme, not the first row", async () => {
    useUIStore.setState({ theme: "dark" });
    const { user } = await openPalette();
    const list = await openPicker(user, "change theme", "Change theme");
    expect(within(list).getByRole("option", { selected: true })).toHaveTextContent("Dark");
    expect(document.documentElement).toHaveClass("dark");
  });

  it("opens the sort popover on the current sort", async () => {
    const { user } = await openPalette();
    const { SORT_OPTIONS } = await import("@/lib/sort");
    const last = SORT_OPTIONS[SORT_OPTIONS.length - 1]!;
    act(() => useUIStore.getState().setSortKey(last.value));
    const list = await openPicker(user, "sort by", "Sort by");
    expect(within(list).getByRole("option", { selected: true })).toHaveTextContent(last.label);
  });

  it("keeps the viewer's keys to itself while open over a photo", async () => {
    const user = renderApp();
    await findHeading("Pictures");
    await user.click(await screen.findByRole("button", { name: /^beach\.jpg/ }));
    await screen.findByRole("dialog", { name: "Viewing beach.jpg" });
    await user.keyboard("{Control>}k{/Control}");
    await screen.findByRole("dialog", { name: "Search" });
    await user.keyboard("{Delete}{Escape}");
    expect(trashImages).not.toHaveBeenCalled();
    await screen.findByRole("dialog", { name: "Viewing beach.jpg" });
  });
});
