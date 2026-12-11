import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import App from "@/App";
import {
  launchTarget,
  createFolder,
  renameFolder,
  renameMedia,
  copyMediaFiles,
  clipboardMedia,
  copyFiles,
  pasteFiles,
  flattenFolder,
  folderHasMedia,
  trashFolder,
  moveFiles,
  reveal,
  closeTree,
  listFolder,
  loadMetadata,
  openTree,
  rotateImages,
  saveEdit,
  searchAddFolder,
  searchInstallModel,
  searchPhotos,
  searchNames,
  searchSetPaused,
  searchCheckNow,
  searchRemoveModel,
  searchStatus,
  specialDirs,
  trashImages,
  undoFileActions,
} from "@/lib/bindings";
import { useEditStore } from "@/features/edit/edit-store";
import { useFolderActionStore } from "@/features/folders/folder-action-store";
import { useEditProgressStore } from "@/features/edit/progress-store";
import {
  ERROR_TOAST_MS,
  INFO_TOAST_MS,
  UNDO_TOAST_MS,
  useToastStore,
} from "@/features/trash/toast-store";
import { chooseFolder } from "@/lib/dialog";
import { clearTreeListingCache } from "@/hooks/use-tree-listing";
import { useSearchStore } from "@/features/search/search-store";
import { useUIStore } from "@/stores/ui-store";
import type { FolderActionResult, TreeMessage, TreeRow } from "@/types/gallery";

const data = vi.hoisted(() => {
  const pictures = "/home/user/Pictures";
  const screenshots = "/home/user/Pictures/Screenshots";

  return {
    pictures,
    screenshots,
    many: "/home/user/Many",
    dirs: {
      pictures,
      screenshots,
      home: "/home/user",
      desktop: null,
      downloads: null,
      documents: "/home/user/Documents",
    },
    listings: {
      [pictures]: {
        path: pictures,
        folders: [{ path: screenshots, name: "Screenshots", imageCount: null }],
        images: [
          {
            path: `${pictures}/IMG_10.jpg`,
            name: "IMG_10.jpg",
            size: 300,
            modifiedAtMs: 1_000,
            kind: "jpeg",
          },
          {
            path: `${pictures}/IMG_2.jpg`,
            name: "IMG_2.jpg",
            size: 100,
            modifiedAtMs: 3_000,
            kind: "jpeg",
          },
          {
            path: `${pictures}/beach.jpg`,
            name: "beach.jpg",
            size: 200,
            modifiedAtMs: 2_000,
            kind: "jpeg",
          },
        ],
      },
      [screenshots]: {
        path: screenshots,
        folders: [],
        images: [
          {
            path: `${screenshots}/shot.png`,
            name: "shot.png",
            size: 50,
            modifiedAtMs: 500,
            kind: "png",
          },
        ],
      },
      "/home/user/Albums": {
        path: "/home/user/Albums",
        folders: [
          { path: screenshots, name: "Screenshots", imageCount: null },
          { path: "/home/user/Albums/Blank", name: "Blank", imageCount: null },
        ],
        images: [],
      },
      "/home/user/Empty": {
        path: "/home/user/Empty",
        folders: [],
        images: [],
      },
      "/home/user/Gone": {
        path: "/home/user/Gone",
        folders: [],
        images: [],
      },
      "/home/user/Many": {
        path: "/home/user/Many",
        folders: [],
        images: Array.from({ length: 300 }, (_, index) => ({
          path: `/home/user/Many/photo-${index}.jpg`,
          name: `photo-${index}.jpg`,
          size: 100,
          modifiedAtMs: 1_000,
          kind: "jpeg",
        })),
      },
    } as Record<string, { path: string; folders: unknown[]; images: unknown[] }>,
    metadata: [
      {
        path: `${pictures}/IMG_10.jpg`,
        width: 1200,
        height: 800,
        orientation: 1,
        dateTakenMs: 2_000,
      },
      {
        path: `${pictures}/IMG_2.jpg`,
        width: 800,
        height: 600,
        orientation: 1,
        dateTakenMs: 3_000,
      },
      {
        path: `${pictures}/beach.jpg`,
        width: 1000,
        height: 1000,
        orientation: 1,
        dateTakenMs: 1_000,
      },
    ],
  };
});

const searchData = vi.hoisted(() => {
  const pictures = "/home/user/Pictures";
  const coverage = (kind: "full" | "partial" | "none", waiting = 0) => ({
    kind,
    searched: kind === "none" ? 0 : 4,
    waiting,
    unusable: 0,
    folders:
      kind === "none"
        ? []
        : [
            {
              path: pictures,
              state: "ready" as const,
              lastCompleteCheckMs: 1_000,
              lastCheckIncomplete: false,
              photos: 4 + waiting,
              ready: 4,
              unusable: 0,
            },
          ],
  });
  const hit = (path: string, name: string, score: number, modifiedAtMs: number) => ({
    path,
    name,
    size: 100,
    modifiedAtMs,
    kind: name.endsWith(".png") ? ("png" as const) : ("jpeg" as const),
    score,
    close: score >= 0.08,
  });
  const model = (ready: boolean) => ({
    id: "siglip2-base-224",
    name: "SigLIP 2 Base",
    summary: "Quick to index; best with everyday photos",
    sizeBytes: 412_000_000,
    license: "Apache-2.0",
    attribution: "Google",
    state: ready ? ("installed" as const) : ("absent" as const),
    downloadedBytes: 0,
    active: true,
  });
  return {
    coverage,
    status: (ready: boolean) => ({
      model: model(ready),
      models: [model(ready)],
      activity: {
        runtime: "unloaded" as const,
        runtimeError: null,
        paused: false,
        progress: null,
        lastError: null,
      },
      folders: ready ? [{ path: pictures }] : [],
      coverage: coverage(ready ? "full" : "none"),
      installing: false,
    }),
    results: (request: number, query: string) => ({
      request,
      query,
      generation: 1,
      hits: [
        hit(`${pictures}/beach.jpg`, "beach.jpg", 0.3, 2_000),
        hit(`${pictures}/Screenshots/shot.png`, "shot.png", 0.2, 500),
        hit(`${pictures}/IMG_10.jpg`, "IMG_10.jpg", 0.1, 1_000),
      ],
      staleSkipped: 0,
      validationExhausted: false,
      coverage: coverage("full"),
    }),
  };
});

vi.mock("@/lib/bindings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/bindings")>();

  return {
    ...actual,
    specialDirs: vi.fn(async () => data.dirs),
    copyMediaFiles: vi.fn(async (_paths: string[]) => undefined),
    // Nothing on the clipboard unless a test says so; a copy lands as "name copy.ext".
    clipboardMedia: vi.fn(async () => [] as string[]),
    pasteFiles: vi.fn(async (_folder: string) => ({ copied: [], failed: [], skipped: 0 })),
    copyFiles: vi.fn(async (paths: string[], folder: string) => ({
      copied: paths.map((path) => ({
        path,
        newPath: `${folder}/${path.slice(path.lastIndexOf("/") + 1).replace(/(\.[^.]*)?$/, " copy$1")}`,
        token: `copy:${path}`,
      })),
      failed: [],
      skipped: 0,
    })),
    launchTarget: vi.fn(async () => null),
    reveal: vi.fn(async () => undefined),
    listFolder: vi.fn(async (path: string) => {
      if (path === "/home/user/Gone") {
        throw { code: "notFound", message: "This location no longer exists." };
      }
      const listing = data.listings[path];
      if (!listing) throw { code: "notFound", message: "This location no longer exists." };
      return listing;
    }),
    folderSummary: vi.fn(async (path: string) => {
      if (path === data.screenshots) {
        return {
          photoCount: 1,
          videoCount: 0,
          folderCount: 0,
          previews: data.listings[path]?.images ?? [],
        };
      }
      return { photoCount: 0, videoCount: 0, folderCount: 0, previews: [] };
    }),
    folderHasMedia: vi.fn(async (path: string) => path === data.screenshots),
    imageDetails: vi.fn(async (path: string) =>
      path.endsWith("/IMG_2.jpg")
        ? {
            make: "Fujifilm",
            model: "X-T5",
            lens: "XF35mmF1.4 R",
            focalLengthMm: 35,
            aperture: 1.4,
            exposureTime: [1, 250],
            iso: 400,
          }
        : {
            make: null,
            model: null,
            lens: null,
            focalLengthMm: null,
            aperture: null,
            exposureTime: null,
            iso: null,
          },
    ),
    trashImages: vi.fn(async (paths: string[]) => ({
      trashed: paths.map((path) => ({ path, token: `tok:${path}` })),
      failed: [],
    })),
    moveFiles: vi.fn(async (paths: string[], folder: string) => ({
      moved: paths.map((path) => ({
        path,
        newPath: `${folder}/${path.slice(path.lastIndexOf("/") + 1)}`,
        token: `mov:${path}`,
      })),
      failed: [],
    })),
    createFolder: vi.fn(async (path: string, name: string) => ({
      path: `${path}/${name}`,
      token: null,
      warning: null,
      pathChanges: [],
    })),
    renameFolder: vi.fn(async (path: string, name: string) => ({
      path: `${path.slice(0, path.lastIndexOf("/"))}/${name}`,
      token: "folder-rename",
      warning: null,
      pathChanges: [{ from: path, to: `${path.slice(0, path.lastIndexOf("/"))}/${name}` }],
    })),
    renameMedia: vi.fn(async (path: string, name: string) => ({
      path: `${path.slice(0, path.lastIndexOf("/") + 1)}${name}.jpg`,
      token: "photo-rename",
      warning: null,
      pathChanges: [{ from: path, to: `${path.slice(0, path.lastIndexOf("/") + 1)}${name}.jpg` }],
    })),
    flattenFolder: vi.fn(async (path: string) => ({
      path,
      token: "folder-flatten",
      warning: null,
      pathChanges: [],
    })),
    trashFolder: vi.fn(async (path: string) => ({
      path,
      token: "folder-trash",
      warning: null,
      pathChanges: [],
    })),
    undoFileActions: vi.fn(async (tokens: string[]) => ({
      restored: tokens.map((token) => ({ token, path: token.replace(/^[a-z]+:/, "") })),
      failed: [],
    })),
    saveEdit: vi.fn(async (path: string, _edit: unknown, mode: string) => ({
      path: mode === "copy" ? path.replace(/\.jpg$/, "-edited.jpg") : path,
      token: mode === "replace" ? `save:${path}` : null,
      warnings: [],
      width: 600,
      height: 800,
    })),
    rotateImages: vi.fn(async (paths: string[]) => ({
      rotated: paths.map((path) => ({
        path,
        token: `rot:${path}`,
        warnings: [],
        width: 1,
        height: 1,
      })),
      failed: [],
    })),
    loadMetadata: vi.fn(async () => data.metadata),
    setVisible: vi.fn(async () => undefined),
    openTree: vi.fn(),
    setTreeSort: vi.fn(async () => undefined),
    closeTree: vi.fn(async () => undefined),
    // AI Search is not set up unless a test says otherwise.
    searchStatus: vi.fn(async () => searchData.status(false)),
    searchPhotos: vi.fn(async () => searchData.results(1, "beach")),
    searchNames: vi.fn(async () => ({ folders: [], files: [] })),
    cancelSearch: vi.fn(async () => undefined),
    searchAddFolder: vi.fn(async (path: string) => ({ kind: "added", path, covers: [] })),
    searchRemoveFolder: vi.fn(async () => true),
    searchSetPaused: vi.fn(async () => undefined),
    searchCheckNow: vi.fn(async () => undefined),
    searchInstallModel: vi.fn(async () => undefined),
    searchCancelInstall: vi.fn(async () => undefined),
    searchRemoveModel: vi.fn(async () => undefined),
    onSearchStatus: vi.fn(async () => () => undefined),
  };
});

vi.mock("@/lib/dialog", () => ({
  chooseFolder: vi.fn(async () => null),
}));

function renderApp() {
  const user = userEvent.setup();
  render(<App />);
  return user;
}

/** The folder name is in the title bar, so also wait for the listing to reach the grid. */
async function findHeading(name: string) {
  const heading = await screen.findByRole("heading", { level: 1, name });
  await screen.findByRole("region", { name });
  return heading;
}

