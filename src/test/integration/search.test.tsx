import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  searchAddFolder,
  searchInstallModel,
  searchPhotos,
  searchNames,
  searchSetPaused,
  searchCheckNow,
  searchRemoveModel,
  searchStatus,
  trashImages,
  openTree,
} from "@/lib/bindings";

import { chooseFolder } from "@/lib/tauri/dialog";

import { useSearchStore } from "@/features/search/search-store";
import { useUIStore } from "@/stores/ui-store";
import { clearTreeListingCache } from "@/features/tree/use-tree-listing";
import type { TreeMessage, TreeRow } from "@/types/gallery";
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

describe("AI Search (docs/interaction.md)", () => {
  const beach = `${data.pictures}/beach.jpg`;
  const shot = `${data.screenshots}/shot.png`;
  const img10 = `${data.pictures}/IMG_10.jpg`;

  let meaningPause: () => Promise<void> = async () => undefined;

  beforeEach(() => {
    meaningPause = holdMeaningPause();
    clearTreeListingCache();
    vi.mocked(openTree).mockReset();
    // All photos is reachable from search (Flat view): answer with one finished listing.
    vi.mocked(openTree).mockImplementation(async (path, _sort, _grouped, _hidden, send) => {
      const session = 1;
      const base = { session, generation: 1 };
      const rows: TreeRow[] = [
        [0, "top.jpg", 10, 1_000, "jpeg"],
        [1, "kyoto.jpg", 20, 2_000, "jpeg"],
      ];
      const messages: TreeMessage[] = [
        { type: "begin", ...base, root: path, total: rows.length },
        { type: "chunk", ...base, dirs: [""], rows },
        { type: "done", ...base, truncated: false, skippedDirs: 0 },
      ];
      messages.forEach(send);
      return { root: path, session };
    });
    vi.mocked(searchStatus).mockImplementation(async () => searchData.status(true));
    vi.mocked(searchPhotos).mockImplementation(async (request: number, query: string) =>
      searchData.results(request, query),
    );
    vi.mocked(searchNames).mockImplementation(async () => ({ folders: [], files: [] }));
  });

  async function openSearchView() {
    const user = renderApp();
    await findHeading("Pictures");
    await user.keyboard("{Control>}f{/Control}");
    const field = await screen.findByRole("searchbox", { name: "Search photos" });
    await waitFor(() => expect(field).toHaveFocus());
    return { user, field };
  }

  async function searchFor(user: ReturnType<typeof userEvent.setup>, text: string) {
    await user.type(screen.getByRole("searchbox", { name: "Search photos" }), `${text}{Enter}`);
    await screen.findByText("3 matches");
  }

  it("without AI Search, Ctrl+F opens the field; words offer setup, and Not now leaves the field as it was", async () => {
    vi.mocked(searchStatus).mockImplementation(async () => searchData.status(false));
    const user = renderApp();
    await findHeading("Pictures");
    await user.keyboard("{Control>}f{/Control}");
    const field = await screen.findByRole("searchbox", { name: "Search photos" });
    await user.type(field, "beach");
    // Words cannot search yet: nothing is asked, the folder's grid stays, the field says why.
    expect(await screen.findByText("Set up AI Search to search by words")).toBeInTheDocument();
    expect(searchNames).not.toHaveBeenCalled();
    expect(searchPhotos).not.toHaveBeenCalled();
    expect(screen.getByRole("region", { name: "Pictures" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Set up AI Search" }));

    const dialog = await screen.findByRole("dialog", { name: "Set up AI Search" });
    // Pictures is offered and ticked; the open folder is Pictures, so it is not listed twice.
    const pictures = await within(dialog).findByRole("checkbox", {
      name: /\/home\/user\/Pictures/,
    });
    expect(pictures).toBeChecked();
    expect(within(dialog).getAllByRole("checkbox")).toHaveLength(1);
    expect(within(dialog).getByText(/never uploaded/)).toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", { name: /Download 393 MB and set up/ }),
    ).toBeEnabled();

    await user.click(within(dialog).getByRole("button", { name: "Not now" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(searchAddFolder).not.toHaveBeenCalled();
    expect(screen.getByRole("searchbox", { name: "Search photos" })).toHaveValue("beach");
    expect(screen.getByRole("region", { name: "Pictures" })).toBeInTheDocument();
  });

  it("setup saves only the ticked folders, then downloads the model", async () => {
    vi.mocked(searchStatus).mockImplementation(async () => searchData.status(false));
    const user = renderApp();
    await findHeading("Pictures");
    // The field opens without AI Search; words offer the setup dialog there.
    await user.click(screen.getByRole("button", { name: "Find photos" }));
    await user.type(await screen.findByRole("searchbox", { name: "Search photos" }), "beach");
    await user.click(await screen.findByRole("button", { name: "Set up AI Search" }));
    const dialog = await screen.findByRole("dialog", { name: "Set up AI Search" });
    await within(dialog).findByRole("checkbox", { name: /Pictures/ });

    await user.click(within(dialog).getByRole("button", { name: /and set up/ }));

    await waitFor(() => expect(searchAddFolder).toHaveBeenCalledWith(data.pictures));
    expect(searchSetPaused).toHaveBeenCalledWith(false);
    expect(searchAddFolder).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(searchInstallModel).toHaveBeenCalledTimes(1));
  });

  it("does not offer the home folder pre-ticked", async () => {
    const { setupCandidates } = await import("@/features/search/SetupDialog");
    expect(setupCandidates(null, "/home/user", "/home/user", [])).toEqual([
      { path: "/home/user", checked: false, origin: "open" },
    ]);
    expect(setupCandidates("/home/user/Pictures", "/home/user", "/srv/photos", [])).toEqual([
      { path: "/home/user/Pictures", checked: true, origin: "pictures" },
      { path: "/srv/photos", checked: true, origin: "open" },
    ]);
    // Already covered by a searchable folder: not offered again.
    expect(setupCandidates("/home/user/Pictures", "/home/user", null, ["/home/user"])).toEqual([]);
  });

  it("opens a field over the folder's grid, which stays until results arrive", async () => {
    await openSearchView();
    expect(screen.getByRole("button", { name: "Find photos" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    // Nothing below changes: the folder's tiles and its sort stay.
    expect(screen.getByRole("button", { name: /^IMG_2\.jpg/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Folder Screenshots" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Sort photos/ })).toBeInTheDocument();
    expect(searchPhotos).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Clear search" })).not.toBeInTheDocument();
  });

  it("keeps Clear available while searching and cancels the search when clicked", async () => {
    const { user, field } = await openSearchView();
    await user.type(field, "beach");
    act(() => useSearchStore.setState({ searching: true }));
    const search = screen.getByRole("search", { name: "AI Search" });
    expect(within(search).getByLabelText("Searching")).toBeInTheDocument();
    expect(within(search).getByRole("button", { name: "Clear search" })).toBeVisible();
    await user.click(within(search).getByRole("button", { name: "Clear search" }));
    expect(field).toHaveValue("");
    expect(field).toHaveFocus();
    expect(useSearchStore.getState().searching).toBe(false);
    expect(within(search).queryByLabelText("Searching")).not.toBeInTheDocument();
    expect(within(search).queryByRole("button", { name: "Clear search" })).not.toBeInTheDocument();
  });

  it("an empty field closes when focus moves away, and the search button toggles it", async () => {
    const { user } = await openSearchView();
    await user.click(screen.getByRole("region", { name: "Pictures" }));
    await waitFor(() => expect(screen.queryByRole("searchbox")).not.toBeInTheDocument());

    await user.click(screen.getByRole("button", { name: "Find photos" }));
    await waitFor(() => expect(screen.getByRole("searchbox")).toHaveFocus());
    await user.click(screen.getByRole("button", { name: "Find photos" }));
    await waitFor(() => expect(screen.queryByRole("searchbox")).not.toBeInTheDocument());
  });

  it("Ctrl+F closes the open field, restoring the folder", async () => {
    const { user } = await openSearchView();
    await searchFor(user, "beach");
    await user.keyboard("{Control>}f{/Control}");
    await waitFor(() => expect(screen.queryByRole("searchbox")).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Folder Screenshots" })).toBeInTheDocument();
  });

  it("results replace the grid, sort gives way to Relevance, and clearing brings the folder back", async () => {
    const { user, field } = await openSearchView();
    await searchFor(user, "beach");
    expect(screen.queryByRole("button", { name: "Folder Screenshots" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Sort photos/ })).not.toBeInTheDocument();
    expect(screen.getByText("Relevance")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Clear search" }));
    await screen.findByRole("button", { name: "Folder Screenshots" });
    expect(field).toHaveValue("");
    expect(field).toHaveFocus();
    expect(screen.getByRole("button", { name: /^Sort photos/ })).toBeInTheDocument();
  });

  it("keeps toggle shortcuts out of the search field and changes layout without leaving search", async () => {
    const { user } = await openSearchView();
    await searchFor(user, "beach");
    await user.keyboard("{Control>}12{/Control}");
    expect(useUIStore.getState().viewMode).toBe("folders");
    expect(useUIStore.getState().layout).toBe("grid");

    await user.click(screen.getByRole("region", { name: "Pictures" }));
    await user.keyboard("{Control>}2{/Control}");
    expect(useUIStore.getState().layout).toBe("masonry");
    expect(screen.getByRole("searchbox")).toBeInTheDocument();

    await user.keyboard("{Control>}1{/Control}");
    await waitFor(() => expect(screen.queryByRole("searchbox")).not.toBeInTheDocument());
    expect(useUIStore.getState().viewMode).toBe("allPhotos");
  });

  it("leaves search when Flat view is turned on from the menu", async () => {
    const user = renderApp();
    await findHeading("Pictures");
    await user.keyboard("{Control>}");
    await user.click(await screen.findByRole("button", { name: /^IMG_2\.jpg/ }));
    await user.keyboard("{/Control}");
    expect(screen.getByText("1 item selected")).toBeInTheDocument();
    await user.keyboard("{Control>}f{/Control}");
    await screen.findByRole("searchbox");
    await searchFor(user, "beach");
    await user.click(screen.getByRole("button", { name: "Main menu" }));
    await user.click(await screen.findByRole("menuitemcheckbox", { name: /^Flat view/ }));
    await screen.findByRole("button", { name: /^kyoto\.jpg/ });
    await waitFor(() => expect(screen.queryByRole("searchbox")).not.toBeInTheDocument());
    await waitFor(() => expect(screen.queryByText("1 item selected")).not.toBeInTheDocument());
  });

  it("searches this folder as you type: names at once, meaning after a pause", async () => {
    const { user } = await openSearchView();
    await user.type(screen.getByRole("searchbox"), "sunny beach");
    expect(searchNames).toHaveBeenLastCalledWith("sunny beach", data.pictures, 100);
    expect(searchPhotos).not.toHaveBeenCalled();

    await meaningPause();
    await screen.findByText("3 matches");
    expect(searchPhotos).toHaveBeenCalledTimes(1);
    expect(searchPhotos).toHaveBeenCalledWith(
      expect.any(Number),
      "sunny beach",
      data.pictures,
      100,
    );
    const tiles = screen
      .getAllByRole("button")
      .filter((button) =>
        /^(beach\.jpg|shot\.png|IMG_10\.jpg)/.test(button.getAttribute("aria-label") ?? ""),
      );
    expect(tiles.map((tile) => tile.getAttribute("aria-label")?.split(",")[0])).toEqual([
      "beach.jpg",
      "shot.png",
      "IMG_10.jpg",
    ]);
  });

  it("ranks like the palette: matching folders, strong names, close meaning, then weak names", async () => {
    vi.mocked(searchNames).mockImplementation(async () => ({
      folders: [{ path: data.screenshots, name: "Screenshots", strong: true }],
      files: [
        {
          path: img10,
          name: "IMG_10.jpg",
          size: 100,
          modifiedAtMs: 1_000,
          kind: "jpeg",
          strong: false,
        },
        {
          path: `${data.pictures}/IMG_2.jpg`,
          name: "IMG_2.jpg",
          size: 100,
          modifiedAtMs: 1_000,
          kind: "jpeg",
          strong: true,
        },
      ],
    }));
    const { user } = await openSearchView();
    // Names show before the model answers, in the folder's grid's place.
    await user.type(screen.getByRole("searchbox"), "s");
    await screen.findByText("3 matches");
    await user.keyboard("{Enter}");
    await screen.findByText("5 matches");
    const labels = screen
      .getAllByRole("button")
      .map((button) => button.getAttribute("aria-label")?.split(",")[0] ?? "")
      .filter((label) =>
        /^(Folder Screenshots|beach\.jpg|shot\.png|IMG_10\.jpg|IMG_2\.jpg)$/.test(label),
      );
    expect(labels).toEqual([
      "Folder Screenshots",
      "IMG_2.jpg",
      "beach.jpg",
      "shot.png",
      "IMG_10.jpg",
    ]);
  });

  it("ignores an answer that arrives after a newer search", async () => {
    let answerFirst: (results: ReturnType<typeof searchData.results>) => void = () => undefined;
    vi.mocked(searchPhotos)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            answerFirst = resolve;
          }),
      )
      .mockImplementationOnce(async (request: number, query: string) => ({
        ...searchData.results(request, query),
        hits: searchData.results(request, query).hits.slice(0, 1),
      }));
    const { user, field } = await openSearchView();
    await user.type(field, "first{Enter}");
    await user.clear(field);
    await user.type(field, "second{Enter}");
    await screen.findByText("1 match");
    await act(async () => answerFirst(searchData.results(1, "first")));
    expect(screen.getByText("1 match")).toBeInTheDocument();
    expect(useSearchStore.getState().answer?.query).toBe("second");
  });

  it("Escape closes search directly and restores the folder's selection", async () => {
    const user = renderApp();
    await findHeading("Pictures");
    await user.keyboard("{Control>}");
    await user.click(await screen.findByRole("button", { name: /^IMG_2\.jpg/ }));
    await user.keyboard("{/Control}");
    expect(screen.getByText("1 item selected")).toBeInTheDocument();

    await user.keyboard("{Control>}f{/Control}");
    const field = await screen.findByRole("searchbox");
    await waitFor(() => expect(field).toHaveFocus());
    // The folder's grid is still there, and so is its selection.
    expect(screen.getByText("1 item selected")).toBeInTheDocument();
    await searchFor(user, "dog");
    // Results have their own selection.
    expect(useUIStore.getState().selectedPaths).toEqual([]);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("searchbox")).not.toBeInTheDocument());
    expect(await screen.findByText("1 item selected")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^IMG_2\.jpg/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    expect(screen.getByText("1 item selected")).toBeInTheDocument();
  });

  it("outside the field, Escape closes search even with results selected", async () => {
    const { user } = await openSearchView();
    await searchFor(user, "beach");
    await user.keyboard("{Control>}");
    await user.click(screen.getByRole("button", { name: /^shot\.png/ }));
    await user.keyboard("{/Control}");
    expect(screen.getByText("1 item selected")).toBeInTheDocument();

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("searchbox")).not.toBeInTheDocument());
  });

  it("a result opens in the viewer without being selected, steps in result order, and closing returns to the results", async () => {
    const { user } = await openSearchView();
    await searchFor(user, "beach");
    await user.click(screen.getByRole("button", { name: /^shot\.png/ }));
    await screen.findByRole("dialog", { name: "Viewing shot.png" });
    expect(useUIStore.getState().selectedPaths).toEqual([]);

    await user.keyboard("{ArrowRight}");
    await screen.findByRole("dialog", { name: "Viewing IMG_10.jpg" });
    await user.keyboard("{ArrowLeft}{ArrowLeft}");
    await screen.findByRole("dialog", { name: "Viewing beach.jpg" });

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByRole("searchbox")).toBeInTheDocument();
    expect(screen.getByText("3 matches")).toBeInTheDocument();
  });

  it("Delete moves selected results to the Trash through the usual pipeline, and they leave the results", async () => {
    const { user } = await openSearchView();
    await searchFor(user, "beach");
    await user.keyboard("{Control>}");
    await user.click(screen.getByRole("button", { name: /^beach\.jpg/ }));
    await user.keyboard("{/Control}");
    await user.keyboard("{Delete}");

    await waitFor(() => expect(trashImages).toHaveBeenCalledWith([beach]));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /^beach\.jpg/ })).not.toBeInTheDocument(),
    );
    expect(screen.getByRole("button", { name: /^shot\.png/ })).toBeInTheDocument();
    expect(await screen.findByText("Moved 1 photo to Trash")).toBeInTheDocument();
    // The list may be out of date now; refreshing is offered, never done silently.
    expect(screen.getByRole("button", { name: "Refresh results" })).toBeInTheDocument();
    expect(searchPhotos).toHaveBeenCalledTimes(1);
    void img10;
    void shot;
  });

  it("opening another folder leaves search", async () => {
    const { user } = await openSearchView();
    await searchFor(user, "beach");
    const nav = screen.getByRole("navigation", { name: "Library navigation" });
    await user.click(within(nav).getByRole("button", { name: "Screenshots" }));
    await findHeading("Screenshots");
    await waitFor(() => expect(screen.queryByRole("searchbox")).not.toBeInTheDocument());
  });

  it("offers to add a folder no searchable folder covers", async () => {
    vi.mocked(searchStatus).mockImplementation(async () => ({
      ...searchData.status(true),
      folders: [{ path: "/home/user/Albums" }],
    }));
    await openSearchView();
    expect(await screen.findByText("This folder isn't searchable yet")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Add this folder to AI Search" }),
    ).toBeInTheDocument();
  });

  it("shows no photos below the close-match floor in the folder, and invites a better description", async () => {
    vi.mocked(searchPhotos).mockImplementation(async (request: number, query: string) => {
      const results = searchData.results(request, query);
      return { ...results, hits: results.hits.map((hit) => ({ ...hit, close: false })) };
    });
    const { user, field } = await openSearchView();
    await user.type(field, "smoking{Enter}");
    expect(await screen.findByText("No results available")).toBeInTheDocument();
    expect(screen.getByText(/Try part of a file name, or describe the photo/)).toBeInTheDocument();
    // No count beside the field: the empty state already says nothing turned up.
    expect(screen.queryByText("0 matches")).toBeNull();
    expect(
      within(screen.getByRole("search", { name: "AI Search" })).getByRole("status"),
    ).toHaveTextContent("No results for smoking");
    expect(screen.queryByText(/loose match/)).toBeNull();
  });

  it("says what is still being prepared instead of claiming nothing matches", async () => {
    vi.mocked(searchPhotos).mockImplementation(async (request: number, query: string) => ({
      ...searchData.results(request, query),
      hits: [],
      coverage: searchData.coverage("full", 120),
    }));
    const { user, field } = await openSearchView();
    await user.type(field, "volcano{Enter}");
    expect(await screen.findByText("No results available")).toBeInTheDocument();
    expect(screen.getByText(/120 photos are still being prepared/)).toBeInTheDocument();
  });

  it("shows AI Search in Settings with its folders", async () => {
    const user = renderApp();
    await findHeading("Pictures");
    await user.keyboard("{Control>},{/Control}");
    const dialog = await screen.findByRole("dialog", { name: "Settings" });
    await user.click(within(dialog).getByRole("tab", { name: "AI Search" }));
    expect(within(dialog).getByRole("heading", { name: "AI Search" })).toBeInTheDocument();
    const folders = await within(dialog).findByRole("list", { name: "Searchable folders" });
    expect(within(folders).getByText(data.pictures)).toBeInTheDocument();
    expect(within(folders).getByText("4 photos")).toBeInTheDocument();
    expect(within(folders).getByText(/^Updated /)).toBeInTheDocument();
    expect(within(folders).getByRole("img", { name: "Pictures: Up to date" })).toBeInTheDocument();
    expect(within(folders).queryByRole("progressbar")).not.toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Pause indexing" })).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Update index" }));
    await waitFor(() => expect(searchCheckNow).toHaveBeenCalled());

    // Each model by its own name, with its status dot, trade-off and size.
    const models = within(dialog).getByRole("list", { name: "Search models" });
    expect(within(models).getByText("SigLIP 2 Base")).toBeInTheDocument();
    expect(
      within(models).getByRole("img", { name: "SigLIP 2 Base: Installed" }),
    ).toBeInTheDocument();
    expect(
      within(models).getByText("Quick to index; best with everyday photos"),
    ).toBeInTheDocument();
    expect(within(models).getByText("393 MB")).toBeInTheDocument();

    // Removing asks once, in the row; Keep backs out.
    await user.click(within(models).getByRole("button", { name: "Remove SigLIP 2 Base" }));
    expect(within(models).getByText(/Your photos and folder choices are kept/)).toBeInTheDocument();
    await user.click(within(models).getByRole("button", { name: "Keep" }));
    expect(within(models).queryByRole("button", { name: "Remove" })).not.toBeInTheDocument();
    await user.click(within(models).getByRole("button", { name: "Remove SigLIP 2 Base" }));
    await user.click(within(models).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(searchRemoveModel).toHaveBeenCalled());

    vi.mocked(chooseFolder).mockResolvedValueOnce("/home/user/Albums");
    await user.click(within(dialog).getByRole("button", { name: "Add folder…" }));
    await waitFor(() => expect(searchAddFolder).toHaveBeenCalledWith("/home/user/Albums"));
  });

  it("shows each searchable folder's progress while photos are prepared", async () => {
    vi.mocked(searchStatus).mockImplementation(async () => {
      const status = searchData.status(true);
      return {
        ...status,
        activity: {
          ...status.activity,
          progress: {
            stage: "embedding" as const,
            model: "siglip2-base-224",
            modelName: "SigLIP 2 Base",
            ready: 4,
            total: 10,
          },
        },
        coverage: searchData.coverage("full", 6),
      };
    });
    const user = renderApp();
    await findHeading("Pictures");
    await user.keyboard("{Control>},{/Control}");
    const dialog = await screen.findByRole("dialog", { name: "Settings" });
    await user.click(within(dialog).getByRole("tab", { name: "AI Search" }));
    const folders = await within(dialog).findByRole("list", { name: "Searchable folders" });
    expect(within(folders).getByRole("progressbar")).toHaveAttribute("aria-valuenow", "40");
    expect(within(folders).getByText("4 of 10 photos indexed")).toBeInTheDocument();
    expect(within(folders).getByRole("img", { name: "Pictures: Indexing" })).toBeInTheDocument();
    // One bar per folder and no overall bar: the rows carry the progress.
    expect(within(dialog).getAllByRole("progressbar")).toHaveLength(1);
    expect(within(dialog).getByRole("button", { name: "Indexing…" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });
});
