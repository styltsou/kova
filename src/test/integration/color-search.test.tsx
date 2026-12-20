import { act, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  trashImages,
  cancelColorSearch,
  colorRank,
  colorSearch,
  searchNames,
  searchPhotos,
  searchStatus,
} from "@/lib/bindings";
import { useSearchStore } from "@/features/search/search-store";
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

/** The result tiles' names, in grid order. */
function resultNames(): string[] {
  return screen
    .getAllByRole("button")
    .map((button) => button.getAttribute("aria-label")?.split(",")[0] ?? "")
    .filter((label) => /^(beach\.jpg|shot\.png|IMG_10\.jpg)$/.test(label));
}

function pills(): string[] {
  const list = screen.queryByRole("list", { name: "Colors" });
  if (!list) return [];
  return within(list)
    .getAllByRole("button", { name: /^Color / })
    .map((pill) => pill.textContent ?? "");
}

describe("color search in the search field (docs/interaction.md, AI Search)", () => {
  beforeEach(() => {
    vi.mocked(searchStatus).mockImplementation(async () => searchData.status(false));
    vi.mocked(searchPhotos).mockImplementation(async (request: number, query: string) =>
      searchData.results(request, query),
    );
    vi.mocked(searchNames).mockImplementation(async () => ({ folders: [], files: [] }));
  });

  async function openField() {
    const user = renderApp();
    await findHeading("Pictures");
    await user.keyboard("{Control>}f{/Control}");
    const field = await screen.findByRole("searchbox", { name: "Search photos" });
    await waitFor(() => expect(field).toHaveFocus());
    return { user, field };
  }

  it("a finished hex code becomes a pill and searches the folder without AI Search", async () => {
    const { user, field } = await openField();
    // While it is typed it stays text: #fa0 is on its way to #fa0c3e.
    await user.type(field, "#fa0");
    expect(pills()).toEqual([]);
    expect(colorSearch).not.toHaveBeenCalled();
    await user.type(field, "c3e ");
    expect(pills()).toEqual(["#fa0c3e"]);
    expect(field).toHaveValue("");
    expect(colorSearch).toHaveBeenLastCalledWith(
      expect.any(Number),
      ["#fa0c3e"],
      data.pictures,
      100,
    );
    await screen.findByText("2 matches");
    expect(resultNames()).toEqual(["beach.jpg", "IMG_10.jpg"]);
    // Words were never asked: AI Search is not set up.
    expect(searchNames).not.toHaveBeenCalled();
  });

  it("words made of hex letters stay words, and a pasted code becomes a pill at once", async () => {
    vi.mocked(searchStatus).mockImplementation(async () => searchData.status(true));
    const { user, field } = await openField();
    await user.type(field, "facade c0ffee ");
    expect(pills()).toEqual([]);
    await user.clear(field);
    await user.paste("#3A74D4");
    expect(pills()).toEqual(["#3a74d4"]);
    expect(field).toHaveValue("");
  });

  it("Backspace at the start turns the last pill back into text; Left selects a pill and Backspace removes it", async () => {
    const { user, field } = await openField();
    await user.type(field, "#c0392b #2f4f7f beach");
    expect(pills()).toEqual(["#c0392b", "#2f4f7f"]);
    expect(field).toHaveValue("beach");

    await user.keyboard("{Home}{Backspace}");
    expect(pills()).toEqual(["#c0392b"]);
    expect(field).toHaveValue("#2f4f7f beach");
    expect((field as HTMLInputElement).selectionStart).toBe(7);

    // Leaving the field finishes the code again.
    await user.tab();
    expect(pills()).toEqual(["#c0392b", "#2f4f7f"]);

    await user.click(field);
    await user.keyboard("{Home}{ArrowLeft}");
    expect(screen.getByRole("button", { name: "Color #2f4f7f" })).toHaveFocus();
    await user.keyboard("{ArrowLeft}");
    expect(screen.getByRole("button", { name: "Color #c0392b" })).toHaveFocus();
    await user.keyboard("{Backspace}");
    expect(pills()).toEqual(["#2f4f7f"]);
    await waitFor(() => expect(field).toHaveFocus());
    expect(colorSearch).toHaveBeenLastCalledWith(
      expect.any(Number),
      ["#2f4f7f"],
      data.pictures,
      100,
    );
  });

  it("Down and Tab go to the results, the arrows stay in them, and Up and Shift+Tab come back (T6b)", async () => {
    const { user, field } = await openField();
    await user.type(field, "#c0392b ");
    await screen.findByText("2 matches");
    const focused = () => document.activeElement?.getAttribute("aria-label")?.split(",")[0];

    // Down from a pill goes onto the first result itself.
    await user.keyboard("{ArrowLeft}");
    expect(screen.getByRole("button", { name: "Color #c0392b" })).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    await waitFor(() => expect(focused()).toBe("beach.jpg"));

    // Left and Right never leave the results.
    await user.keyboard("{ArrowLeft}");
    expect(focused()).toBe("beach.jpg");
    await user.keyboard("{ArrowRight}");
    await waitFor(() => expect(focused()).toBe("IMG_10.jpg"));
    await user.keyboard("{ArrowRight}");
    expect(focused()).toBe("IMG_10.jpg");

    // Shift+Tab back to the field, the cursor after the words; Tab returns to the same result.
    await user.keyboard("{Shift>}{Tab}{/Shift}");
    await waitFor(() => expect(field).toHaveFocus());
    await user.keyboard("{Tab}");
    await waitFor(() => expect(focused()).toBe("IMG_10.jpg"));

    // Up from the first row goes back to the field.
    await user.keyboard("{Home}{ArrowUp}");
    await waitFor(() => expect(field).toHaveFocus());
    const input = field as HTMLInputElement;
    expect(input.selectionStart).toBe(input.value.length);
  });

  it("the × on a selected pill removes it, and keys on a pill never reach the window's shortcuts", async () => {
    const { user, field } = await openField();
    await user.type(field, "#c0392b #2f4f7f ");
    await screen.findByText("2 matches");
    // Select a result, then a pill: Delete must remove the pill, not move the photo to the Trash.
    await user.keyboard("{Control>}");
    await user.click(screen.getByRole("button", { name: /^beach\.jpg/ }));
    await user.keyboard("{/Control}");
    expect(screen.getByText("1 item selected")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Color #2f4f7f" }));
    await user.keyboard("{Delete}");
    expect(pills()).toEqual(["#c0392b"]);
    expect(trashImages).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Color #c0392b" }));
    await user.click(screen.getByRole("button", { name: "Remove #c0392b" }));
    expect(pills()).toEqual([]);
    await waitFor(() => expect(field).toHaveFocus());
    expect(trashImages).not.toHaveBeenCalled();
  });

  it("#name becomes a pill with the name, searches it as a name, and Backspace gives back #name", async () => {
    const { user, field } = await openField();
    await user.type(field, "#bl");
    expect(colorSearch).not.toHaveBeenCalled();
    await user.type(field, "ue ");
    expect(pills()).toEqual(["blue"]);
    expect(screen.getByRole("button", { name: "Color blue" })).toBeInTheDocument();
    expect(colorSearch).toHaveBeenLastCalledWith(expect.any(Number), ["blue"], data.pictures, 100);
    await screen.findByText("2 matches");
    await user.keyboard("{Backspace}");
    expect(pills()).toEqual([]);
    expect(field).toHaveValue("#blue");
  });

  it("takes up to five colors; a sixth stays text and the field says so", async () => {
    const { user, field } = await openField();
    await user.type(field, "#000 #111 #222 #333 #444 #555 ");
    expect(pills()).toHaveLength(5);
    expect(field).toHaveValue("#555 ");
    expect(screen.getByText("Up to 5 colors")).toBeInTheDocument();
  });

  it("with AI Search, words find and order, colors filter: word results with the colors, in word order", async () => {
    vi.mocked(searchStatus).mockImplementation(async () => searchData.status(true));
    vi.mocked(searchNames).mockImplementation(async () => ({
      folders: [{ path: `${data.pictures}/Beach`, name: "Beach", strong: true }],
      files: [],
    }));
    const { user, field } = await openField();
    await user.type(field, "beach #c0392b{Enter}");
    expect(pills()).toEqual(["#c0392b"]);
    await screen.findByText("2 matches");
    expect(searchPhotos).toHaveBeenLastCalledWith(expect.any(Number), "beach", data.pictures, 100);
    expect(colorRank).toHaveBeenLastCalledWith(
      expect.any(Number),
      [beach, shot, img10],
      ["#c0392b"],
    );
    // The words' order, less what the colors left out (the mock drops the second), and no
    // folder cards: folders have no colors.
    expect(resultNames()).toEqual(["beach.jpg", "IMG_10.jpg"]);
    expect(screen.queryByRole("button", { name: /^Beach/ })).not.toBeInTheDocument();
    expect(colorSearch).not.toHaveBeenCalled();
  });

  it("without AI Search, words and colors search the colors alone and offer setup", async () => {
    const { user, field } = await openField();
    await user.type(field, "beach #c0392b ");
    await screen.findByText("2 matches");
    expect(screen.getByText("Set up AI Search to search by words")).toBeInTheDocument();
    expect(colorSearch).toHaveBeenLastCalledWith(
      expect.any(Number),
      ["#c0392b"],
      data.pictures,
      100,
    );
    expect(searchPhotos).not.toHaveBeenCalled();
  });

  it("says when colors are still being read, and when nothing has them", async () => {
    vi.mocked(colorSearch).mockImplementationOnce(async (request: number, colors: string[]) =>
      searchData.colorResults(request, colors, [], 3),
    );
    const { user, field } = await openField();
    await user.type(field, "#c0392b ");
    expect(await screen.findByText(/still reading the colors of 3 photos/)).toBeInTheDocument();
    expect(screen.getByText("Reading colors of 3 photos")).toBeInTheDocument();

    vi.mocked(colorSearch).mockImplementationOnce(async (request: number, colors: string[]) =>
      searchData.colorResults(request, colors, []),
    );
    await user.keyboard("{Enter}");
    expect(await screen.findByText("No photo here has this color.")).toBeInTheDocument();
  });

  it("Clear removes the words and the pills, and closing the field cancels the color search", async () => {
    const { user, field } = await openField();
    await user.type(field, "#c0392b ");
    await screen.findByText("2 matches");
    await user.click(screen.getByRole("button", { name: "Clear search" }));
    expect(pills()).toEqual([]);
    expect(field).toHaveValue("");
    expect(cancelColorSearch).toHaveBeenCalled();
    await screen.findByRole("region", { name: "Pictures" });

    vi.mocked(cancelColorSearch).mockClear();
    await user.type(field, "#2f4f7f ");
    await screen.findByText("2 matches");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("searchbox")).not.toBeInTheDocument());
    expect(cancelColorSearch).toHaveBeenCalled();
    expect(useSearchStore.getState().colors).toEqual([]);
  });

  it("an older color answer never replaces a newer one", async () => {
    let finishFirst: (() => void) | null = null;
    vi.mocked(colorSearch).mockImplementationOnce(
      (request: number, colors: string[]) =>
        new Promise((resolve) => {
          finishFirst = () => resolve(searchData.colorResults(request, colors, [img10]));
        }),
    );
    const { user, field } = await openField();
    await user.type(field, "#c0392b #2f4f7f ");
    await screen.findByText("2 matches");
    await act(async () => finishFirst?.());
    expect(screen.getByText("2 matches")).toBeInTheDocument();
    expect(resultNames()).toEqual(["beach.jpg", "IMG_10.jpg"]);
  });
});