describe("application shell", () => {
  it("fills Recent with five eligible folders when newer folders are hidden", async () => {
    renderApp();
    await findHeading("Pictures");
    act(() => {
      const store = useUIStore.getState();
      for (let i = 1; i <= 6; i++) store.recordFolderOpened(`/home/user/Folder${i}`);
      store.recordFolderOpened("/home/user/Pinned");
      store.togglePinned("/home/user/Pinned");
      store.recordFolderOpened("/home/user");
      store.recordFolderOpened(data.pictures);
    });
    const nav = screen.getByRole("navigation", { name: "Library navigation" });
    const section = within(nav).getByRole("heading", { name: "Recent" }).closest("section")!;
    for (let i = 2; i <= 6; i++) {
      expect(within(section).getByRole("button", { name: `Folder${i}` })).toBeInTheDocument();
    }
    expect(within(section).queryByRole("button", { name: "Folder1" })).not.toBeInTheDocument();
    expect(within(section).queryByRole("button", { name: "Pinned" })).not.toBeInTheDocument();
    expect(within(section).queryByRole("button", { name: "Pictures" })).not.toBeInTheDocument();
  });

  it("removes a recent folder without navigating and adds it again when reopened", async () => {
    const user = renderApp();
    await findHeading("Pictures");
    act(() => useUIStore.getState().recordFolderOpened("/home/user/Albums"));
    const nav = screen.getByRole("navigation", { name: "Library navigation" });
    const section = within(nav).getByRole("heading", { name: "Recent" }).closest("section")!;
    const row = within(section).getByRole("button", { name: "Albums" });
    const remove = within(section).getByRole("button", { name: "Remove Albums from Recent" });
    expect(row.querySelector("svg")).toBeNull();
    await user.hover(remove);
    expect(row.parentElement).toHaveClass("group/row");
    expect(row).toHaveClass("group-hover/row:bg-foreground/[0.05]");
    expect(remove).toHaveClass("rounded-sm", "size-6");
    await user.click(remove);
    expect(screen.queryByRole("heading", { name: "Recent" })).not.toBeInTheDocument();
    expect(useUIStore.getState().currentFolder).toBe(data.pictures);
    act(() => useUIStore.getState().recordFolderOpened("/home/user/Albums"));
    expect(within(nav).getByRole("heading", { name: "Recent" })).toBeInTheDocument();
  });

  it("lists the real folder contents and never blocks the name sort on metadata", async () => {
    renderApp();

    await findHeading("Pictures");

    expect(screen.getByRole("button", { name: "Folder Screenshots" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Pictures" })).toBeInTheDocument();
    // Counts live on the folder card, not in a status bar.
    expect(await screen.findByText("1 photo")).toBeInTheDocument();
    expect(screen.queryByRole("contentinfo")).not.toBeInTheDocument();

    expect(listFolder).toHaveBeenCalledWith(
      data.pictures,
      { key: "name", direction: "asc" },
      false,
    );
  });

  it("navigates into a folder, updates the breadcrumb, and goes back", async () => {
    const user = renderApp();
    await findHeading("Pictures");

    await user.click(screen.getByRole("button", { name: "Folder Screenshots" }));

    await findHeading("Screenshots");
    expect(screen.getByRole("button", { name: /^shot\.png/ })).toBeInTheDocument();

    const breadcrumb = screen.getByRole("navigation", { name: "Breadcrumb" });
    expect(breadcrumb).toHaveTextContent("Home");
    expect(breadcrumb).toHaveTextContent("Screenshots");

    await user.click(screen.getByRole("button", { name: "Back" }));

    await findHeading("Pictures");
  });

  it("opens a folder on a double-click without acting on the second click", async () => {
    const user = renderApp();
    await findHeading("Pictures");

    await user.dblClick(screen.getByRole("button", { name: "Folder Screenshots" }));

    await findHeading("Screenshots");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("selects a folder with Ctrl+click instead of opening it", async () => {
    const user = renderApp();
    await findHeading("Pictures");

    await user.keyboard("{Control>}");
    await user.click(screen.getByRole("button", { name: "Folder Screenshots" }));
    await user.keyboard("{/Control}");

    expect(screen.getByRole("heading", { level: 1, name: "Pictures" })).toBeInTheDocument();
    expect(screen.getByText("1 item selected")).toBeInTheDocument();
  });

  it("opens a folder from the keyboard", async () => {
    const user = renderApp();
    await findHeading("Pictures");

    await user.click(screen.getByRole("region", { name: "Pictures" }));
    await user.keyboard("{Enter}");

    await findHeading("Screenshots");
  });

  it("selects photos, extends with Shift, toggles with Ctrl, and clears with Escape", async () => {
    const user = renderApp();
    await findHeading("Pictures");

    const first = await screen.findByRole("button", { name: /^IMG_2\.jpg/ });
    const second = await screen.findByRole("button", { name: /^IMG_10\.jpg/ });

    await user.keyboard("{Control>}");
    await user.click(first);
    await user.keyboard("{/Control}");
    expect(first).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("1 item selected")).toBeInTheDocument();

    await user.keyboard("{Shift>}");
    await user.click(second);
    await user.keyboard("{/Shift}");

    expect(second).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("2 items selected")).toBeInTheDocument();

    await user.keyboard("{Control>}");
    await user.click(second);
    await user.keyboard("{/Control}");

    expect(second).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByText("1 item selected")).toBeInTheDocument();

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByText(/items? selected/)).not.toBeInTheDocument());
  });

  it("selects every item with Ctrl+A", async () => {
    const user = renderApp();
    await findHeading("Pictures");

    await user.keyboard("{Control>}a{/Control}");

    expect(screen.getByText("4 items selected")).toBeInTheDocument();
  });

  it("sorts by file size and asks Rust for the matching listing order", async () => {
    const user = renderApp();
    await findHeading("Pictures");

    await user.click(screen.getByRole("button", { name: /Sort photos/ }));
    await user.click(await screen.findByRole("menuitemradio", { name: /^File size/ }));

    await waitFor(() => {
      expect(listFolder).toHaveBeenLastCalledWith(
        data.pictures,
        {
          key: "size",
          direction: "desc",
        },
        false,
      );
    });

    const names = await screen.findAllByRole("button", { name: /^(IMG_|beach)/ });
    expect(names.map((element) => element.getAttribute("aria-label")?.split(",")[0])).toEqual([
      "IMG_10.jpg",
      "beach.jpg",
      "IMG_2.jpg",
    ]);
  });

  it("switches the layout from the main menu and persists the choice", async () => {
    const user = renderApp();
    await findHeading("Pictures");

    await user.click(screen.getByRole("button", { name: "Main menu" }));
    const masonry = await screen.findByRole("menuitemcheckbox", { name: /^Masonry layout/ });
    // Layout comes first, then Flat view, as in the gallery's context menu.
    const [first, second] = screen.getAllByRole("menuitemcheckbox");
    expect(first).toBe(masonry);
    expect(second).toHaveAccessibleName(/^Flat view/);
    expect(masonry).not.toBeChecked();
    await user.click(masonry);

    await waitFor(() => expect(useUIStore.getState().layout).toBe("masonry"));
    expect(localStorage.getItem("kova-ui")).toContain('"layout":"masonry"');

    await user.click(screen.getByRole("button", { name: "Main menu" }));
    expect(await screen.findByRole("menuitemcheckbox", { name: /^Masonry layout/ })).toBeChecked();
  });

  it("toggles layout in both directions with Ctrl+2 and persists it", async () => {
    const user = renderApp();
    await findHeading("Pictures");

    await user.keyboard("{Control>}2{/Control}");
    expect(useUIStore.getState().layout).toBe("masonry");
    expect(localStorage.getItem("kova-ui")).toContain('"layout":"masonry"');
    expect(useUIStore.getState().viewMode).toBe("folders");

    await user.keyboard("{Control>}2{/Control}");
    expect(useUIStore.getState().layout).toBe("grid");
    expect(localStorage.getItem("kova-ui")).toContain('"layout":"grid"');
  });

  it("ignores toggle shortcuts on key repeat, with extra modifiers and while Settings is open", async () => {
    const user = renderApp();
    await findHeading("Pictures");
    for (const key of ["1", "2"]) {
      for (const extra of [{ repeat: true }, { shiftKey: true }, { altKey: true }]) {
        fireEvent.keyDown(window, { key, ctrlKey: true, ...extra });
      }
    }
    expect(useUIStore.getState().viewMode).toBe("folders");
    expect(useUIStore.getState().layout).toBe("grid");

    await user.keyboard("{Control>},{/Control}");
    await screen.findByRole("dialog", { name: "Settings" });
    await user.keyboard("{Control>}12{/Control}");
    expect(useUIStore.getState().viewMode).toBe("folders");
    expect(useUIStore.getState().layout).toBe("grid");
  });

  it("keeps the sidebar at window height with sentence case and no footer", async () => {
    renderApp();
    await findHeading("Pictures");

    const nav = screen.getByRole("navigation", { name: "Library navigation" });
    const headings = within(nav).getAllByRole("heading", { level: 2 });
    expect(headings.map((heading) => heading.textContent)).toEqual(["Places", "Folders"]);
    for (const heading of headings) expect(heading.className).not.toContain("uppercase");

    // Home leads Places; the rest keep a fixed order after it.
    const placesSection = within(nav).getByRole("heading", { name: "Places" }).closest("section");
    expect(placesSection).not.toBeNull();
    const placeLabels = within(placesSection as HTMLElement)
      .getAllByRole("button")
      .map((button) => button.textContent?.trim())
      .filter(Boolean);
    expect(placeLabels).toEqual(["Home", "Pictures", "Screenshots", "Documents"]);

    expect(screen.queryByText(/nothing leaves your machine/i)).not.toBeInTheDocument();
    // The panel shares the window shell with the title bar, so its surface reaches behind
    // the leading buttons. Its navigation remains below those controls.
    const sidebar = screen.getByRole("complementary", { name: "Sidebar" });
    const titlebar = screen.getByRole("banner");
    expect(sidebar.parentElement).toBe(titlebar.parentElement);
    expect(sidebar).toContainElement(nav);
    expect(titlebar).toContainElement(screen.getByRole("button", { name: "Main menu" }));
  });

  it("omits Documents from Places when it is unavailable", async () => {
    vi.mocked(specialDirs).mockResolvedValueOnce({ ...data.dirs, documents: null });
    renderApp();
    await findHeading("Pictures");
    const nav = screen.getByRole("navigation", { name: "Library navigation" });
    expect(within(nav).queryByRole("button", { name: "Documents" })).not.toBeInTheDocument();
  });

  it("collapses and expands the sidebar", async () => {
    const user = renderApp();
    await findHeading("Pictures");

    const nav = screen.getByRole("navigation", { name: "Library navigation" });
    const sidebar = screen.getByRole("complementary", { name: "Sidebar" });
    const toggle = screen.getByRole("button", { name: "Collapse sidebar" });
    const menu = screen.getByRole("button", { name: "Main menu" });
    const back = screen.getByRole("button", { name: "Back" });
    const forward = screen.getByRole("button", { name: "Forward" });
    expect(toggle).toHaveAttribute("aria-expanded", "true");

    await user.click(toggle);

    expect(
      screen.queryByRole("navigation", { name: "Library navigation" }),
    ).not.toBeInTheDocument();
    expect(sidebar).toHaveAttribute("inert");
    expect(sidebar).toHaveAttribute("aria-hidden", "true");
    // Keep the content for the exit slide and preserve its scroll position on reopening.
    expect(nav).toBeInTheDocument();
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(menu).toBeEnabled();
    expect(screen.getByRole("button", { name: "Back" })).toBe(back);
    expect(screen.getByRole("button", { name: "Forward" })).toBe(forward);

    await user.click(toggle);
    expect(screen.getByRole("navigation", { name: "Library navigation" })).toBe(nav);
    expect(sidebar).not.toHaveAttribute("inert");
    expect(sidebar).not.toHaveAttribute("aria-hidden");
    expect(screen.getByRole("button", { name: "Collapse sidebar" })).toBe(toggle);
    expect(screen.getByRole("button", { name: "Main menu" })).toBe(menu);
    expect(screen.getByRole("button", { name: "Back" })).toBe(back);
    expect(screen.getByRole("button", { name: "Forward" })).toBe(forward);
  });

  it("peeks the collapsed sidebar open on toggle hover and hides it after leaving", async () => {
    const user = renderApp();
    await findHeading("Pictures");

    const shell = screen.getByRole("banner").parentElement;
    const toggle = screen.getByRole("button", { name: "Collapse sidebar" });
    await user.click(toggle);

    const sidebar = document.getElementById("app-sidebar") as HTMLElement;
    const expand = screen.getByRole("button", { name: "Expand sidebar" });
    expect(shell).toHaveAttribute("data-sidebar-open", "false");
    expect(sidebar).toHaveAttribute("inert");

    // The pointer is still on the toggle from the click; leave and come back.
    await user.unhover(expand);
    await user.hover(expand);
    await waitFor(() => expect(shell).toHaveAttribute("data-sidebar-peek", "true"));
    expect(shell).toHaveAttribute("data-sidebar-open", "false");
    // Floating: the preview never moves the grid or the title bar.
    expect(shell).toHaveAttribute("data-gallery-sidebar-open", "false");
    expect(sidebar).not.toHaveAttribute("inert");
    expect(expand).toHaveAttribute("aria-expanded", "true");
    // The peek is visual only: the saved state stays collapsed.
    expect(useUIStore.getState().sidebarCollapsed).toBe(true);

    // The short grace period carries the pointer from the toggle into the panel.
    await user.unhover(expand);
    await user.hover(sidebar);
    await waitFor(() => expect(shell).toHaveAttribute("data-sidebar-peek", "true"));

    await user.unhover(sidebar);
    await waitFor(() => expect(shell).toHaveAttribute("data-sidebar-peek", "false"));
    expect(shell).toHaveAttribute("data-sidebar-open", "false");
    expect(sidebar).toHaveAttribute("inert");
    expect(useUIStore.getState().sidebarCollapsed).toBe(true);
  });

  it("lets the preview cover the title bar, and stays open over Back and Forward", async () => {
    const user = renderApp();
    await findHeading("Pictures");
    const shell = screen.getByRole("banner").parentElement;
    await user.click(screen.getByRole("button", { name: "Collapse sidebar" }));
    const expand = screen.getByRole("button", { name: "Expand sidebar" });
    const back = screen.getByRole("button", { name: "Back" });
    await user.unhover(expand);

    // History beside the collapsed toggle never opens the preview by itself.
    await user.hover(back);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(shell).toHaveAttribute("data-sidebar-peek", "false");
    expect(shell).toHaveAttribute("data-sidebar-over-titlebar", "false");

    await user.hover(expand);
    await waitFor(() => expect(shell).toHaveAttribute("data-sidebar-peek", "true"));
    // The breadcrumb goes behind the panel while it shows.
    expect(shell).toHaveAttribute("data-sidebar-over-titlebar", "true");

    // Resting on Back, now at the panel's right edge, keeps it open.
    await user.hover(back);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(shell).toHaveAttribute("data-sidebar-peek", "true");

    await user.unhover(back);
    await waitFor(() => expect(shell).toHaveAttribute("data-sidebar-peek", "false"));
    // Still covering the title bar until the panel has slid away.
    await waitFor(() => expect(shell).toHaveAttribute("data-sidebar-over-titlebar", "false"));
  });

  it("pins a peeked sidebar open when its toggle is clicked", async () => {
    const user = renderApp();
    await findHeading("Pictures");

    await user.click(screen.getByRole("button", { name: "Collapse sidebar" }));
    const expand = screen.getByRole("button", { name: "Expand sidebar" });
    await user.unhover(expand);
    await user.hover(expand);
    await waitFor(() => expect(useUIStore.getState().sidebarPeek).toBe(true));
    await user.click(expand);

    expect(useUIStore.getState().sidebarCollapsed).toBe(false);
    expect(useUIStore.getState().sidebarPeek).toBe(false);
    expect(screen.getByRole("banner").parentElement).toHaveAttribute("data-sidebar-open", "true");
    expect(screen.getByRole("complementary", { name: "Sidebar" })).not.toHaveAttribute(
      "aria-hidden",
    );
  });

  it("resizes through the sidebar border, clamps the width and keeps it across toggles", async () => {
    const user = renderApp();
    await findHeading("Pictures");
    const handle = screen.getByRole("separator", { name: "Resize sidebar" });
    expect(handle).toHaveAttribute("aria-valuemin", "200");
    expect(handle).toHaveAttribute("aria-valuemax", "400");
    fireEvent.pointerDown(handle, { button: 0, pointerId: 7, clientX: 224 });
    fireEvent.pointerMove(handle, { pointerId: 7, clientX: 550 });
    await waitFor(() => expect(handle).toHaveAttribute("aria-valuenow", "400"));
    // Tracking previews the layout without persisting or rerendering the app shell per move.
    expect(useUIStore.getState().sidebarWidth).toBe(224);
    fireEvent.pointerUp(handle, { pointerId: 7, clientX: 550 });
    expect(handle).toHaveAttribute("aria-valuenow", "400");
    expect(useUIStore.getState().sidebarWidth).toBe(400);
    expect(localStorage.getItem("kova-ui")).toContain('"sidebarWidth":400');
    expect(
      screen.getByRole("banner").parentElement?.style.getPropertyValue("--sidebar-width"),
    ).toBe("400px");
    await user.click(screen.getByRole("button", { name: "Collapse sidebar" }));
    expect(screen.queryByRole("separator", { name: "Resize sidebar" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Expand sidebar" }));
    expect(screen.getByRole("separator", { name: "Resize sidebar" })).toHaveAttribute(
      "aria-valuenow",
      "400",
    );
  });

  it("resizes from the keyboard with steps and minimum/maximum shortcuts", async () => {
    const user = renderApp();
    await findHeading("Pictures");
    const handle = screen.getByRole("separator", { name: "Resize sidebar" });
    await user.click(handle);
    await user.keyboard("{End}{ArrowRight}");
    expect(handle).toHaveAttribute("aria-valuenow", "400");
    await user.keyboard("{Home}{ArrowLeft}{ArrowRight}{Shift>}{ArrowRight}{/Shift}");
    expect(handle).toHaveAttribute("aria-valuenow", "260");
    expect(useUIStore.getState().sidebarWidth).toBe(260);
  });

  it.each(["pointerCancel", "lostPointerCapture"] as const)(
    "cancels a resize on %s",
    async (event) => {
      renderApp();
      await findHeading("Pictures");
      const handle = screen.getByRole("separator", { name: "Resize sidebar" });
      fireEvent.pointerDown(handle, { button: 0, pointerId: 7, clientX: 224 });
      fireEvent.pointerMove(handle, { pointerId: 7, clientX: 350 });
      fireEvent[event](handle, { pointerId: 7 });
      expect(useUIStore.getState().sidebarWidth).toBe(224);
      expect(handle).toHaveAttribute("aria-valuenow", "224");
      expect(screen.getByRole("banner").parentElement).not.toHaveAttribute("data-sidebar-resizing");
    },
  );

  it("lets Escape cancel a resize and ignores a second pointer", async () => {
    renderApp();
    await findHeading("Pictures");
    const handle = screen.getByRole("separator", { name: "Resize sidebar" });
    fireEvent.pointerDown(handle, { button: 0, pointerId: 7, clientX: 224 });
    fireEvent.pointerDown(handle, { button: 0, pointerId: 8, clientX: 224 });
    fireEvent.pointerMove(handle, { pointerId: 8, clientX: 400 });
    fireEvent.pointerUp(handle, { pointerId: 8, clientX: 400 });
    expect(useUIStore.getState().sidebarWidth).toBe(224);
    expect(screen.getByRole("banner").parentElement).toHaveAttribute("data-sidebar-resizing");
    fireEvent.keyDown(handle, { key: "Escape" });
    expect(screen.getByRole("banner").parentElement).not.toHaveAttribute("data-sidebar-resizing");
    expect(useUIStore.getState().sidebarWidth).toBe(224);
  });

  it("opens Settings from the menu and switches the theme there", async () => {
    const user = renderApp();
    await findHeading("Pictures");

    await user.click(screen.getByRole("button", { name: "Main menu" }));
    await user.click(await screen.findByRole("menuitem", { name: /Settings/ }));

    const dialog = await screen.findByRole("dialog", { name: "Settings" });
    await user.click(within(dialog).getByRole("combobox", { name: "Appearance" }));
    await user.click(await screen.findByRole("option", { name: "Dark" }));

    await waitFor(() => {
      expect(document.documentElement).toHaveClass("dark");
    });
    expect(useUIStore.getState().theme).toBe("dark");

    await user.click(within(dialog).getByRole("combobox", { name: "Appearance" }));
    await user.click(await screen.findByRole("option", { name: "Light" }));

    await waitFor(() => {
      expect(document.documentElement).not.toHaveClass("dark");
    });
  });

  it("opens About Kova from the menu with the logo and version", async () => {
    const user = renderApp();
    await findHeading("Pictures");

    await user.click(screen.getByRole("button", { name: "Main menu" }));
    await user.click(await screen.findByRole("menuitem", { name: /About Kova/ }));

    const dialog = await screen.findByRole("dialog", { name: "About Kova" });
    expect(dialog.querySelector('img[src="/kova.svg"]')).not.toBeNull();
    expect(await within(dialog).findByText(/^Version \d+\.\d+\.\d+/)).toBeInTheDocument();

    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
  });

  it("opens Settings with Ctrl+, and closes it with Escape", async () => {
    const user = renderApp();
    await findHeading("Pictures");

    await user.keyboard("{Control>},{/Control}");
    expect(await screen.findByRole("dialog", { name: "Settings" })).toBeInTheDocument();

    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
  });

  it("zooms the grid with Ctrl+scroll and pinch (ctrl+wheel) without scrolling the page", async () => {
    renderApp();
    await findHeading("Pictures");
    const grid = screen.getByRole("region", { name: "Pictures" });
    const before = useUIStore.getState().thumbnailSize;

    const zoomIn = new WheelEvent("wheel", { ctrlKey: true, deltaY: -100, cancelable: true });
    grid.dispatchEvent(zoomIn);
    expect(zoomIn.defaultPrevented).toBe(true);
    expect(useUIStore.getState().thumbnailSize).toBeGreaterThan(before);

    const larger = useUIStore.getState().thumbnailSize;
    grid.dispatchEvent(new WheelEvent("wheel", { ctrlKey: true, deltaY: 200, cancelable: true }));
    expect(useUIStore.getState().thumbnailSize).toBeLessThan(larger);

    const plain = new WheelEvent("wheel", { deltaY: 100, cancelable: true });
    const unchanged = useUIStore.getState().thumbnailSize;
    grid.dispatchEvent(plain);
    expect(plain.defaultPrevented).toBe(false);
    expect(useUIStore.getState().thumbnailSize).toBe(unchanged);
  });

  it("zooms the grid with Ctrl + / - and resets with Ctrl 0", async () => {
    const user = renderApp();
    await findHeading("Pictures");
    const before = useUIStore.getState().thumbnailSize;

    await user.keyboard("{Control>}={/Control}");
    expect(useUIStore.getState().thumbnailSize).toBeGreaterThan(before);

    await user.keyboard("{Control>}-{-}{/Control}");
    expect(useUIStore.getState().thumbnailSize).toBeLessThan(before);

    await user.keyboard("{Control>}0{/Control}");
    expect(useUIStore.getState().thumbnailSize).toBe(before);
  });

  it("puts open-folder and grid zoom in the main menu, next to the sidebar button", async () => {
    const user = renderApp();
    await findHeading("Pictures");

    const menu = screen.getByRole("button", { name: "Main menu" });
    const sidebar = screen.getByRole("button", { name: "Collapse sidebar" });
    expect(menu.compareDocumentPosition(sidebar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    await user.click(menu);
    expect(await screen.findByRole("menuitem", { name: /Open folder/ })).toBeInTheDocument();
    expect(screen.getByLabelText("Current grid zoom")).toHaveTextContent("100%");

    const before = useUIStore.getState().thumbnailSize;
    await user.click(screen.getByRole("menuitem", { name: /Zoom in/ }));
    expect(useUIStore.getState().thumbnailSize).toBeGreaterThan(before);
    expect(screen.getByLabelText("Current grid zoom")).not.toHaveTextContent("100%");

    await user.click(screen.getByRole("menuitem", { name: /Reset zoom/ }));
    expect(useUIStore.getState().thumbnailSize).toBe(before);

    await user.click(screen.getByRole("menuitem", { name: /Open folder/ }));
    expect(chooseFolder).toHaveBeenCalled();
  });

  it("has a single top bar: the folder name lives in the header, with no pin button and no second title row", async () => {
    renderApp();
    await findHeading("Pictures");

    const header = screen.getByRole("banner");
    expect(within(header).getByRole("heading", { level: 1, name: "Pictures" })).toBeInTheDocument();
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.queryByText("Kova")).not.toBeInTheDocument();

    // The pin button is hidden until it has a new place; pinning still works from the sidebar.
    expect(within(header).queryByRole("button", { name: /pin this folder/i })).toBeNull();
  });

  describe("a long breadcrumb", () => {
    const deep = "/home/user/Pictures/Family holidays/Summer in the mountains/Day trips/Lake";

    // jsdom has no layout: give the breadcrumb a width so the app can decide what fits.
    let widthSpy: { mockRestore: () => void } | null = null;
    function narrowBreadcrumb(width: number) {
      widthSpy = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (
        this: HTMLElement,
      ) {
        return this.getAttribute("aria-label") === "Breadcrumb" ? width : 0;
      });
    }

    function openDeepFolder() {
      useUIStore.setState({ currentFolder: deep, history: [deep], historyIndex: 0 });
      return renderApp();
    }

    // Empty folders for every segment the tests can land on.
    const outside = "/mnt/media";
    const shown = [deep, `${data.pictures}/Family holidays`, outside];
    beforeEach(() => {
      for (const path of shown) data.listings[path] = { path, folders: [], images: [] };
    });
    afterEach(() => {
      widthSpy?.mockRestore();
      widthSpy = null;
      for (const path of shown) delete data.listings[path];
    });

    it("folds the middle folders into a menu when the path does not fit", async () => {
      narrowBreadcrumb(300);
      const user = openDeepFolder();

      const breadcrumb = await screen.findByRole("navigation", { name: "Breadcrumb" });
      expect(await within(breadcrumb).findByRole("button", { name: "Home" })).toBeInTheDocument();
      expect(
        within(breadcrumb).getByRole("heading", { level: 1, name: "Lake" }),
      ).toBeInTheDocument();
      expect(within(breadcrumb).queryByRole("button", { name: "Family holidays" })).toBeNull();

      await user.click(
        within(breadcrumb).getByRole("button", { name: /^Show \d+ more folders?$/ }),
      );
      const item = await screen.findByRole("menuitem", { name: "Family holidays" });
      expect(item).toBeInTheDocument();
      expect(screen.queryByRole("menuitem", { name: "Lake" })).toBeNull();

      await user.click(item);
      expect(
        await screen.findByRole("heading", { level: 1, name: "Family holidays" }),
      ).toBeInTheDocument();
    });

    it("writes a path outside the home folder from the root without a doubled slash", async () => {
      useUIStore.setState({ currentFolder: outside, history: [outside], historyIndex: 0 });
      renderApp();

      const breadcrumb = await screen.findByRole("navigation", { name: "Breadcrumb" });
      expect(await within(breadcrumb).findByRole("button", { name: "/" })).toBeInTheDocument();
      expect(breadcrumb).toHaveTextContent("/mnt/media");
      expect(breadcrumb.textContent).not.toContain("//");
    });

    it("shows every folder when there is room", async () => {
      narrowBreadcrumb(900);
      openDeepFolder();

      const breadcrumb = await screen.findByRole("navigation", { name: "Breadcrumb" });
      expect(
        within(breadcrumb).getByRole("button", { name: "Family holidays" }),
      ).toBeInTheDocument();
      expect(within(breadcrumb).queryByRole("button", { name: /more folders?$/ })).toBeNull();
    });
  });

  it("caps the first paint of a huge folder until the grid can virtualize", async () => {
    useUIStore.setState({
      currentFolder: data.many,
      history: [data.many],
      historyIndex: 0,
    });

    renderApp();

    await findHeading("Many");
    const tiles = await screen.findAllByRole("button", { name: /^photo-/ });
    expect(tiles.length).toBeLessThanOrEqual(80);
  });

  it("dims an empty folder card without hiding it, until it is selected", async () => {
    useUIStore.setState({
      currentFolder: "/home/user/Albums",
      history: ["/home/user/Albums"],
    });
    const user = renderApp();
    await findHeading("Albums");
    const blank = screen.getByRole("button", { name: "Folder Blank" });
    const full = screen.getByRole("button", { name: "Folder Screenshots" });

    await waitFor(() => expect(blank).toHaveAttribute("data-dimmed"));
    expect(blank).toHaveTextContent("Empty");
    expect(await screen.findByText("1 photo")).toBeInTheDocument();
    expect(full).not.toHaveAttribute("data-dimmed");

    await user.keyboard("{Control>}");
    await user.click(blank);
    await user.keyboard("{/Control}");

    expect(blank).not.toHaveAttribute("data-dimmed");
    // Selection outlines the folder's silhouette.
    expect(within(blank).getByTestId("folder-selected-outline")).toBeInTheDocument();
  });

  it("hides empty folders from the main menu and shows them again from the gallery menu", async () => {
    useUIStore.setState({
      currentFolder: "/home/user/Albums",
      history: ["/home/user/Albums"],
    });
    const user = renderApp();
    const blank = await screen.findByRole("button", { name: "Folder Blank" });
    await user.keyboard("{Control>}");
    await user.click(blank);
    await user.keyboard("{/Control}");
    act(() => useUIStore.getState().setFocusedPath("/home/user/Albums/Blank"));

    await user.click(screen.getByRole("button", { name: "Main menu" }));
    const showEmpty = await screen.findByRole("menuitemcheckbox", { name: "Show empty folders" });
    expect(screen.getAllByRole("menuitemcheckbox").map((item) => item.textContent)).toEqual([
      expect.stringMatching(/^Masonry layout/),
      expect.stringMatching(/^Flat view/),
      "Show empty folders",
    ]);
    expect(showEmpty).toBeChecked();
    await user.click(showEmpty);

    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Folder Blank" })).not.toBeInTheDocument(),
    );
    expect(screen.getByRole("button", { name: "Folder Screenshots" })).toBeInTheDocument();
    expect(useUIStore.getState().selectedPaths).toEqual([]);
    expect(useUIStore.getState().focusedPath).not.toBe("/home/user/Albums/Blank");
    expect(JSON.parse(localStorage.getItem("kova-ui") ?? "{}")).toMatchObject({
      state: { showEmptyFolders: false },
    });

    fireEvent.contextMenu(screen.getByRole("main"));
    const contextToggle = await screen.findByRole("menuitemcheckbox", {
      name: "Show empty folders",
    });
    expect(
      screen
        .getAllByRole("menuitemcheckbox")
        .slice(-2)
        .map((item) => item.textContent),
    ).toEqual(["Flat viewCtrl+1", "Show empty folders"]);
    expect(contextToggle).not.toBeChecked();
    await user.click(contextToggle);
    expect(await screen.findByRole("button", { name: "Folder Blank" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Main menu" }));
    expect(
      await screen.findByRole("menuitemcheckbox", { name: "Show empty folders" }),
    ).toBeChecked();
  });

  it("shows the real shortcuts in the main menu, and only they run its items", async () => {
    const user = renderApp();
    await findHeading("Pictures");
    await user.click(screen.getByRole("button", { name: "Main menu" }));
    expect(
      await screen.findByRole("menuitem", { name: /^Open folder… *Ctrl\+O$/ }),
    ).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /^New folder…$/ })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /^Zoom in *Ctrl \+$/ })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /^Settings… *Ctrl\+,$/ })).toBeInTheDocument();
    expect(
      screen.getByRole("menuitem", { name: /^Keyboard shortcuts *Ctrl\+\/$/ }),
    ).toBeInTheDocument();

    // A bare "," is the menu's type-to-jump, not Settings.
    await user.keyboard(",");
    expect(useUIStore.getState().settingsOpen).toBe(false);
    await user.keyboard("{Control>},{/Control}");
    await waitFor(() => expect(useUIStore.getState().settingsOpen).toBe(true));
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("labels the main menu button without a hover tooltip", async () => {
    const user = renderApp();
    await findHeading("Pictures");
    const menu = screen.getByRole("button", { name: "Main menu" });
    await user.hover(menu);
    // Other title bar controls still use the shared 350 ms tooltip delay.
    await act(async () => new Promise((resolve) => window.setTimeout(resolve, 450)));
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
    await user.click(menu);
    expect(await screen.findByRole("menuitem", { name: /^Open folder/ })).toBeInTheDocument();
    // Refresh is F5 only; it has no menu or palette entry (2026-12-11).
    expect(screen.queryByRole("menuitem", { name: /^Refresh/ })).not.toBeInTheDocument();
  });

  it("rechecks hidden empty trees on F5", async () => {
    useUIStore.setState({
      currentFolder: "/home/user/Albums",
      history: ["/home/user/Albums"],
      showEmptyFolders: false,
    });
    const user = renderApp();
    await findHeading("Albums");
    await waitFor(() =>
      expect(folderHasMedia).toHaveBeenCalledWith("/home/user/Albums/Blank", false),
    );
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Folder Blank" })).not.toBeInTheDocument(),
    );

    // A photo was added several levels below Blank by another application.
    const original = vi.mocked(folderHasMedia).getMockImplementation();
    onTestFinished(() => {
      if (original) vi.mocked(folderHasMedia).mockImplementation(original);
    });
    vi.mocked(folderHasMedia).mockResolvedValue(true);
    await user.keyboard("{F5}");
    expect(await screen.findByRole("button", { name: "Folder Blank" })).toBeInTheDocument();
  });

  it("shows a folder's photos as prints inside its card, with its name and counts", async () => {
    useUIStore.setState({
      currentFolder: "/home/user/Albums",
      history: ["/home/user/Albums"],
    });
    renderApp();
    await findHeading("Albums");
    const full = screen.getByRole("button", { name: "Folder Screenshots" });
    const blank = screen.getByRole("button", { name: "Folder Blank" });

    await waitFor(() => expect(full).toHaveAttribute("data-folder-previews", "1"));
    const preview = full.querySelector("img");
    expect(preview?.getAttribute("src")).toMatch(/^thumb:\/\/localhost\/(256|512)\/.+\?v=500$/);
    expect(full).toHaveTextContent("Screenshots");
    expect(full).toHaveTextContent("1 photo");
    expect(screen.queryByTestId("folder-selected-outline")).toBeNull();
    // A folder with nothing to preview is an empty folder.
    await waitFor(() => expect(blank).toHaveTextContent("Empty"));
    expect(blank).not.toHaveAttribute("data-folder-previews");
    expect(blank.querySelector("img")).toBeNull();
  });

  it("shows an empty state for a folder with no images or subfolders", async () => {
    useUIStore.setState({
      currentFolder: "/home/user/Empty",
      history: ["/home/user/Empty"],
      historyIndex: 0,
    });

    renderApp();

    expect(
      await screen.findByRole("heading", { name: "This folder is empty" }),
    ).toBeInTheDocument();
  });

  it("shows a recoverable error when a folder cannot be read", async () => {
    useUIStore.setState({
      currentFolder: "/home/user/Gone",
      history: ["/home/user/Gone"],
      historyIndex: 0,
    });

    const user = renderApp();

    expect(await screen.findByText("This folder could not be opened")).toBeInTheDocument();
    expect(screen.getByText("This location no longer exists.")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(listFolder).toHaveBeenCalledWith(
      "/home/user/Gone",
      {
        key: "name",
        direction: "asc",
      },
      false,
    );
  });
});

