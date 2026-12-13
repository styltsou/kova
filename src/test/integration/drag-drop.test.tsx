import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { moveFiles, undoFileActions } from "@/lib/bindings";

import { useUIStore } from "@/stores/ui-store";
import { findHeading, renderApp } from "@/test/app-harness";

vi.mock("@/lib/bindings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/bindings")>();
  const { bindingsMock } = await import("@/test/app-data");
  return { ...actual, ...bindingsMock() };
});

vi.mock("@/lib/tauri/dialog", () => ({
  chooseFolder: vi.fn(async () => null),
}));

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

  // A mouse, as in the app. Without a pointer type the press counts as a touch, and the photo's
  // and the gallery's context menus start their long-press timers (700 ms): on a slow run they
  // open mid-test and turn off pointer events on the whole page.
  const drag = (tile: HTMLElement, onto: Element | null) => {
    fireEvent.pointerDown(tile, {
      button: 0,
      buttons: 1,
      clientX: 0,
      clientY: 0,
      pointerType: "mouse",
    });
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
