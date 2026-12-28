import { fireEvent, screen, waitFor, within } from "@testing-library/react";

import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { reveal, rotateImages } from "@/lib/bindings";

import { useToastStore } from "@/features/trash/toast-store";

import { viewGroup } from "@/features/palette/commands/view-group";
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

  it.each([1, 2, 3])(
    "hides the enabled rail for small video viewing lists (%i items)",
    async (count) => {
      const listing = data.listings[data.pictures];
      if (!listing) throw new Error("Missing fixture listing");
      const original = listing.images;
      listing.images = [videoEntry, ...original.filter((item) => item !== videoEntry)].slice(
        0,
        count,
      );
      onTestFinished(() => {
        listing.images = original.filter((item) => item !== videoEntry);
      });
      useUIStore.getState().setShowThumbnailRail(true);
      const user = renderApp();
      await findHeading("Pictures");
      await user.click(await screen.findByRole("button", { name: /^clip\.mp4/ }));
      const viewer = await screen.findByRole("dialog", { name: "Viewing clip.mp4" });
      expect(within(viewer).queryByTestId("thumbnail-rail-dock") !== null).toBe(count >= 3);
      expect(useUIStore.getState().showThumbnailRail).toBe(true);
    },
  );

  it("has no video settings or commands in a build without videos", async () => {
    window.__KOVA_VIDEO__ = false;
    const user = renderApp();
    await findHeading("Pictures");

    await user.keyboard("{Control>},{/Control}");
    const dialog = await screen.findByRole("dialog", { name: "Settings" });
    expect(within(dialog).getByRole("tab", { name: "Viewer" })).toBeInTheDocument();
    expect(within(dialog).queryByRole("tab", { name: "Videos" })).not.toBeInTheDocument();

    const ids = () => viewGroup(false).commands.map((command) => command.id);
    expect(ids()).not.toContain("videos");
    window.__KOVA_VIDEO__ = true;
    expect(ids()).toContain("videos");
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
