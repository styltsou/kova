import { screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  colorRank,
  colorSearch,
  searchNames,
  searchPhotos,
  searchStatus,
  cancelColorSearch,
} from "@/lib/bindings";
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

const beach = `${data.pictures}/beach.jpg`;
const shot = `${data.pictures}/Screenshots/shot.png`;
const img10 = `${data.pictures}/IMG_10.jpg`;

describe("colors in the command palette's Search tab (docs/interaction.md)", () => {
  beforeEach(() => {
    vi.mocked(searchStatus).mockImplementation(async () => searchData.status(false));
    vi.mocked(searchPhotos).mockImplementation(async (request: number, query: string) =>
      searchData.results(request, query),
    );
    vi.mocked(searchNames).mockReset();
    vi.mocked(searchNames).mockResolvedValue({ folders: [], files: [] });
    vi.mocked(colorSearch).mockClear();
    vi.mocked(colorRank).mockClear();
    vi.mocked(searchPhotos).mockClear();
  });

  async function openPalette() {
    const user = renderApp();
    await findHeading("Pictures");
    await user.keyboard("{Control>}k{/Control}");
    const dialog = await screen.findByRole("dialog", { name: "Search" });
    const field = within(dialog).getByRole("combobox");
    return { user, dialog, field };
  }

  const pills = (dialog: HTMLElement) =>
    within(dialog)
      .queryAllByRole("button", { name: /^Color / })
      .map((pill) => pill.textContent ?? "");

  it("a finished hex code becomes a pill and searches the open folder, without AI Search", async () => {
    const { user, dialog, field } = await openPalette();
    await user.type(field, "#c0392b");
    expect(pills(dialog)).toEqual([]);
    expect(colorSearch).not.toHaveBeenCalled();
    await user.type(field, " ");
    expect(pills(dialog)).toEqual(["#c0392b"]);
    expect(field).toHaveValue("");
    await within(dialog).findByRole("option", { name: "beach.jpg" });
    expect(colorSearch).toHaveBeenLastCalledWith(
      expect.any(Number),
      ["#c0392b"],
      data.pictures,
      24,
    );
    expect(
      within(dialog)
        .getAllByRole("option")
        .map((option) => option.getAttribute("aria-label")),
    ).toEqual(["beach.jpg", "IMG_10.jpg"]);
    // Colors alone need no AI Search: no setup row is offered for them.
    expect(within(dialog).queryByText("Set up AI Search")).not.toBeInTheDocument();
    // Colors alone look in the open folder only, and the list says so.
    expect(within(dialog).getByText("In Pictures and its subfolders")).toBeInTheDocument();
    expect(searchNames).not.toHaveBeenCalled();
  });

  it("Enter turns an unfinished code into a pill instead of opening a result", async () => {
    const { user, dialog, field } = await openPalette();
    await user.type(field, "#fa0{Enter}");
    expect(pills(dialog)).toEqual(["#ffaa00"]);
    expect(screen.getByRole("dialog", { name: "Search" })).toBeInTheDocument();
    await within(dialog).findByRole("option", { name: "beach.jpg" });
    // With the code a pill, Enter opens the highlighted photo as it does for any search.
    await user.keyboard("{Enter}");
    await screen.findByRole("dialog", { name: "Viewing beach.jpg" });
  });

  it("with words, the words find anywhere and order, and the colors filter them", async () => {
    vi.mocked(searchStatus).mockImplementation(async () => searchData.status(true));
    const { user, dialog, field } = await openPalette();
    await user.type(field, "sunny #c0392b ");
    await waitFor(() =>
      expect(colorRank).toHaveBeenLastCalledWith(
        expect.any(Number),
        [beach, shot, img10],
        ["#c0392b"],
      ),
    );
    expect(searchPhotos).toHaveBeenLastCalledWith(expect.any(Number), "sunny", null, 12);
    // The words' order, less what the colors left out (the mock drops the second); no heading
    // about the open folder.
    await within(dialog).findByRole("option", { name: "IMG_10.jpg" });
    expect(
      within(dialog)
        .getAllByRole("option")
        .map((option) => option.getAttribute("aria-label")),
    ).toEqual(["beach.jpg", "IMG_10.jpg"]);
    expect(within(dialog).queryByText(/subfolders/)).not.toBeInTheDocument();
    expect(colorSearch).not.toHaveBeenCalled();
  });

  it("Backspace turns the last pill back into text; the × on a selected pill removes it", async () => {
    const { user, dialog, field } = await openPalette();
    await user.type(field, "#c0392b #2f4f7f ");
    expect(pills(dialog)).toEqual(["#c0392b", "#2f4f7f"]);

    await user.keyboard("{Backspace}");
    expect(pills(dialog)).toEqual(["#c0392b"]);
    expect(field).toHaveValue("#2f4f7f");
    await user.keyboard(" ");
    expect(pills(dialog)).toEqual(["#c0392b", "#2f4f7f"]);

    // Selecting a pill opens its ×; pressing it removes the pill and returns to the words.
    await user.click(within(dialog).getByRole("button", { name: "Color #c0392b" }));
    await user.click(within(dialog).getByRole("button", { name: "Remove #c0392b" }));
    expect(pills(dialog)).toEqual(["#2f4f7f"]);
    await waitFor(() => expect(field).toHaveFocus());
    expect(colorSearch).toHaveBeenLastCalledWith(
      expect.any(Number),
      ["#2f4f7f"],
      data.pictures,
      24,
    );
  });

  it("in the results the arrows move between them and never reach the pills (T6b)", async () => {
    const { user, dialog, field } = await openPalette();
    await user.type(field, "#c0392b ");
    await within(dialog).findByRole("option", { name: "beach.jpg" });
    const current = () => within(dialog).getByRole("option", { selected: true });
    const pill = within(dialog).getByRole("button", { name: "Color #c0392b" });
    // In the words, Left at the start selects the pill; Down from it goes into the results.
    await user.keyboard("{ArrowLeft}");
    expect(pill).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    await waitFor(() => expect(field).toHaveFocus());
    await user.keyboard("{ArrowRight}");
    expect(current()).toHaveAccessibleName("IMG_10.jpg");
    await user.keyboard("{ArrowLeft}{ArrowLeft}");
    expect(current()).toHaveAccessibleName("beach.jpg");
    expect(field).toHaveFocus();
    // Up from the first row: back in the words, where Left selects the pill again.
    await user.keyboard("{ArrowUp}{ArrowLeft}");
    expect(pill).toHaveFocus();
  });

  it("the pills belong to the Search tab, and closing the palette cancels the color search", async () => {
    const { user, dialog, field } = await openPalette();
    await user.type(field, "#c0392b ");
    await within(dialog).findByRole("option", { name: "beach.jpg" });
    await user.keyboard("{Tab}");
    const actions = await screen.findByRole("dialog", { name: "Actions" });
    expect(within(actions).queryByRole("button", { name: /^Color / })).not.toBeInTheDocument();
    expect(within(actions).getByRole("combobox")).toHaveFocus();
    await user.keyboard("{Tab}");
    const search = await screen.findByRole("dialog", { name: "Search" });
    expect(pills(search)).toEqual(["#c0392b"]);

    vi.mocked(cancelColorSearch).mockClear();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(cancelColorSearch).toHaveBeenCalled();
  });

  it("says when colors are still being read and when no photo has them", async () => {
    vi.mocked(colorSearch).mockImplementationOnce(async (request: number, colors: string[]) =>
      searchData.colorResults(request, colors, [], 3),
    );
    const { user, dialog, field } = await openPalette();
    await user.type(field, "#c0392b ");
    expect(await within(dialog).findByText(/still reading the colors of 3 photos/)).toBeVisible();
    await user.type(field, "#2f4f7f ");
    await within(dialog).findByRole("option", { name: "beach.jpg" });
    expect(within(dialog).queryByText(/still reading/)).not.toBeInTheDocument();

    vi.mocked(colorSearch).mockImplementationOnce(async (request: number, colors: string[]) =>
      searchData.colorResults(request, colors, []),
    );
    await user.type(field, "#111111 ");
    expect(await within(dialog).findByText("No photo here has these colors.")).toBeVisible();
  });
});
