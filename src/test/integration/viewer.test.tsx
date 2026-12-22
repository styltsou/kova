import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";

import { describe, expect, it, onTestFinished, vi } from "vitest";

import { useUIStore } from "@/stores/ui-store";
import { openDefault } from "@/lib/bindings";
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

describe("viewer", () => {
  it("keeps the info panel full height and moves the rail aside", async () => {
    useUIStore.getState().setShowThumbnailRail(true);
    const { user, viewer } = await openFirstPhoto();
    const panel = within(viewer).getByLabelText("Image info", { selector: "aside" });
    const dock = within(viewer).getByTestId("thumbnail-rail-dock");
    expect(panel.parentElement).toBe(viewer);
    expect(panel).toHaveClass("bottom-3");
    expect(dock).not.toHaveClass("mr-[min(20.75rem,100%)]");
    // It moves aside with the card's own timing, not in a jump.
    expect(dock).toHaveClass("transition-[margin-right]", "duration-200");
    await user.keyboard("i");
    expect(panel).not.toHaveAttribute("inert");
    expect(dock).toHaveClass("mr-[min(20.75rem,100%)]");
    await user.keyboard("i");
    expect(dock).not.toHaveClass("mr-[min(20.75rem,100%)]");
  });
  it.each([1, 2, 3])(
    "shows the enabled rail only with at least three items (%i photos)",
    async (count) => {
      const listing = data.listings[data.pictures];
      if (!listing) throw new Error("Missing fixture listing");
      const original = listing.images;
      listing.images = [original[1], original[0], original[2]].slice(0, count);
      onTestFinished(() => {
        listing.images = original;
      });
      useUIStore.getState().setShowThumbnailRail(true);
      const { viewer } = await openFirstPhoto();
      const dock = within(viewer).queryByTestId("thumbnail-rail-dock");
      expect(dock !== null).toBe(count >= 3);
      const media = within(viewer).getByTestId("viewer-media-area");
      if (count < 3) expect(media).not.toHaveClass("top-10");
      else expect(media).toHaveClass("top-10");
      expect(useUIStore.getState().showThumbnailRail).toBe(true);
    },
  );
  it("tucks the rail above fit, reveals on hover or focus, and restores it at fit", async () => {
    useUIStore.getState().setShowThumbnailRail(true);
    const { user, viewer } = await openFirstPhoto();
    const image = within(viewer).getByRole("img", { name: "IMG_2.jpg" });
    Object.defineProperties(image, {
      naturalWidth: { configurable: true, value: 800 },
      naturalHeight: { configurable: true, value: 600 },
    });
    fireEvent.load(image);
    await waitFor(() =>
      expect(within(viewer).getByRole("button", { name: /^Fit to window/ })).toHaveTextContent(
        "100%",
      ),
    );
    const dock = within(viewer).getByTestId("thumbnail-rail-dock");
    const media = within(viewer).getByTestId("viewer-media-area");
    expect(dock).toHaveAttribute("data-state", "open");
    fireEvent.wheel(image, { deltaY: -1 });
    expect(dock).toHaveAttribute("data-state", "open");
    fireEvent.wheel(image, { deltaY: -99 });
    expect(dock).toHaveAttribute("data-state", "tucked");
    expect(media).toHaveClass("top-10");
    expect(media.parentElement).toHaveClass("overflow-visible");
    const reveal = within(viewer).getByRole("button", { name: "Show thumbnail rail" });
    fireEvent.pointerEnter(reveal, { pointerType: "mouse", buttons: 0 });
    expect(dock).toHaveAttribute("data-state", "open");
    fireEvent.pointerLeave(dock);
    expect(dock).toHaveAttribute("data-state", "open");
    await waitFor(() => expect(dock).toHaveAttribute("data-state", "tucked"));
    fireEvent.focus(reveal);
    expect(dock).toHaveAttribute("data-state", "open");
    fireEvent.blur(reveal, { relatedTarget: null });
    expect(dock).toHaveAttribute("data-state", "tucked");
    await user.keyboard("0");
    expect(dock).toHaveAttribute("data-state", "open");
    expect(within(viewer).getByRole("button", { name: /^Fit to window/ })).toHaveTextContent(
      "100%",
    );
    expect(viewer).toHaveClass("overflow-hidden");
    expect(media.parentElement).not.toHaveClass("cursor-grab");
    fireEvent.wheel(image, { deltaY: -100 });
    expect(dock).toHaveAttribute("data-state", "tucked");
    await user.keyboard("{ArrowRight}");
    expect(dock).toHaveAttribute("data-state", "open");
  });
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

  // jsdom has neither a layout engine nor an animation clock. Keep each flight in progress
  // until we explicitly deliver its finish event, even if it was already queued at cancel.
  function trackFlights(tile: HTMLElement, next?: HTMLElement) {
    const bounds = vi
      .spyOn(Element.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: Element) {
        if (this === next) return new DOMRect(700, 100, 180, 180);
        return this === tile ? new DOMRect(100, 100, 180, 180) : new DOMRect(0, 0, 1000, 600);
      });
    const flights: {
      onfinish?: () => void;
      cancel: () => void;
      duration: number;
      frames: Keyframe[];
    }[] = [];
    Object.defineProperty(HTMLElement.prototype, "animate", {
      configurable: true,
      value(this: HTMLElement, frames: Keyframe[], options: { duration: number }) {
        const animation = { cancel: vi.fn(), duration: options.duration, frames };
        if (this.closest('[data-testid="viewer-media-area"]')) flights.push(animation);
        return animation;
      },
    });
    onTestFinished(() => {
      bounds.mockRestore();
      Reflect.deleteProperty(HTMLElement.prototype, "animate");
    });
    return flights;
  }

  it.each(["Escape", "Backspace"])(
    "reuses the preview, interrupts Back, and animates %s to the new tile",
    async (key) => {
      const user = renderApp();
      await findHeading("Pictures");
      const tile = await screen.findByRole("button", { name: /^IMG_2\.jpg/ });
      const next = screen.getByRole("button", { name: /^IMG_10\.jpg/ });
      Object.defineProperties(next.querySelector("img")!, {
        naturalWidth: { value: 192 },
        naturalHeight: { value: 256 },
      });
      const thumb = tile.querySelector("img")!;
      const cached = `${thumb.src}&retry=1`;
      Object.defineProperties(thumb, {
        naturalWidth: { value: 256 },
        naturalHeight: { value: 192 },
        currentSrc: { value: cached },
      });

      const flights = trackFlights(tile, next);

      await user.click(tile);
      const viewer = await screen.findByRole("dialog", { name: "Viewing IMG_2.jpg" });
      expect(within(viewer).getByTestId("viewer-placeholder")).toHaveAttribute("src", cached);
      expect(within(viewer).queryByText("Loading image…")).toBeNull();
      await user.click(within(viewer).getByRole("button", { name: "Back to grid" }));
      expect(flights).toHaveLength(2);
      expect(flights[0].cancel).toHaveBeenCalled();
      await user.keyboard("{ArrowRight}");
      act(() => flights[1].onfinish?.());
      expect(screen.getByRole("dialog", { name: "Viewing IMG_10.jpg" })).toBeVisible();
      expect(within(viewer).getByTestId("viewer-placeholder")).not.toHaveAttribute("src", cached);
      expect(flights).toHaveLength(2);
      await user.keyboard(`{${key}}`);
      expect(flights.map((flight) => flight.duration)).toEqual([140, 120, 120]);
      expect(viewer).toBeVisible();
      act(() => flights[2].onfinish?.());
      expect(screen.queryByRole("dialog")).toBeNull();
    },
  );

  it.each([-300, 300])(
    "returns from the current wheel zoom (%i) directly to the tile",
    async (deltaY) => {
      const { user, viewer, tile } = await openFirstPhoto();
      const image = within(viewer).getByRole("img", { name: "IMG_2.jpg" });
      Object.defineProperties(image, {
        naturalWidth: { value: 800 },
        naturalHeight: { value: 600 },
      });
      Object.defineProperties(tile.querySelector("img")!, {
        naturalWidth: { value: 256 },
        naturalHeight: { value: 192 },
      });
      fireEvent.load(image);
      await waitFor(() => expect(image).toHaveClass("opacity-100"));
      const flights = trackFlights(tile);
      fireEvent.wheel(image, { deltaY, clientX: 300, clientY: 210 });
      const before = image.style.transform;
      if (deltaY < 0) expect(before).not.toContain("translate(0px, 0px)");

      await user.keyboard("{Escape}");
      expect(flights).toHaveLength(1);
      expect(flights[0].frames[0].transform).toBe(before);
      // The 800×600 photo must cover the 180px square centred at (190, 190).
      expect(flights[0].frames[1].transform).toBe("translate(-310px, -110px) scale(0.3)");
      expect(flights[0].frames[1].clipPath).toContain("inset(0px 100px");
      act(() => flights[0].onfinish?.());
      expect(screen.queryByRole("dialog")).toBeNull();
    },
  );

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

  it("fits the photo when the zoom percentage is clicked", async () => {
    const { viewer } = await openFirstPhoto();

    const island = within(viewer).getByRole("group", { name: "Zoom" });
    expect(within(island).getByRole("button", { name: "Zoom out" })).toBeInTheDocument();
    expect(within(island).getByRole("button", { name: "Zoom in" })).toBeInTheDocument();
    const fit = within(island).getByRole("button", { name: /^Fit to window/ });
    expect(fit).toBeDisabled();
    const image = within(viewer).getByRole("img", { name: "IMG_2.jpg" });
    Object.defineProperties(image, {
      naturalWidth: { configurable: true, value: 800 },
      naturalHeight: { configurable: true, value: 600 },
    });
    fireEvent.load(image);
    await waitFor(() => expect(fit).toBeEnabled());
    const initialTransform = image.style.transform;
    const initialZoom = fit.textContent;
    fireEvent.wheel(image, { deltaY: -100, clientX: 100, clientY: 100 });
    expect(fit.textContent).not.toBe(initialZoom);
    expect(image.style.transform).not.toBe(initialTransform);
    fireEvent.click(fit);
    expect(fit.textContent).toBe(initialZoom);
    expect(image.style.transform).toBe(initialTransform);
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
    const level = within(viewer).getByRole("button", { name: /^Fit to window/ });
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
    const { user, viewer } = await openFirstPhoto();

    fireEvent.error(within(viewer).getByRole("img", { name: "IMG_2.jpg" }));

    expect(await screen.findByText("This image can't be displayed")).toBeInTheDocument();
    expect(screen.getByText(/“IMG_2\.jpg” may be damaged/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Open in default app" }));
    expect(openDefault).toHaveBeenCalledWith(`${data.pictures}/IMG_2.jpg`);
  });

  it("does not let grid shortcuts act while the viewer is open", async () => {
    const { user } = await openFirstPhoto();

    await user.keyboard("{Control>}a{/Control}");

    expect(useUIStore.getState().selectedPaths).toEqual([]);
  });
});
