import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";

import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { folderHasMedia, listFolder, specialDirs } from "@/lib/bindings";

import { chooseFolder } from "@/lib/tauri/dialog";

import { useUIStore } from "@/stores/ui-store";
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

  it("uses the mouse Back and Forward buttons for folder history", async () => {
    const user = renderApp();
    await findHeading("Pictures");
    await user.click(screen.getByRole("button", { name: "Folder Screenshots" }));
    const region = () => screen.getByRole("region");
    await findHeading("Screenshots");

    const sideClick = (button: number) =>
      fireEvent(region(), new MouseEvent("auxclick", { button, bubbles: true, cancelable: true }));

    expect(sideClick(1)).toBe(true);
    expect(screen.getByRole("heading", { name: "Screenshots" })).toBeVisible();
    expect(sideClick(3)).toBe(false);
    await findHeading("Pictures");
    expect(sideClick(4)).toBe(false);
    await findHeading("Screenshots");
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
    // The app icon in use (Settings → General → App icon), the default here.
    expect(dialog.querySelector('img[data-icon="light"]')).not.toBeNull();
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
      await screen.findByRole("heading", { name: "No photos or videos here" }),
    ).toBeInTheDocument();
  });

  it("shows a recoverable error when a folder cannot be read", async () => {
    useUIStore.setState({
      currentFolder: "/home/user/Gone",
      history: ["/home/user/Gone"],
      historyIndex: 0,
    });

    const user = renderApp();

    expect(await screen.findByText("This folder no longer exists")).toBeInTheDocument();
    expect(screen.getByText("It was moved or deleted while Kova had it open.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Go to parent folder" })).toBeInTheDocument();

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
