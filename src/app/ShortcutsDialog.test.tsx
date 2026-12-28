import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { ShortcutsDialog } from "@/app/ShortcutsDialog";
import { useEditStore } from "@/features/edit/edit-store";
import { useUIStore } from "@/stores/ui-store";

describe("Keyboard shortcuts dialog", () => {
  beforeEach(() => {
    useUIStore.getState().setShortcutsOpen(false);
    useUIStore.setState({ viewerPath: null });
    useEditStore.getState().cancel();
  });

  const sectionOf = (heading: string) =>
    screen.getByRole("heading", { name: heading }).closest("section");

  it("lists the shortcuts grouped by where they apply", () => {
    useUIStore.getState().setShortcutsOpen(true);
    render(<ShortcutsDialog />);

    expect(screen.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeInTheDocument();
    for (const heading of [
      "General",
      "Photos",
      "Grid view",
      "Editing",
      "Photo & video viewer",
      "Video controls",
    ]) {
      expect(screen.getByRole("heading", { name: heading })).toBeInTheDocument();
    }
    expect(screen.getByText("Command palette")).toBeInTheDocument();
    expect(screen.getByText("Move to Trash")).toBeInTheDocument();
    expect(screen.getByText("Play / pause")).toBeInTheDocument();
    expect(screen.getByText("Save")).toBeInTheDocument();
    expect(screen.getByText("Save as copy")).toBeInTheDocument();
    expect(screen.getByText("Redo edit step")).toBeInTheDocument();
    expect(screen.getByText("Nudge crop 10 px")).toBeInTheDocument();
    // Anchored at the command palette's place, not centred, so filtering cannot move it.
    const dialog = screen.getByRole("dialog", { name: "Keyboard shortcuts" });
    expect(dialog).toHaveClass("top-[8vh]");
    expect(dialog).not.toHaveClass("top-1/2");
    expect(dialog).not.toHaveClass("-translate-y-1/2");
  });

  it("leaves the video shortcuts out of a build without videos", () => {
    window.__KOVA_VIDEO__ = false;
    useUIStore.getState().setShortcutsOpen(true);
    render(<ShortcutsDialog />);

    expect(screen.getByRole("heading", { name: "Editing" })).toBeInTheDocument();
    expect(sectionOf("Photo viewer")).toHaveClass("opacity-50");
    expect(screen.queryByRole("heading", { name: /video/i })).not.toBeInTheDocument();
    expect(screen.queryByText("Play / pause")).not.toBeInTheDocument();
  });

  it("closes on Escape", async () => {
    const user = userEvent.setup();
    useUIStore.getState().setShortcutsOpen(true);
    render(<ShortcutsDialog />);

    await user.keyboard("{Escape}");
    await waitFor(() => expect(useUIStore.getState().shortcutsOpen).toBe(false));
  });

  it("closes with its close button", async () => {
    const user = userEvent.setup();
    useUIStore.getState().setShortcutsOpen(true);
    render(<ShortcutsDialog />);

    await user.click(screen.getByRole("button", { name: "Close keyboard shortcuts" }));
    await waitFor(() => expect(useUIStore.getState().shortcutsOpen).toBe(false));
  });

  it("focuses the search field and filters by action", async () => {
    const user = userEvent.setup();
    useUIStore.getState().setShortcutsOpen(true);
    render(<ShortcutsDialog />);

    const field = screen.getByRole("textbox", { name: "Search shortcuts" });
    expect(field).toHaveFocus();
    await user.type(field, "rotate");
    // Rotate exists in Photos (quick-rotate) and in Editing (rotate the edit).
    expect(screen.getAllByText("Rotate right")).toHaveLength(2);
    expect(screen.getAllByText("Rotate left")).toHaveLength(2);
    expect(screen.queryByText("Open folder")).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "General" })).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Photos" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Editing" })).toBeInTheDocument();
  });

  it("filters by group heading", async () => {
    const user = userEvent.setup();
    useUIStore.getState().setShortcutsOpen(true);
    render(<ShortcutsDialog />);

    await user.type(screen.getByRole("textbox", { name: "Search shortcuts" }), "editing");
    expect(screen.getByText("Save as copy")).toBeInTheDocument();
    expect(screen.getByText("Nudge crop")).toBeInTheDocument();
    expect(screen.queryByText("Open folder")).not.toBeInTheDocument();
  });

  it("filters by keys, ignoring separators", async () => {
    const user = userEvent.setup();
    useUIStore.getState().setShortcutsOpen(true);
    render(<ShortcutsDialog />);

    const field = screen.getByRole("textbox", { name: "Search shortcuts" });
    await user.type(field, "ctrl+k");
    expect(screen.getByText("Command palette")).toBeInTheDocument();
    expect(screen.queryByText("Settings")).not.toBeInTheDocument();
  });

  it("says so when nothing matches, and the clear button restores the list focused", async () => {
    const user = userEvent.setup();
    useUIStore.getState().setShortcutsOpen(true);
    render(<ShortcutsDialog />);

    const field = screen.getByRole("textbox", { name: "Search shortcuts" });
    await user.type(field, "zzzz");
    expect(screen.getByText("No shortcuts match “zzzz”.")).toBeInTheDocument();
    expect(screen.queryByText("Open folder")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Clear search" }));
    expect(field).toHaveValue("");
    expect(field).toHaveFocus();
    expect(screen.getByText("Open folder")).toBeInTheDocument();
  });

  it("starts unfiltered on each opening", async () => {
    const user = userEvent.setup();
    useUIStore.getState().setShortcutsOpen(true);
    const { rerender } = render(<ShortcutsDialog />);

    const field = screen.getByRole("textbox", { name: "Search shortcuts" });
    await user.type(field, "rotate");
    expect(screen.queryByText("Open folder")).not.toBeInTheDocument();

    useUIStore.getState().setShortcutsOpen(false);
    rerender(<ShortcutsDialog />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    useUIStore.getState().setShortcutsOpen(true);
    rerender(<ShortcutsDialog />);
    expect(screen.getByRole("textbox", { name: "Search shortcuts" })).toHaveValue("");
    expect(screen.getByText("Open folder")).toBeInTheDocument();
  });

  it("de-emphasizes the viewer-surface groups when opened from the grid", () => {
    useUIStore.getState().setShortcutsOpen(true);
    render(<ShortcutsDialog />);

    expect(sectionOf("Editing")).toHaveClass("opacity-50");
    expect(sectionOf("Photo & video viewer")).toHaveClass("opacity-50");
    expect(sectionOf("Video controls")).toHaveClass("opacity-50");
    expect(sectionOf("General")).not.toHaveClass("opacity-50");
    expect(sectionOf("Photos")).not.toHaveClass("opacity-50");
    expect(sectionOf("Grid view")).not.toHaveClass("opacity-50");
  });

  it("de-emphasizes Grid view and Video controls for a photo in the viewer, but not for a video", () => {
    useUIStore.setState({ viewerPath: "/home/user/Pictures/beach.jpg" });
    useUIStore.getState().setShortcutsOpen(true);
    const { unmount } = render(<ShortcutsDialog />);

    expect(sectionOf("Grid view")).toHaveClass("opacity-50");
    expect(sectionOf("Editing")).toHaveClass("opacity-50");
    expect(sectionOf("Video controls")).toHaveClass("opacity-50");
    expect(sectionOf("Photo & video viewer")).not.toHaveClass("opacity-50");
    expect(sectionOf("Photos")).not.toHaveClass("opacity-50");
    unmount();

    useUIStore.setState({ viewerPath: "/home/user/Pictures/clip.mp4" });
    render(<ShortcutsDialog />);
    expect(sectionOf("Grid view")).toHaveClass("opacity-50");
    expect(sectionOf("Editing")).toHaveClass("opacity-50");
    expect(sectionOf("Video controls")).not.toHaveClass("opacity-50");
    expect(sectionOf("Photo & video viewer")).not.toHaveClass("opacity-50");
  });

  it("de-emphasizes the grid and viewer groups while editing", () => {
    useUIStore.setState({ viewerPath: "/home/user/Pictures/beach.jpg" });
    useEditStore.getState().begin({
      path: "/home/user/Pictures/beach.jpg",
      modifiedAtMs: 1,
      width: 100,
      height: 100,
    });
    useUIStore.getState().setShortcutsOpen(true);
    render(<ShortcutsDialog />);

    expect(sectionOf("Grid view")).toHaveClass("opacity-50");
    expect(sectionOf("Photo & video viewer")).toHaveClass("opacity-50");
    expect(sectionOf("Video controls")).toHaveClass("opacity-50");
    expect(sectionOf("Editing")).not.toHaveClass("opacity-50");
    expect(sectionOf("General")).not.toHaveClass("opacity-50");
    expect(sectionOf("Photos")).not.toHaveClass("opacity-50");
  });

  it("turns the de-emphasis off while searching", async () => {
    const user = userEvent.setup();
    useUIStore.getState().setShortcutsOpen(true);
    render(<ShortcutsDialog />);

    expect(sectionOf("Video controls")).toHaveClass("opacity-50");
    await user.type(screen.getByRole("textbox", { name: "Search shortcuts" }), "volume");
    expect(screen.getByText("Volume")).toBeInTheDocument();
    expect(sectionOf("Video controls")).not.toHaveClass("opacity-50");
  });

  it("uses three columns on wide windows, with Editing last", () => {
    onTestFinished(() => {
      vi.restoreAllMocks();
    });
    vi.spyOn(window, "matchMedia").mockImplementation(
      (query: string) =>
        ({
          matches: query.includes("1280"),
          media: query,
          onchange: null,
          addListener: vi.fn(),
          removeListener: vi.fn(),
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
          dispatchEvent: vi.fn(),
        }) as MediaQueryList,
    );
    useUIStore.getState().setShortcutsOpen(true);
    render(<ShortcutsDialog />);

    const headings = screen
      .getAllByRole("heading")
      .map((heading) => heading.textContent)
      .filter((text) => text !== "Keyboard shortcuts");
    expect(headings).toEqual([
      "General",
      "Grid view",
      "Photos",
      "Photo & video viewer",
      "Video controls",
      "Editing",
    ]);
    expect(screen.getByRole("dialog", { name: "Keyboard shortcuts" })).toHaveClass(
      "xl:w-[min(94vw,62rem)]",
    );
  });
});