describe("viewer", () => {
  // Name order is beach, IMG_2, IMG_10; "first" is IMG_2, the one the helper clicks.
  async function openFirstPhoto() {
    const user = renderApp();
    await findHeading("Pictures");
    const tile = await screen.findByRole("button", { name: /^IMG_2\.jpg/ });
    await user.click(tile);
    const viewer = await screen.findByRole("dialog", { name: "Viewing IMG_2.jpg" });
    return { user, viewer, tile };
  }

  it("opens a photo with a single click and serves it through media://", async () => {
    const { viewer } = await openFirstPhoto();

    const image = within(viewer).getByRole("img", { name: "IMG_2.jpg" });
    expect(image.getAttribute("src")).toMatch(/^media:\/\/localhost\/[\w-]+\?v=3000$/);
  });

  it("names the open photo in the title bar's breadcrumb", async () => {
    await openFirstPhoto();

    const breadcrumb = screen.getByRole("navigation", { name: "Breadcrumb" });
    expect(within(breadcrumb).getByRole("button", { name: "Home" })).toBeInTheDocument();
    expect(within(breadcrumb).getByRole("button", { name: "Pictures" })).toBeInTheDocument();
    expect(within(breadcrumb).getByText("IMG_2.jpg")).toHaveAttribute("aria-current", "page");
  });

  it("turns the title bar into the photo's: its tools instead of sort", async () => {
    const { user } = await openFirstPhoto();
    const header = screen.getByRole("banner");

    expect(screen.queryByRole("group", { name: "View" })).toBeNull();
    expect(within(header).queryByRole("button", { name: /^Sort photos/ })).toBeNull();
    for (const name of ["Edit", "Image info"]) {
      expect(within(header).getByRole("button", { name })).toBeInTheDocument();
    }
    // Back to grid stays on the photo, top left.
    expect(within(header).queryByRole("button", { name: "Back to grid" })).toBeNull();

    await user.keyboard("{Escape}");

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(within(header).getByRole("button", { name: /^Sort photos/ })).toBeInTheDocument();
    expect(within(header).queryByRole("button", { name: "Rotate left" })).toBeNull();
  });

  it("disables the sidebar toggle while a photo is open", async () => {
    const { user } = await openFirstPhoto();
    expect(screen.getByRole("button", { name: /sidebar/i })).toBeDisabled();
    const sidebar = document.getElementById("app-sidebar");
    expect(sidebar).toHaveAttribute("inert");
    expect(sidebar).toHaveAttribute("aria-hidden", "true");

    await user.keyboard("{Escape}");

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: /sidebar/i })).toBeEnabled();
    expect(sidebar).not.toHaveAttribute("inert");
    expect(sidebar).not.toHaveAttribute("aria-hidden");
  });

  it.each([false, true])(
    "temporarily hides the sidebar and restores its saved state (collapsed: %s)",
    async (collapsed) => {
      const user = renderApp();
      await findHeading("Pictures");
      if (collapsed) await user.click(screen.getByRole("button", { name: "Collapse sidebar" }));
      act(() => useUIStore.getState().setSidebarWidth(310));
      const sidebar = document.getElementById("app-sidebar");
      const shell = screen.getByRole("banner").parentElement;
      const nav = sidebar?.querySelector("nav");
      // Everything saved except recent photos, which viewing adds to.
      const saved = () => {
        const { state } = JSON.parse(localStorage.getItem("kova-ui") ?? "{}") as {
          state: Record<string, unknown>;
        };
        return { ...state, recentPhotos: undefined };
      };
      const preferences = saved();

      // Repeated entry, photo navigation and both close routes keep the same preference.
      for (const closeWithEscape of [true, false]) {
        await user.click(screen.getByRole("button", { name: /^IMG_2\.jpg/ }));
        const viewer = await screen.findByRole("dialog", { name: "Viewing IMG_2.jpg" });
        expect(shell).toHaveAttribute("data-sidebar-open", "false");
        expect(shell).toHaveAttribute("data-gallery-sidebar-open", String(!collapsed));
        expect(sidebar).toHaveAttribute("inert");
        expect(screen.getByRole("button", { name: "Expand sidebar" })).toHaveAttribute(
          "aria-expanded",
          "false",
        );
        expect(screen.queryByRole("separator", { name: "Resize sidebar" })).toBeNull();
        await user.click(within(viewer).getByRole("button", { name: "Next image" }));
        expect(shell).toHaveAttribute("data-sidebar-open", "false");
        if (closeWithEscape) await user.keyboard("{Escape}");
        else await user.click(screen.getByRole("button", { name: "Back to grid" }));

        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
        expect(shell).toHaveAttribute("data-sidebar-open", String(!collapsed));
        expect(shell?.style.getPropertyValue("--sidebar-width")).toBe("310px");
        expect(sidebar?.querySelector("nav")).toBe(nav);
        expect(screen.getByRole("button", { name: /sidebar/i })).toHaveAttribute(
          "aria-expanded",
          String(!collapsed),
        );
        expect(useUIStore.getState().sidebarCollapsed).toBe(collapsed);
        expect(saved()).toEqual(preferences);
        if (collapsed) expect(sidebar).toHaveAttribute("inert");
        else expect(sidebar).not.toHaveAttribute("inert");
      }
    },
  );

  it("ignores Browse and Layout shortcuts and disables Browse in the viewer", async () => {
    const { user } = await openFirstPhoto();
    await user.keyboard("{Control>}12{/Control}");
    expect(useUIStore.getState().viewMode).toBe("folders");
    expect(useUIStore.getState().layout).toBe("grid");

    await user.click(screen.getByRole("button", { name: "Main menu" }));
    expect(await screen.findByRole("menuitemcheckbox", { name: /^Flat view/ })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });

  it("opens the info panel from the title bar's info button", async () => {
    const { user, viewer } = await openFirstPhoto();
    const info = screen.getByRole("button", { name: "Image info" });
    const panel = within(viewer).getByLabelText("Image info", { selector: "aside" });
    expect(info).toHaveAttribute("aria-pressed", "false");
    expect(panel).toHaveAttribute("inert");

    await user.click(info);

    expect(info).toHaveAttribute("aria-pressed", "true");
    expect(panel).not.toHaveAttribute("inert");
  });

  it("gathers the zoom controls on one island, with no fit button", async () => {
    const { viewer } = await openFirstPhoto();

    const island = within(viewer).getByRole("group", { name: "Zoom" });
    expect(within(island).getByRole("button", { name: "Zoom out" })).toBeInTheDocument();
    expect(within(island).getByRole("button", { name: "Zoom in" })).toBeInTheDocument();
    expect(within(island).getByLabelText("Zoom level")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Fit to window" })).toBeNull();
  });

  // The photo counter ("2 / 3") is disabled on purpose, not removed: see the note in `Viewer.tsx`.
  // If it comes back, so does an assertion here that it shows the photo's place in the folder.
  it("shows no photo counter for now", async () => {
    const { viewer } = await openFirstPhoto();

    expect(within(viewer).queryByText("2 / 3")).toBeNull();
  });

  it("moves the Next arrow and the zoom island out of the way of the info card", async () => {
    const { user, viewer } = await openFirstPhoto();
    const next = within(viewer).getByRole("button", { name: "Next image" });
    const island = within(viewer).getByRole("group", { name: "Zoom" });
    // jsdom has no layout, so the shift is checked as the class that carries it.
    const shifted = (element: HTMLElement) => element.className.includes("-translate-x-[20.75rem]");
    expect(shifted(next)).toBe(false);
    expect(shifted(island)).toBe(false);

    await user.click(screen.getByRole("button", { name: "Image info" }));

    expect(shifted(next)).toBe(true);
    expect(shifted(island)).toBe(true);
    // The arrow on the left has nothing to dodge.
    expect(shifted(within(viewer).getByRole("button", { name: "Previous image" }))).toBe(false);

    await user.click(screen.getByRole("button", { name: "Image info" }));

    expect(shifted(next)).toBe(false);
  });

  it("follows the breadcrumb as the photo changes", async () => {
    const { user } = await openFirstPhoto();

    await user.keyboard("{ArrowRight}");

    await screen.findByRole("dialog", { name: "Viewing IMG_10.jpg" });
    const breadcrumb = screen.getByRole("navigation", { name: "Breadcrumb" });
    expect(within(breadcrumb).getByText("IMG_10.jpg")).toHaveAttribute("aria-current", "page");
    expect(within(breadcrumb).queryByText("IMG_2.jpg")).toBeNull();
  });

  it("closes the viewer from the breadcrumb's folder", async () => {
    const { user } = await openFirstPhoto();

    const breadcrumb = screen.getByRole("navigation", { name: "Breadcrumb" });
    await user.click(within(breadcrumb).getByRole("button", { name: "Pictures" }));

    await findHeading("Pictures");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("zooms the photo in and out with the scroll wheel", async () => {
    const { viewer } = await openFirstPhoto();
    const image = within(viewer).getByRole("img", { name: "IMG_2.jpg" });
    Object.defineProperties(image, {
      naturalWidth: { configurable: true, value: 800 },
      naturalHeight: { configurable: true, value: 600 },
    });
    fireEvent.load(image);
    const level = within(viewer).getByLabelText("Zoom level");
    await waitFor(() => expect(level).toHaveTextContent("100%"));

    const zoomIn = new WheelEvent("wheel", { deltaY: -100, cancelable: true, bubbles: true });
    act(() => image.dispatchEvent(zoomIn));
    expect(zoomIn.defaultPrevented).toBe(true);
    expect(level).toHaveTextContent("128%");

    act(() =>
      image.dispatchEvent(
        new WheelEvent("wheel", { deltaY: 100, cancelable: true, bubbles: true }),
      ),
    );
    expect(level).toHaveTextContent("100%");
  });

  it("opens a photo from the keyboard with Enter", async () => {
    const user = renderApp();
    await findHeading("Pictures");

    await user.click(screen.getByRole("region", { name: "Pictures" }));
    await user.keyboard("{ArrowRight}{Enter}");

    expect(await screen.findByRole("dialog", { name: "Viewing beach.jpg" })).toBeInTheDocument();
  });

  it("selects without opening on Ctrl+click", async () => {
    const user = renderApp();
    await findHeading("Pictures");

    await user.keyboard("{Control>}");
    await user.click(await screen.findByRole("button", { name: /^beach\.jpg/ }));
    await user.keyboard("{/Control}");

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByText("1 item selected")).toBeInTheDocument();
  });

  it("opens once, not twice, on a double-click", async () => {
    const user = renderApp();
    await findHeading("Pictures");

    await user.dblClick(await screen.findByRole("button", { name: /^beach\.jpg/ }));

    expect(await screen.findByRole("dialog", { name: "Viewing beach.jpg" })).toBeInTheDocument();
  });

  it("shows the grid's thumbnail instantly, sized where the full image will land", async () => {
    const { viewer } = await openFirstPhoto();

    const placeholder = within(viewer).getByTestId("viewer-placeholder");
    expect(placeholder.getAttribute("src")).toMatch(
      /^thumb:\/\/localhost\/(256|512)\/[\w-]+\?v=3000$/,
    );
    // IMG_2 is 800 × 600; at this window size it is drawn at its own size.
    expect(placeholder).toHaveStyle({ width: "800px", height: "600px" });

    fireEvent.load(placeholder);
    expect(within(viewer).queryByText("Loading image…")).not.toBeInTheDocument();
  });

  it("draws a plain background by default and a blurred thumbnail when chosen", async () => {
    const { viewer, user } = await openFirstPhoto();
    expect(within(viewer).queryByTestId("viewer-backdrop")).not.toBeInTheDocument();
    await user.keyboard("{Escape}");

    act(() => useUIStore.getState().setViewerBackdrop("blur"));
    await user.click(await screen.findByRole("button", { name: /^IMG_2\.jpg/ }));
    const reopened = await screen.findByRole("dialog", { name: "Viewing IMG_2.jpg" });
    const backdrop = within(reopened).getByTestId("viewer-backdrop");
    // The thumbnail the grid already cached, never the full-resolution image.
    expect(backdrop.querySelector("img")?.getAttribute("src")).toBe(
      within(reopened).getByTestId("viewer-placeholder").getAttribute("src"),
    );
  });

  it("swaps in the full image only once it is decoded", async () => {
    let finishDecode: () => void = () => undefined;
    const decode = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishDecode = resolve;
        }),
    );
    Object.defineProperty(HTMLImageElement.prototype, "decode", {
      configurable: true,
      value: decode,
    });
    try {
      const { viewer } = await openFirstPhoto();
      const full = within(viewer).getByRole("img", { name: "IMG_2.jpg" });

      fireEvent.load(full);
      expect(decode).toHaveBeenCalled();
      // Loaded but not decoded yet: the placeholder stays and the full image stays hidden.
      expect(within(viewer).getByTestId("viewer-placeholder")).toBeInTheDocument();
      expect(full.className).toContain("opacity-0");

      act(() => finishDecode());

      await waitFor(() =>
        expect(within(viewer).queryByTestId("viewer-placeholder")).not.toBeInTheDocument(),
      );
      expect(full.className).toContain("opacity-100");
    } finally {
      delete (HTMLImageElement.prototype as unknown as { decode?: unknown }).decode;
    }
  });

  it("closes with Escape without having checked the photo", async () => {
    const { user, tile } = await openFirstPhoto();

    await user.keyboard("{Escape}");

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
    expect(tile).toHaveAttribute("aria-pressed", "false");
    await waitFor(() => expect(screen.queryByText(/items? selected/)).not.toBeInTheDocument());
    expect(useUIStore.getState().focusedPath).toBe(`${data.pictures}/IMG_2.jpg`);
  });

  it("closes with Backspace and the back button", async () => {
    const { user } = await openFirstPhoto();
    await user.keyboard("{Backspace}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    await user.keyboard("{Enter}");
    const viewer = await screen.findByRole("dialog");
    await user.click(within(viewer).getByRole("button", { name: "Back to grid" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("steps through photos without wrapping at either end", async () => {
    // Name order is beach, IMG_2, IMG_10; the viewer opens on IMG_2.
    const { user } = await openFirstPhoto();

    await user.keyboard("{ArrowRight}");
    expect(await screen.findByRole("dialog", { name: "Viewing IMG_10.jpg" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Next image" })).not.toBeInTheDocument();

    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("dialog", { name: "Viewing IMG_10.jpg" })).toBeInTheDocument();

    await user.keyboard("{PageUp}");
    expect(await screen.findByRole("dialog", { name: "Viewing IMG_2.jpg" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Previous image" }));
    expect(await screen.findByRole("dialog", { name: "Viewing beach.jpg" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Previous image" })).not.toBeInTheDocument();

    await user.keyboard("{ArrowLeft}");
    expect(screen.getByRole("dialog", { name: "Viewing beach.jpg" })).toBeInTheDocument();
  });

  it("moves grid focus (not selection) with the viewer so closing returns to the shown photo", async () => {
    const { user } = await openFirstPhoto();

    await user.keyboard("{ArrowRight}{Escape}");

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(useUIStore.getState().focusedPath).toBe(`${data.pictures}/IMG_10.jpg`);
    expect(useUIStore.getState().selectedPaths).toEqual([]);
  });

  it("toggles the info panel with I and shows known details", async () => {
    const { user, viewer } = await openFirstPhoto();

    const panel = within(viewer).getByLabelText("Image info", { selector: "aside" });
    expect(panel).toHaveAttribute("inert");

    await user.keyboard("i");

    await waitFor(() => expect(panel).not.toHaveAttribute("inert"));
    expect(within(panel).getByText("800 × 600")).toBeInTheDocument();
    expect(within(panel).getByText("100 B")).toBeInTheDocument();
    expect(within(panel).getByText("/home/user/Pictures/IMG_2.jpg")).toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: /Copy path/ })).toBeInTheDocument();

    await user.keyboard("i");
    await waitFor(() => expect(panel).toHaveAttribute("inert"));
  });

  it("closes the info panel with Escape before leaving the photo", async () => {
    const { user, viewer } = await openFirstPhoto();
    const panel = within(viewer).getByLabelText("Image info", { selector: "aside" });

    await user.keyboard("i");
    await waitFor(() => expect(panel).not.toHaveAttribute("inert"));

    await user.keyboard("{Escape}");
    await waitFor(() => expect(panel).toHaveAttribute("inert"));
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("shows camera, lens and exposure details when the file has them", async () => {
    const { user, viewer } = await openFirstPhoto();
    await user.keyboard("i");
    const panel = within(viewer).getByLabelText("Image info", { selector: "aside" });

    expect(await within(panel).findByText("Fujifilm X-T5")).toBeInTheDocument();
    expect(within(panel).getByText("XF35mmF1.4 R")).toBeInTheDocument();
    expect(within(panel).getByText("35 mm")).toBeInTheDocument();
    expect(within(panel).getByText("ƒ/1.4")).toBeInTheDocument();
    expect(within(panel).getByText("1/250 s")).toBeInTheDocument();
    expect(within(panel).getByText("ISO 400")).toBeInTheDocument();
  });

  it("omits camera fields entirely for a photo without EXIF", async () => {
    const { user, viewer } = await openFirstPhoto();
    await user.keyboard("{ArrowRight}i");
    const panel = within(viewer).getByLabelText("Image info", { selector: "aside" });

    expect(await within(panel).findByText("1200 × 800")).toBeInTheDocument();
    expect(within(panel).queryByText("Camera")).not.toBeInTheDocument();
    expect(within(panel).queryByText("Lens")).not.toBeInTheDocument();
    expect(within(panel).queryByText("Shutter")).not.toBeInTheDocument();
  });

  it("shows a recoverable state when the image disappears while open", async () => {
    const user = renderApp();
    await findHeading("Pictures");

    useUIStore.getState().openViewer(`${data.pictures}/deleted-externally.jpg`);

    expect(await screen.findByText("This image is no longer available")).toBeInTheDocument();
    await user.click(
      within(screen.getByRole("alert")).getByRole("button", { name: "Back to grid" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("shows an error state when the image cannot be decoded", async () => {
    const { viewer } = await openFirstPhoto();

    fireEvent.error(within(viewer).getByRole("img", { name: "IMG_2.jpg" }));

    expect(await screen.findByText("This image can't be displayed")).toBeInTheDocument();
  });

  it("does not let grid shortcuts act while the viewer is open", async () => {
    const { user } = await openFirstPhoto();

    await user.keyboard("{Control>}a{/Control}");

    expect(useUIStore.getState().selectedPaths).toEqual([]);
  });
});

describe("selection contract (docs/interaction.md)", () => {
  const checkState = (tile: HTMLElement) =>
    tile.querySelector("[data-selection-check]")?.getAttribute("data-selection-check");

  async function setup() {
    const user = renderApp();
    await findHeading("Pictures");
    return {
      user,
      folder: screen.getByRole("button", { name: "Folder Screenshots" }),
      beach: await screen.findByRole("button", { name: /^beach\.jpg/ }),
      img2: await screen.findByRole("button", { name: /^IMG_2\.jpg/ }),
      img10: await screen.findByRole("button", { name: /^IMG_10\.jpg/ }),
    };
  }

  const ctrlClick = async (user: ReturnType<typeof userEvent.setup>, element: HTMLElement) => {
    await user.keyboard("{Control>}");
    await user.click(element);
    await user.keyboard("{/Control}");
  };

  it.each(["blur", "kova:window-pointer-left"])(
    "keeps selection, checks and keyboard focus when hover resets on %s",
    async (event) => {
      const { user, img2, beach } = await setup();
      await ctrlClick(user, img2);
      await user.keyboard("{ArrowRight}");
      const selected = useUIStore.getState().selectedPaths;
      const focused = useUIStore.getState().focusedPath;
      const active = document.activeElement;
      expect(focused).not.toBeNull();
      expect(active).toHaveAttribute("data-gallery-index");

      act(() => window.dispatchEvent(new Event(event)));

      expect(document.documentElement).toHaveAttribute("data-hover-suspended");
      expect(useUIStore.getState().selectedPaths).toEqual(selected);
      expect(useUIStore.getState().focusedPath).toBe(focused);
      expect(document.activeElement).toBe(active);
      expect(checkState(img2)).toBe("checked");
      expect(checkState(beach)).toBe("empty");
      expect(img2).toHaveAttribute("aria-pressed", "true");
    },
  );

  it("shows no check at idle or on hover, and a plain click opens without checking", async () => {
    const { user, beach, img2 } = await setup();

    expect(checkState(beach)).toBe("hidden");
    await user.hover(beach);
    expect(checkState(beach)).toBe("hidden");
    expect(beach.querySelector("[data-selection-check]")?.className).not.toContain("group-hover");

    await user.click(img2);

    expect(await screen.findByRole("dialog", { name: "Viewing IMG_2.jpg" })).toBeInTheDocument();
    expect(useUIStore.getState().selectedPaths).toEqual([]);
    expect(checkState(img2)).toBe("hidden");
  });

  it("checks only on Ctrl+click, and then every other tile shows an empty check", async () => {
    const { user, folder, beach, img2, img10 } = await setup();

    await ctrlClick(user, img2);

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(checkState(img2)).toBe("checked");
    expect(checkState(beach)).toBe("empty");
    expect(checkState(img10)).toBe("empty");
    expect(checkState(folder)).toBe("empty");
  });

  it("in selection mode a plain click selects instead of opening, and clicking again unselects", async () => {
    const { user, beach, img2, img10 } = await setup();
    await ctrlClick(user, img2);

    await user.click(beach);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(checkState(beach)).toBe("checked");
    expect(screen.getByText("2 items selected")).toBeInTheDocument();

    await user.click(img2);
    expect(checkState(img2)).toBe("empty");
    expect(screen.getByText("1 item selected")).toBeInTheDocument();

    // Unchecking the last one leaves selection mode: the next plain click opens again.
    await user.click(beach);
    expect(checkState(beach)).toBe("hidden");
    expect(checkState(img10)).toBe("hidden");
    await waitFor(() => expect(screen.queryByText(/items? selected/)).not.toBeInTheDocument());

    await user.click(img10);
    expect(await screen.findByRole("dialog", { name: "Viewing IMG_10.jpg" })).toBeInTheDocument();
  });

  it("in selection mode a plain click on a folder selects it instead of navigating", async () => {
    const { user, folder, img2 } = await setup();
    await ctrlClick(user, img2);

    await user.click(folder);

    expect(checkState(folder)).toBe("checked");
    expect(screen.getByRole("heading", { level: 1, name: "Pictures" })).toBeInTheDocument();
  });

  it("Escape clears everything and leaves selection mode", async () => {
    const { user, beach, img2 } = await setup();
    await ctrlClick(user, img2);
    await user.click(beach);

    await user.keyboard("{Escape}");

    await waitFor(() => expect(screen.queryByText(/items? selected/)).not.toBeInTheDocument());
    expect(checkState(img2)).toBe("hidden");
    expect(checkState(beach)).toBe("hidden");

    await user.click(img2);
    expect(await screen.findByRole("dialog", { name: "Viewing IMG_2.jpg" })).toBeInTheDocument();
  });

  it("Shift+click starts a selection when there is nothing to extend from", async () => {
    const { user, img2 } = await setup();

    await user.keyboard("{Shift>}");
    await user.click(img2);
    await user.keyboard("{/Shift}");

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(checkState(img2)).toBe("checked");
  });

  it("Space toggles the focused tile exactly once, and Enter still opens in selection mode", async () => {
    const { user, beach } = await setup();

    await user.click(screen.getByRole("region", { name: "Pictures" }));
    await user.keyboard("{ArrowRight} ");
    expect(checkState(beach)).toBe("checked");
    expect(screen.getByText("1 item selected")).toBeInTheDocument();

    await user.keyboard("{Enter}");
    expect(await screen.findByRole("dialog", { name: "Viewing beach.jpg" })).toBeInTheDocument();
    expect(useUIStore.getState().selectedPaths).toEqual([`${data.pictures}/beach.jpg`]);
  });
});

describe("trash and undo", () => {
  const img2 = `${data.pictures}/IMG_2.jpg`;
  const img10 = `${data.pictures}/IMG_10.jpg`;
  const beach = `${data.pictures}/beach.jpg`;

  beforeEach(() => {
    vi.mocked(trashImages).mockClear();
    vi.mocked(undoFileActions).mockClear();
  });

  async function openViewerOn(name: RegExp, title: string) {
    const user = renderApp();
    await findHeading("Pictures");
    await user.click(await screen.findByRole("button", { name }));
    await screen.findByRole("dialog", { name: title });
    return user;
  }

  it("moves the selected photos and folders to the Trash from the selection pill", async () => {
    vi.mocked(trashFolder).mockClear();
    const user = renderApp();
    await findHeading("Pictures");
    await user.keyboard("{Control>}a{/Control}");

    await user.click(await screen.findByRole("button", { name: "Move to Trash" }));

    // A selection with a folder asks first; the folder goes too.
    const confirm = await screen.findByRole("alertdialog", {
      name: "Move 3 photos and 1 folder to Trash?",
    });
    expect(trashImages).not.toHaveBeenCalled();
    await user.click(within(confirm).getByRole("button", { name: "Move to Trash" }));
    await waitFor(() => expect(trashImages).toHaveBeenCalledWith([beach, img2, img10]));
    await waitFor(() => expect(trashFolder).toHaveBeenCalledWith(data.screenshots));
    expect(await screen.findByText("Moved 3 photos and 1 folder to Trash")).toBeInTheDocument();
  });

  it("moves the viewed photo to the Trash, advances to the next one, and offers Undo", async () => {
    await openViewerOn(/^IMG_2\.jpg/, "Viewing IMG_2.jpg");
    const user = userEvent.setup();

    await user.keyboard("{Delete}");

    await waitFor(() => expect(trashImages).toHaveBeenCalledWith([img2]));
    expect(await screen.findByRole("dialog", { name: "Viewing IMG_10.jpg" })).toBeInTheDocument();
    expect(screen.getByText("Moved 1 photo to Trash")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Undo" })).toBeInTheDocument();
  });

  it("falls back to the previous photo when the last one is trashed", async () => {
    await openViewerOn(/^IMG_10\.jpg/, "Viewing IMG_10.jpg");
    const user = userEvent.setup();

    await user.keyboard("{Delete}");

    await waitFor(() => expect(trashImages).toHaveBeenCalledWith([img10]));
    expect(await screen.findByRole("dialog", { name: "Viewing IMG_2.jpg" })).toBeInTheDocument();
  });

  it("has no Trash button in the viewer: the Delete key does it", async () => {
    const user = await openViewerOn(/^beach\.jpg/, "Viewing beach.jpg");

    expect(screen.queryByRole("button", { name: "Move to Trash" })).toBeNull();

    await user.keyboard("{Delete}");

    await waitFor(() => expect(trashImages).toHaveBeenCalledWith([beach]));
  });

  it("brings the photo back and says why when the move fails", async () => {
    vi.mocked(trashImages).mockImplementationOnce(async (paths: string[]) => ({
      trashed: [],
      failed: paths.map((path) => ({
        path,
        error: { code: "trashFailed", message: "The file could not be moved to Trash." },
      })),
    }));
    await openViewerOn(/^IMG_2\.jpg/, "Viewing IMG_2.jpg");
    const user = userEvent.setup();

    await user.keyboard("{Delete}");

    expect(await screen.findByRole("alert")).toHaveTextContent("couldn't be moved to Trash");
    expect(await screen.findByRole("dialog", { name: "Viewing IMG_2.jpg" })).toBeInTheDocument();
  });

  it("undoes with the toast button and returns to the restored photo", async () => {
    await openViewerOn(/^IMG_2\.jpg/, "Viewing IMG_2.jpg");
    const user = userEvent.setup();
    await user.keyboard("{Delete}");

    await user.click(await screen.findByRole("button", { name: "Undo" }));

    await waitFor(() => expect(undoFileActions).toHaveBeenCalledWith([`tok:${img2}`]));
    expect(await screen.findByText("Restored 1 photo")).toBeInTheDocument();
    expect(await screen.findByRole("dialog", { name: "Viewing IMG_2.jpg" })).toBeInTheDocument();
  });

  it("undoes with Ctrl+Z even after the toast has gone", async () => {
    await openViewerOn(/^IMG_2\.jpg/, "Viewing IMG_2.jpg");
    const user = userEvent.setup();
    await user.keyboard("{Delete}");
    await screen.findByText("Moved 1 photo to Trash");
    act(() => useToastStore.getState().dismiss());
    // The toast animates out before it is removed.
    await waitFor(() =>
      expect(screen.queryByText("Moved 1 photo to Trash")).not.toBeInTheDocument(),
    );

    await user.keyboard("{Control>}z{/Control}");

    await waitFor(() => expect(undoFileActions).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("Restored 1 photo")).toBeInTheDocument();
  });

  it("says so when there is nothing to undo", async () => {
    const user = renderApp();
    await findHeading("Pictures");

    await user.keyboard("{Control>}z{/Control}");

    expect(await screen.findByText("Nothing to undo")).toBeInTheDocument();
    expect(undoFileActions).not.toHaveBeenCalled();
  });

  it("trashes the selection from the grid with Delete", async () => {
    const user = renderApp();
    await findHeading("Pictures");
    await user.keyboard("{Control>}");
    await user.click(await screen.findByRole("button", { name: /^IMG_2\.jpg/ }));
    await user.click(await screen.findByRole("button", { name: /^IMG_10\.jpg/ }));
    await user.keyboard("{/Control}");

    screen.getByRole("button", { name: /^IMG_2\.jpg/ }).focus();
    await user.keyboard("{Delete}");

    await waitFor(() => expect(trashImages).toHaveBeenCalledWith([img2, img10]));
    expect(await screen.findByText("Moved 2 photos to Trash")).toBeInTheDocument();
  });

  it("does nothing on Delete without a selection, and asks before trashing a folder", async () => {
    vi.mocked(trashFolder).mockClear();
    const user = renderApp();
    await findHeading("Pictures");
    await user.click(screen.getByRole("region", { name: "Pictures" }));
    await user.keyboard("{Delete}");
    expect(trashImages).not.toHaveBeenCalled();

    await user.keyboard("{Control>}");
    await user.click(screen.getByRole("button", { name: "Folder Screenshots" }));
    await user.keyboard("{/Control}");
    screen.getByRole("button", { name: "Folder Screenshots" }).focus();
    await user.keyboard("{Delete}");

    const confirm = await screen.findByRole("alertdialog", {
      name: "Move “Screenshots” to Trash?",
    });
    await user.click(within(confirm).getByRole("button", { name: "Cancel" }));
    expect(trashImages).not.toHaveBeenCalled();
    expect(trashFolder).not.toHaveBeenCalled();
  });

  it("offers Undo for a limited time", () => {
    vi.useFakeTimers();
    try {
      useToastStore.getState().show({
        kind: "info",
        message: "Moved 1 photo to Trash",
        actionLabel: "Undo",
        action: () => undefined,
      });
      expect(useToastStore.getState().toast).not.toBeNull();

      vi.advanceTimersByTime(UNDO_TOAST_MS - 1);
      expect(useToastStore.getState().toast).not.toBeNull();

      vi.advanceTimersByTime(2);
      expect(useToastStore.getState().toast).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ["info", INFO_TOAST_MS],
    ["error", ERROR_TOAST_MS],
  ] as const)("dismisses %s messages after their reading time", (kind, duration) => {
    vi.useFakeTimers();
    try {
      useToastStore.getState().show({ kind, message: "Message" });
      vi.advanceTimersByTime(duration - 1);
      expect(useToastStore.getState().toast).not.toBeNull();
      vi.advanceTimersByTime(1);
      expect(useToastStore.getState().toast).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps partial-error Undo longer and loading messages until dismissed", () => {
    vi.useFakeTimers();
    try {
      useToastStore.getState().show({
        kind: "error",
        message: "Partly failed",
        actionLabel: "Undo",
        action: () => undefined,
      });
      vi.advanceTimersByTime(ERROR_TOAST_MS);
      expect(useToastStore.getState().toast).not.toBeNull();
      vi.advanceTimersByTime(UNDO_TOAST_MS - ERROR_TOAST_MS);
      expect(useToastStore.getState().toast).toBeNull();
      useToastStore.getState().show({ kind: "loading", message: "Working" });
      vi.advanceTimersByTime(UNDO_TOAST_MS * 10);
      expect(useToastStore.getState().toast).not.toBeNull();
      useToastStore.getState().dismiss();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("editing", () => {
  const img2 = `${data.pictures}/IMG_2.jpg`;
  const beach = `${data.pictures}/beach.jpg`;
  const img10 = `${data.pictures}/IMG_10.jpg`;

  beforeEach(() => {
    vi.mocked(saveEdit).mockClear();
    vi.mocked(rotateImages).mockClear();
    vi.mocked(undoFileActions).mockClear();
    vi.mocked(trashImages).mockClear();
    useEditStore.getState().cancel();
  });

  async function openEditor() {
    const user = renderApp();
    await findHeading("Pictures");
    await user.click(await screen.findByRole("button", { name: /^IMG_2\.jpg/ }));
    await screen.findByRole("dialog", { name: "Viewing IMG_2.jpg" });
    await user.keyboard("e");
    const editor = await screen.findByRole("dialog", { name: "Editing IMG_2.jpg" });
    return { user, editor };
  }

  const output = () => screen.getByLabelText("Output size");

  // The development build runs under StrictMode, which mounts, unmounts and remounts every
  // component once. Edit mode must survive that rehearsal: it used to cancel its own session in
  // the rehearsal's cleanup, so in `tauri:dev` pressing E opened nothing.
  it("opens and stays open when effects run twice (the development build)", async () => {
    const user = userEvent.setup();
    render(
      <StrictMode>
        <App />
      </StrictMode>,
    );
    await findHeading("Pictures");
    await user.click(await screen.findByRole("button", { name: /^IMG_2\.jpg/ }));
    await screen.findByRole("dialog", { name: "Viewing IMG_2.jpg" });

    await user.keyboard("e");

    const editor = await screen.findByRole("dialog", { name: "Editing IMG_2.jpg" });
    expect(within(editor).getByRole("button", { name: "Cancel" })).toBeInTheDocument();
    // Still there once every effect has settled.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.getByRole("dialog", { name: "Editing IMG_2.jpg" })).toBeInTheDocument();
    expect(useEditStore.getState().session?.path).toBe(img2);

    // A real exit still drops the session.
    await user.keyboard("{Escape}");
    await waitFor(() => expect(useEditStore.getState().session).toBeNull());
  });

  it("opens edit mode with E, replacing the viewer chrome, with nothing to save yet", async () => {
    const { editor } = await openEditor();

    expect(within(editor).getByRole("img", { name: "Preview of IMG_2.jpg" })).toBeInTheDocument();
    expect(output()).toHaveTextContent("800 × 600 px");
    expect(within(editor).getByRole("button", { name: "Save" })).toBeDisabled();
    expect(within(editor).getByRole("button", { name: "Cancel" })).toBeInTheDocument();
    expect(within(editor).getByRole("group", { name: "Aspect ratio" })).toBeInTheDocument();
    expect(saveEdit).not.toHaveBeenCalled();
  });

  it("opens from the viewer's Edit button too", async () => {
    const user = renderApp();
    await findHeading("Pictures");
    await user.click(await screen.findByRole("button", { name: /^IMG_2\.jpg/ }));
    await user.click(await screen.findByRole("button", { name: "Edit" }));

    expect(await screen.findByRole("dialog", { name: "Editing IMG_2.jpg" })).toBeInTheDocument();
  });

  it("rotating swaps the output size, and Enter saves over the original with Undo", async () => {
    const { user } = await openEditor();

    await user.keyboard("r");
    expect(output()).toHaveTextContent("600 × 800 px");

    await user.keyboard("{Enter}");

    await waitFor(() =>
      expect(saveEdit).toHaveBeenCalledWith(
        img2,
        { quarterTurns: 1, mirrored: false, crop: null },
        "replace",
        3000,
      ),
    );
    expect(await screen.findByText("Saved changes.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Undo" })).toBeInTheDocument();
    // Edit mode closes and the viewer is showing the photo again.
    expect(await screen.findByRole("dialog", { name: "Viewing IMG_2.jpg" })).toBeInTheDocument();
  });

  it("sends the flips as mirror-then-rotate", async () => {
    const { user } = await openEditor();

    await user.keyboard("h");
    await user.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(saveEdit).toHaveBeenCalledWith(
        img2,
        { quarterTurns: 0, mirrored: true, crop: null },
        "replace",
        3000,
      ),
    );
  });

  it("saves a copy from its button, which is not undoable", async () => {
    const { user } = await openEditor();
    await user.keyboard("v");
    // The re-read after saving finds the new file beside the original.
    const listing = await listFolder(data.pictures, { key: "name", direction: "asc" }, false);
    const original = listing.images.find((image) => image.path === img2)!;
    const copy = {
      ...original,
      name: "IMG_2-edited.jpg",
      path: `${data.pictures}/IMG_2-edited.jpg`,
    };
    vi.mocked(listFolder).mockResolvedValueOnce({
      ...listing,
      images: [...listing.images, copy],
    });

    await user.click(screen.getByRole("button", { name: "Save as copy" }));

    await waitFor(() =>
      expect(saveEdit).toHaveBeenCalledWith(
        img2,
        { quarterTurns: 2, mirrored: true, crop: null },
        "copy",
        3000,
      ),
    );
    expect(await screen.findByText("Saved a copy as IMG_2-edited.jpg.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument();
    expect(
      await screen.findByRole("dialog", { name: "Viewing IMG_2-edited.jpg" }),
    ).toBeInTheDocument();
  });

  it("Ctrl+S saves over the original straight away, like Enter", async () => {
    const { user } = await openEditor();
    await user.keyboard("v");

    await user.keyboard("{Control>}s{/Control}");

    await waitFor(() =>
      expect(saveEdit).toHaveBeenCalledWith(img2, expect.anything(), "replace", 3000),
    );
    expect(saveEdit).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog", { name: "Save changes" })).toBeNull();
  });

  it("Ctrl+Shift+S saves a copy straight away", async () => {
    const { user } = await openEditor();
    await user.keyboard("v");

    await user.keyboard("{Control>}{Shift>}s{/Shift}{/Control}");

    await waitFor(() =>
      expect(saveEdit).toHaveBeenCalledWith(img2, expect.anything(), "copy", 3000),
    );
    expect(saveEdit).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog", { name: "Save changes" })).toBeNull();
  });

  it("an aspect preset draws a crop and the output size follows it", async () => {
    const { user, editor } = await openEditor();

    await user.click(within(editor).getByRole("button", { name: "1:1" }));

    expect(output()).toHaveTextContent("600 × 600 px");
    expect(within(editor).getByRole("button", { name: "1:1" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    await user.keyboard("{Enter}");
    await waitFor(() => expect(saveEdit).toHaveBeenCalled());
    const [, payload] = vi.mocked(saveEdit).mock.calls[0] ?? [];
    expect(payload).toMatchObject({ quarterTurns: 0, mirrored: false });
    expect(payload?.crop?.w).toBeCloseTo(0.75);
    expect(payload?.crop?.h).toBeCloseTo(1);
  });

  it("arrow keys nudge the crop by a pixel, or ten with Shift", async () => {
    const { user, editor } = await openEditor();
    await user.click(within(editor).getByRole("button", { name: "1:1" }));

    await user.keyboard("{ArrowRight}{Shift>}{ArrowRight}{/Shift}");
    await user.keyboard("{Enter}");

    await waitFor(() => expect(saveEdit).toHaveBeenCalled());
    const crop = vi.mocked(saveEdit).mock.calls[0]?.[1].crop;
    // Centred 600 px crop of 800 px starts at x = 100; nudged right by 1 + 10 pixels.
    expect(crop?.x).toBeCloseTo(111 / 800);
  });

  it("dragging the crop shows the rule-of-thirds guides only while dragging", async () => {
    const { user, editor } = await openEditor();
    await user.click(within(editor).getByRole("button", { name: "3:2" }));
    const frame = screen.getByTestId("crop-frame");

    expect(screen.queryByTestId("thirds")).not.toBeInTheDocument();
    fireEvent.pointerDown(frame, { button: 0, clientX: 10, clientY: 10, pointerId: 1 });
    expect(screen.getByTestId("thirds")).toBeInTheDocument();
    fireEvent.pointerUp(frame, { pointerId: 1 });
    expect(screen.queryByTestId("thirds")).not.toBeInTheDocument();
  });

  it("M mirrors and Shift+M flips vertically", async () => {
    const { user } = await openEditor();
    expect(screen.getByRole("button", { name: /^Flip horizontal/ })).toBeInTheDocument();

    await user.keyboard("{Shift>}m{/Shift}");
    expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
    await user.keyboard("{Shift>}m{/Shift}");
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();

    await user.keyboard("m");
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(saveEdit).toHaveBeenCalledWith(
        img2,
        { quarterTurns: 0, mirrored: true, crop: null },
        "replace",
        3000,
      ),
    );
  });

  it("Ctrl+Z undoes an edit step, not a file action, and Ctrl+Shift+Z redoes it", async () => {
    const { user } = await openEditor();
    await user.keyboard("r");
    expect(output()).toHaveTextContent("600 × 800 px");

    await user.keyboard("{Control>}z{/Control}");
    expect(output()).toHaveTextContent("800 × 600 px");
    expect(undoFileActions).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();

    await user.keyboard("{Control>}{Shift>}z{/Shift}{/Control}");
    expect(output()).toHaveTextContent("600 × 800 px");
  });

  it("Reset returns to the original and can itself be undone", async () => {
    const { user } = await openEditor();
    await user.keyboard("r");

    await user.click(screen.getByRole("button", { name: "Reset" }));
    expect(output()).toHaveTextContent("800 × 600 px");

    await user.click(screen.getByRole("button", { name: "Undo edit step" }));
    expect(output()).toHaveTextContent("600 × 800 px");
  });

  it("Escape and Cancel leave without saving anything", async () => {
    const { user } = await openEditor();
    await user.keyboard("r{Escape}");

    expect(await screen.findByRole("dialog", { name: "Viewing IMG_2.jpg" })).toBeInTheDocument();
    expect(saveEdit).not.toHaveBeenCalled();
    expect(useEditStore.getState().session).toBeNull();

    await user.keyboard("e");
    await user.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(await screen.findByRole("dialog", { name: "Viewing IMG_2.jpg" })).toBeInTheDocument();
    expect(saveEdit).not.toHaveBeenCalled();
  });

  it("a failed save keeps the edit open so nothing is lost, and says why", async () => {
    vi.mocked(saveEdit).mockRejectedValueOnce({
      code: "saveFailed",
      message: "The file changed on disk after you started editing. Nothing was saved.",
    });
    const { user } = await openEditor();
    await user.keyboard("r{Enter}");

    expect(await screen.findByRole("alert")).toHaveTextContent("changed on disk");
    expect(screen.getByRole("dialog", { name: "Editing IMG_2.jpg" })).toBeInTheDocument();
    expect(output()).toHaveTextContent("600 × 800 px");
    await waitFor(() => expect(screen.getByRole("button", { name: "Save" })).toBeEnabled());
  });

  it("warns, without failing, when metadata could not be kept", async () => {
    vi.mocked(saveEdit).mockResolvedValueOnce({
      path: img2,
      token: "save:warn",
      warnings: ["The camera details (EXIF) could not be kept."],
      width: 600,
      height: 800,
    });
    const { user } = await openEditor();
    await user.keyboard("r{Enter}");

    expect(await screen.findByText(/Saved changes\..*EXIF/)).toBeInTheDocument();
  });

  it("undoing a save restores the original through its token", async () => {
    const { user } = await openEditor();
    await user.keyboard("r{Enter}");
    await user.click(await screen.findByRole("button", { name: "Undo" }));

    await waitFor(() => expect(undoFileActions).toHaveBeenCalledWith([`save:${img2}`]));
    expect(await screen.findByText("Restored 1 photo")).toBeInTheDocument();
  });

  it("nothing in edit mode reaches the viewer or the grid", async () => {
    const { user } = await openEditor();

    await user.keyboard("{ArrowRight}{Delete}i");

    expect(trashImages).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Editing IMG_2.jpg" })).toBeInTheDocument();
  });

  // ---- quick rotate ----

  it("R and Shift+R in the viewer rotate the photo through the safe replace, with Undo", async () => {
    const user = renderApp();
    await findHeading("Pictures");
    await user.click(await screen.findByRole("button", { name: /^IMG_2\.jpg/ }));
    await screen.findByRole("dialog", { name: "Viewing IMG_2.jpg" });

    await user.keyboard("r");
    await waitFor(() => expect(rotateImages).toHaveBeenLastCalledWith([img2], true));
    expect(await screen.findByText("Rotated 1 photo")).toBeInTheDocument();

    await user.keyboard("{Shift>}r{/Shift}");
    await waitFor(() => expect(rotateImages).toHaveBeenLastCalledWith([img2], false));

    await user.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(undoFileActions).toHaveBeenCalledWith([`rot:${img2}`]));
  });

  it("has no rotate buttons in the viewer's title bar: rotating is in edit mode, or R", async () => {
    const user = renderApp();
    await findHeading("Pictures");
    await user.click(await screen.findByRole("button", { name: /^beach\.jpg/ }));
    await screen.findByRole("dialog", { name: "Viewing beach.jpg" });

    const header = screen.getByRole("banner");
    expect(within(header).queryByRole("button", { name: /^Rotate/ })).toBeNull();

    await user.keyboard("r");
    await waitFor(() => expect(rotateImages).toHaveBeenLastCalledWith([beach], true));
  });

  it("R in the grid rotates every selected photo as one undoable action", async () => {
    const user = renderApp();
    await findHeading("Pictures");
    await user.keyboard("{Control>}");
    await user.click(await screen.findByRole("button", { name: /^IMG_2\.jpg/ }));
    await user.click(await screen.findByRole("button", { name: /^IMG_10\.jpg/ }));
    await user.keyboard("{/Control}");

    screen.getByRole("button", { name: /^IMG_2\.jpg/ }).focus();
    await user.keyboard("r");

    await waitFor(() => expect(rotateImages).toHaveBeenCalledWith([img2, img10], true));
    expect(await screen.findByText("Rotated 2 photos")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() =>
      expect(undoFileActions).toHaveBeenCalledWith([`rot:${img2}`, `rot:${img10}`]),
    );
  });

  it("R in the grid with no selection rotates the focused photo", async () => {
    const user = renderApp();
    await findHeading("Pictures");
    await user.click(screen.getByRole("region", { name: "Pictures" }));
    await user.keyboard("{ArrowRight}");

    await user.keyboard("{Shift>}r{/Shift}");

    await waitFor(() => expect(rotateImages).toHaveBeenCalledWith([beach], false));
  });

  it("E in the grid opens the focused photo straight into edit mode", async () => {
    const user = renderApp();
    await findHeading("Pictures");
    await user.click(screen.getByRole("region", { name: "Pictures" }));
    await user.keyboard("{ArrowRight}{ArrowRight}e");

    expect(await screen.findByRole("dialog", { name: "Editing IMG_2.jpg" })).toBeInTheDocument();
  });

  it("shows batch rotate progress in the title bar while it runs", async () => {
    renderApp();
    await findHeading("Pictures");

    act(() => useEditProgressStore.getState().set({ completed: 2, total: 5 }));

    expect(await screen.findByText("Rotating photos 2 of 5")).toBeInTheDocument();
    act(() => useEditProgressStore.getState().set(null));
    await waitFor(() =>
      expect(screen.queryByText("Rotating photos 2 of 5")).not.toBeInTheDocument(),
    );
  });

  it("leaving the viewer drops an unsaved edit", async () => {
    const { user } = await openEditor();
    await user.keyboard("r");
    expect(useEditStore.getState().session).not.toBeNull();

    act(() => useUIStore.getState().closeViewer());

    await waitFor(() => expect(useEditStore.getState().session).toBeNull());
  });
});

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

describe("image context menu", () => {
  it("copies the clicked photo's path and shows it in the file manager", async () => {
    const user = renderApp();
    // user-event installs its own clipboard when it is set up, so watch that one.
    const writeText = vi.spyOn(navigator.clipboard, "writeText");
    await findHeading("Pictures");
    fireEvent.contextMenu(await screen.findByRole("button", { name: /^IMG_2\.jpg/ }));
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
  it("Ctrl+V pastes the clipboard's photos into the open folder and selects them", async () => {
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
    await user.keyboard("{Control>}v{/Control}");
    await waitFor(() => expect(pasteFiles).toHaveBeenCalledWith(data.pictures));
    expect(
      await screen.findByText(/^Pasted 2 photos\. Skipped 1 that isn't supported/),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(useUIStore.getState().selectedPaths).toEqual([
        `${data.pictures}/a.jpg`,
        `${data.pictures}/b.jpg`,
      ]),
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

  it("right-clicking a tile outside the selection selects it alone", async () => {
    const user = renderApp();
    await findHeading("Pictures");
    act(() => useUIStore.getState().selectOnly(`${data.pictures}/IMG_10.jpg`));
    fireEvent.contextMenu(await screen.findByRole("button", { name: /^IMG_2\.jpg/ }));
    expect(await screen.findByRole("menuitem", { name: /^Copy image/ })).toBeInTheDocument();
    expect(useUIStore.getState().selectedPaths).toEqual([`${data.pictures}/IMG_2.jpg`]);
    await user.keyboard("{Escape}");

    // Empty gallery space is about the folder: the selection goes.
    fireEvent.contextMenu(screen.getByRole("main"));
    await screen.findByRole("menuitem", { name: /^New folder/ });
    expect(useUIStore.getState().selectedPaths).toEqual([]);
  });

  it("acts on the whole selection when right-clicking a tile inside it", async () => {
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
    expect(screen.getByRole("menuitem", { name: /^Rename…/ })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(screen.queryByRole("menuitem", { name: /^Flatten folder/ })).toBeNull();
    await user.click(screen.getByRole("menuitem", { name: /^Copy 2 images *Ctrl\+C$/ }));
    await waitFor(() => expect(copyMediaFiles).toHaveBeenCalledWith(photos));
    expect(await screen.findByText("Copied 2 images")).toBeInTheDocument();

    await open();
    await user.click(screen.getByRole("menuitem", { name: /^Duplicate 2 images/ }));
    await waitFor(() => expect(copyFiles).toHaveBeenCalledWith(photos, data.pictures));

    await open();
    await user.click(screen.getByRole("menuitem", { name: /^Copy 3 paths/ }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith([...photos, folder].join("\n")));

    await open();
    await user.click(screen.getByRole("menuitem", { name: /^Show in Files/ }));
    expect(reveal).toHaveBeenCalledWith(...photos, folder);

    // A folder in the selection asks first, as Delete does.
    await open();
    await user.click(
      screen.getByRole("menuitem", { name: /^Move 2 photos and 1 folder to Trash… *Del$/ }),
    );
    expect(
      await screen.findByRole("alertdialog", { name: "Move 2 photos and 1 folder to Trash?" }),
    ).toBeInTheDocument();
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

describe("videos in the grid", () => {
  const clip = `${data.pictures}/clip.mp4`;
  const img2 = `${data.pictures}/IMG_2.jpg`;
  const videoEntry = {
    path: clip,
    name: "clip.mp4",
    size: 900,
    modifiedAtMs: 4_000,
    kind: "mp4",
  };

  beforeEach(() => {
    data.listings[data.pictures]?.images.push(videoEntry);
    vi.mocked(rotateImages).mockClear();
    useToastStore.getState().dismiss();
  });

  afterEach(() => {
    const images = data.listings[data.pictures]?.images ?? [];
    const index = images.indexOf(videoEntry);
    if (index >= 0) images.splice(index, 1);
  });

  it("shows a video tile and leaves it out when Show videos is off, in Folders", async () => {
    const user = renderApp();
    await findHeading("Pictures");
    expect(await screen.findByRole("button", { name: /^clip\.mp4/ })).toBeInTheDocument();

    await user.keyboard("{Control>},{/Control}");
    const dialog = await screen.findByRole("dialog", { name: "Settings" });
    await user.click(within(dialog).getByRole("tab", { name: "Videos" }));
    await user.click(within(dialog).getByRole("switch", { name: "Show videos" }));
    expect(useUIStore.getState().showVideos).toBe(false);
    await user.keyboard("{Escape}");

    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /^clip\.mp4/ })).not.toBeInTheDocument(),
    );
    expect(screen.getByRole("button", { name: /^beach\.jpg/ })).toBeInTheDocument();
  });

  it("offers Copy video, Copy path and Show in Files on a video tile", async () => {
    const user = renderApp();
    await findHeading("Pictures");
    fireEvent.contextMenu(await screen.findByRole("button", { name: /^clip\.mp4/ }));
    await screen.findByRole("menuitem", { name: /^Copy video/ });
    expect(screen.queryByRole("menuitem", { name: /^Copy image/ })).not.toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /^Copy path/ })).toBeInTheDocument();
    await user.click(screen.getByRole("menuitem", { name: /^Show in Files/ }));
    expect(reveal).toHaveBeenCalledWith(clip);
  });

  it("toggles Play videos on hover in Settings", async () => {
    const user = renderApp();
    await findHeading("Pictures");
    await user.keyboard("{Control>},{/Control}");
    const dialog = await screen.findByRole("dialog", { name: "Settings" });
    await user.click(within(dialog).getByRole("tab", { name: "Videos" }));
    const toggle = within(dialog).getByRole("switch", { name: "Play videos on hover" });
    expect(toggle).toBeChecked();
    await user.click(toggle);
    expect(useUIStore.getState().playVideosOnHover).toBe(false);
  });

  it("chooses the viewer background in Settings", async () => {
    const user = renderApp();
    await findHeading("Pictures");
    await user.keyboard("{Control>},{/Control}");
    const dialog = await screen.findByRole("dialog", { name: "Settings" });
    await user.click(within(dialog).getByRole("tab", { name: "Viewer" }));
    const select = within(dialog).getByRole("combobox", { name: "Viewer background" });
    expect(select).toHaveTextContent("Plain");
    await user.click(select);
    await user.click(await screen.findByRole("option", { name: "Blurred photo" }));
    expect(useUIStore.getState().viewerBackdrop).toBe("blur");
  });

  it("enables the thumbnail rail from Settings and navigates the viewer", async () => {
    const width = vi
      .spyOn(HTMLElement.prototype, "clientWidth", "get")
      .mockImplementation(function (this: HTMLElement) {
        return this.getAttribute("aria-label") === "Thumbnail rail" ? 240 : 0;
      });
    const height = vi
      .spyOn(HTMLElement.prototype, "clientHeight", "get")
      .mockImplementation(function (this: HTMLElement) {
        return this.getAttribute("aria-label") === "Thumbnail rail" ? 56 : 0;
      });
    onTestFinished(() => {
      width.mockRestore();
      height.mockRestore();
    });
    const user = renderApp();
    await findHeading("Pictures");
    await user.click(await screen.findByRole("button", { name: /^IMG_2\.jpg/ }));
    const viewer = await screen.findByRole("dialog", { name: "Viewing IMG_2.jpg" });
    expect(within(viewer).queryByRole("group", { name: "Thumbnail rail" })).not.toBeInTheDocument();
    await user.keyboard("{Control>},{/Control}");
    const dialog = await screen.findByRole("dialog", { name: "Settings" });
    await user.click(within(dialog).getByRole("tab", { name: "Viewer" }));
    const toggle = within(dialog).getByRole("switch", { name: "Show thumbnail rail" });
    expect(toggle).not.toBeChecked();
    await user.click(toggle);
    await user.keyboard("{Escape}");
    const rail = within(viewer).getByRole("group", { name: "Thumbnail rail" });
    const mediaArea = within(viewer).getByTestId("viewer-media-area");
    expect(mediaArea).toHaveClass("top-10");
    expect(mediaArea).not.toContainElement(
      within(viewer).getByRole("button", { name: "Back to grid" }),
    );
    expect(mediaArea).not.toContainElement(within(viewer).getByRole("group", { name: "Zoom" }));
    expect(rail.style.width).toBe("236px");
    Object.defineProperty(rail, "scrollWidth", { configurable: true, value: 480 });
    const scrollTo = vi.fn((options: ScrollToOptions) => {
      rail.scrollLeft = options.left ?? 0;
    });
    Object.defineProperty(rail, "scrollTo", { configurable: true, value: scrollTo });
    fireEvent.scroll(rail);
    expect(rail.style.maskImage).toContain("black calc(100% - 14px), transparent");
    fireEvent.wheel(rail, { deltaY: 60 });
    fireEvent.wheel(rail, { deltaY: 60 });
    await waitFor(() => expect(rail.scrollLeft).toBe(120));
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockReturnValue({ ...query, matches: true });
    onTestFinished(() => {
      window.matchMedia = originalMatchMedia;
    });
    fireEvent.wheel(rail, { deltaY: 60 });
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 180, behavior: "auto" });
    fireEvent.scroll(rail);
    expect(rail.style.maskImage).toContain("transparent, black 14px");
    expect(within(rail).getByRole("button", { name: "IMG_2.jpg" })).toHaveAttribute(
      "aria-current",
      "true",
    );
    await user.click(within(rail).getByRole("button", { name: "IMG_10.jpg" }));
    const next = await screen.findByRole("dialog", { name: "Viewing IMG_10.jpg" });
    expect(within(next).getByRole("button", { name: "IMG_10.jpg" })).toHaveAttribute(
      "aria-current",
      "true",
    );
    await user.keyboard("e");
    const editor = await screen.findByRole("dialog", { name: "Editing IMG_10.jpg" });
    expect(within(editor).queryByRole("group", { name: "Thumbnail rail" })).not.toBeInTheDocument();
    await user.keyboard("{Escape}");
    await screen.findByRole("dialog", { name: "Viewing IMG_10.jpg" });
    expect(screen.getByRole("group", { name: "Thumbnail rail" })).toBeInTheDocument();
    await user.keyboard("{Control>},{/Control}");
    const reopenedSettings = await screen.findByRole("dialog", { name: "Settings" });
    await user.click(within(reopenedSettings).getByRole("switch", { name: "Show thumbnail rail" }));
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("group", { name: "Thumbnail rail" })).not.toBeInTheDocument();
    expect(within(viewer).getByTestId("viewer-media-area")).not.toHaveClass("top-10");
  });

  it("R on a mixed selection rotates the photos and says how many videos were skipped", async () => {
    const user = renderApp();
    await findHeading("Pictures");
    await user.keyboard("{Control>}");
    await user.click(await screen.findByRole("button", { name: /^IMG_2\.jpg/ }));
    await user.click(await screen.findByRole("button", { name: /^clip\.mp4/ }));
    await user.keyboard("{/Control}");

    screen.getByRole("button", { name: /^IMG_2\.jpg/ }).focus();
    await user.keyboard("r");

    await waitFor(() => expect(rotateImages).toHaveBeenCalledWith([img2], true));
    expect(await screen.findByText(/Rotated 1 photo. Skipped 1 video/)).toBeInTheDocument();
  });

  it("R and E on a single video only show the toast", async () => {
    const user = renderApp();
    await findHeading("Pictures");
    await user.keyboard("{Control>}");
    await user.click(await screen.findByRole("button", { name: /^clip\.mp4/ }));
    await user.keyboard("{/Control}");
    await user.keyboard("r");
    expect(await screen.findByText("Videos can't be rotated or edited")).toBeInTheDocument();
    expect(rotateImages).not.toHaveBeenCalled();

    await user.keyboard("e");
    expect(screen.queryByRole("dialog", { name: /Editing/ })).not.toBeInTheDocument();
  });
});

describe("AI Search (docs/interaction.md)", () => {
  const beach = `${data.pictures}/beach.jpg`;
  const shot = `${data.screenshots}/shot.png`;
  const img10 = `${data.pictures}/IMG_10.jpg`;

  beforeEach(() => {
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

  it("Ctrl+F opens setup when search is not set up, and Not now leaves browsing as it was", async () => {
    vi.mocked(searchStatus).mockImplementation(async () => searchData.status(false));
    const user = renderApp();
    await findHeading("Pictures");
    await user.keyboard("{Control>}f{/Control}");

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
    expect(screen.queryByRole("searchbox")).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Pictures" })).toBeInTheDocument();
  });

  it("setup saves only the ticked folders, then downloads the model", async () => {
    vi.mocked(searchStatus).mockImplementation(async () => searchData.status(false));
    const user = renderApp();
    await findHeading("Pictures");
    await user.click(screen.getByRole("button", { name: "Find photos" }));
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
          progress: { stage: "embedding" as const, ready: 4, total: 10 },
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

describe("command palette (docs/interaction.md)", () => {
  beforeEach(() => {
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
    await within(dialog).findByRole("option", { name: "beach.jpg" });
    const current = () => within(dialog).getByRole("option", { selected: true });
    expect(current()).toHaveAccessibleName("beach.jpg");
    await user.keyboard("{ArrowRight}");
    expect(current()).toHaveAccessibleName("shot.png");
    // Left on the first item moves the text cursor instead, and then so does Right.
    await user.keyboard("{ArrowLeft}{ArrowLeft}{ArrowRight}");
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

describe("dragging a photo onto a folder (docs/interaction.md)", () => {
  async function setup() {
    vi.mocked(moveFiles).mockClear();
    const user = renderApp();
    await findHeading("Pictures");
    return {
      user,
      folder: screen.getByRole("button", { name: "Folder Screenshots" }),
      beach: await screen.findByRole("button", { name: /^beach\.jpg/ }),
      img2: await screen.findByRole("button", { name: /^IMG_2\.jpg/ }),
    };
  }

  // jsdom has no layout, so the test says what is under the pointer.
  let under: Element | null = null;
  beforeEach(() => {
    under = null;
    document.elementFromPoint = () => under;
  });

  const drag = (tile: HTMLElement, onto: Element | null) => {
    fireEvent.pointerDown(tile, { button: 0, buttons: 1, clientX: 0, clientY: 0 });
    under = onto;
    fireEvent.pointerMove(window, { buttons: 1, clientX: 40, clientY: 40 });
  };
  const drop = () => fireEvent.pointerUp(window, { clientX: 40, clientY: 40 });

  it("moves the photo into the folder card it is dropped on, with Undo", async () => {
    const { user, folder, beach } = await setup();

    drag(beach, folder);
    const ghost = screen.getByTestId("drag-ghost");
    expect(ghost).not.toHaveTextContent(/./);
    expect(ghost.querySelector("img")).toHaveAttribute("src", beach.querySelector("img")?.src);
    expect(folder).toHaveAttribute("data-drop-active");
    expect(beach).toHaveAttribute("data-lifted", "lifted");
    drop();
    fireEvent.click(beach);

    expect(moveFiles).toHaveBeenCalledWith(
      ["/home/user/Pictures/beach.jpg"],
      "/home/user/Pictures/Screenshots",
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    // The photo flies into the folder, which stays open until it is in, then shuts.
    expect(ghost).toHaveAttribute("data-phase", "dropping");
    expect(folder).toHaveAttribute("data-drop-active");
    await waitFor(() => expect(screen.queryByTestId("drag-ghost")).not.toBeInTheDocument());
    expect(folder).not.toHaveAttribute("data-drop-active");
    await user.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() =>
      expect(undoFileActions).toHaveBeenCalledWith(["mov:/home/user/Pictures/beach.jpg"]),
    );
  });

  it("shows the photo on the folder card at once, with the thumbnail it already had", async () => {
    const { folder, beach } = await setup();
    let finish = () => {};
    vi.mocked(moveFiles).mockImplementationOnce(
      (paths, to) =>
        new Promise((resolve) => {
          finish = () =>
            resolve({
              moved: paths.map((path) => ({
                path,
                newPath: `${to}/beach.jpg`,
                token: `mov:${path}`,
              })),
              failed: [],
            });
        }),
    );
    expect(await within(folder).findByText("1 photo")).toBeInTheDocument();
    const shown = beach.querySelector("img")?.getAttribute("src");

    drag(beach, folder);
    drop();

    // Before the move has finished.
    expect(await within(folder).findByText("2 photos")).toBeInTheDocument();
    // The newest arrival is the front print, showing the thumbnail it already had.
    expect(folder.querySelector("img")).toHaveAttribute("src", shown);
    expect(beach).toHaveAttribute("data-lifted", "leaving");
    act(finish);
    await waitFor(() => expect(beach).not.toHaveAttribute("data-lifted"));
  });

  it("does not light up the sidebar row of the folder card it is over", async () => {
    const { folder, beach } = await setup();
    const sidebar = screen.getByRole("complementary", { name: "Sidebar" });
    const row = within(sidebar).getByRole("button", { name: "Screenshots" }).parentElement;

    drag(beach, folder);

    expect(folder).toHaveAttribute("data-drop-active");
    expect(row?.closest("[data-drop-folder]")).not.toHaveAttribute("data-drop-active");
    fireEvent.keyDown(window, { key: "Escape" });
  });

  it("stays small anywhere over the sidebar, not only on its rows", async () => {
    const { beach } = await setup();
    const sidebar = screen.getByRole("complementary", { name: "Sidebar" });
    const size = () =>
      (screen.getByTestId("drag-ghost").firstElementChild as HTMLElement).style.transform;

    drag(beach, null);
    const full = size();
    under = within(sidebar).getByRole("heading", { name: "Places" });
    fireEvent.pointerMove(window, { buttons: 1, clientX: 50, clientY: 50 });

    expect(size()).not.toBe(full);
    expect(sidebar.querySelector("[data-drop-active]")).toBeNull();
    fireEvent.keyDown(window, { key: "Escape" });
  });

  it("keeps a folder card's size for a moment in the gap to the next card", async () => {
    const { folder, beach } = await setup();
    const size = () =>
      (screen.getByTestId("drag-ghost").firstElementChild as HTMLElement).style.transform;

    folder.getBoundingClientRect = () => new DOMRect(0, 0, 200, 200);
    drag(beach, null);
    const full = size();
    under = folder;
    fireEvent.pointerMove(window, { buttons: 1, clientX: 50, clientY: 50 });
    const card = size();
    under = screen.getByRole("region", { name: /Pictures/ });
    fireEvent.pointerMove(window, { buttons: 1, clientX: 60, clientY: 60 });

    expect(card).not.toBe(full);
    expect(size()).toBe(card);
    await waitFor(() => expect(size()).toBe(full));
    fireEvent.keyDown(window, { key: "Escape" });
  });

  it("moves the photo to a sidebar folder", async () => {
    const { beach } = await setup();
    const sidebar = screen.getByRole("complementary", { name: "Sidebar" });

    drag(beach, within(sidebar).getByRole("button", { name: "Documents" }));
    drop();

    expect(moveFiles).toHaveBeenCalledWith(
      ["/home/user/Pictures/beach.jpg"],
      "/home/user/Documents",
    );
  });

  it("does nothing on the folder the photo is already in, or on empty space", async () => {
    const { beach } = await setup();
    const sidebar = screen.getByRole("complementary", { name: "Sidebar" });

    drag(beach, within(sidebar).getByRole("button", { name: "Pictures" }));
    drop();
    drag(beach, null);
    drop();

    expect(moveFiles).not.toHaveBeenCalled();
  });

  it("is given up with Escape", async () => {
    const { folder, beach } = await setup();

    drag(beach, folder);
    fireEvent.keyDown(window, { key: "Escape" });
    // It goes back to its tile.
    expect(screen.getByTestId("drag-ghost")).toHaveAttribute("data-phase", "returning");
    expect(folder).not.toHaveAttribute("data-drop-active");
    drop();
    fireEvent.click(beach);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await waitFor(() => expect(screen.queryByTestId("drag-ghost")).not.toBeInTheDocument());

    expect(moveFiles).not.toHaveBeenCalled();
  });

  it("drags the whole selection as a stack, grabbed photo on top, and undoes as one", async () => {
    const { user, folder, beach, img2 } = await setup();
    act(() => {
      useUIStore.setState({
        selectedPaths: ["/home/user/Pictures/beach.jpg", "/home/user/Pictures/IMG_2.jpg"],
      });
    });

    drag(img2, folder);
    const ghost = screen.getByTestId("drag-ghost");
    expect(screen.getByTestId("drag-count")).toHaveTextContent("2");
    const stack = [...ghost.querySelectorAll("img")];
    // Every selected photo is in the stack.
    expect(stack).toHaveLength(2);
    expect(stack[stack.length - 1]).toHaveAttribute(
      "src",
      img2.querySelector("img")?.getAttribute("src"),
    );
    expect(beach).toHaveAttribute("data-lifted", "lifted");
    drop();

    // The grabbed one moves last, so it is the folder's newest arrival.
    expect(moveFiles).toHaveBeenCalledWith(
      ["/home/user/Pictures/beach.jpg", "/home/user/Pictures/IMG_2.jpg"],
      "/home/user/Pictures/Screenshots",
    );
    expect(await screen.findByText("Moved 2 photos to Screenshots")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() =>
      expect(undoFileActions).toHaveBeenCalledWith([
        "mov:/home/user/Pictures/beach.jpg",
        "mov:/home/user/Pictures/IMG_2.jpg",
      ]),
    );
  });

  it("drags only the grabbed photo when it is not part of the selection", async () => {
    const { folder, beach } = await setup();
    act(() => {
      useUIStore.setState({ selectedPaths: ["/home/user/Pictures/IMG_2.jpg"] });
    });

    drag(beach, folder);
    expect(screen.queryByTestId("drag-count")).not.toBeInTheDocument();
    drop();

    expect(moveFiles).toHaveBeenCalledWith(
      ["/home/user/Pictures/beach.jpg"],
      "/home/user/Pictures/Screenshots",
    );
  });
});
