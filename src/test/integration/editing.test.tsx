import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import App from "@/App";
import { listFolder, rotateImages, saveEdit, trashImages, undoFileActions } from "@/lib/bindings";
import { useEditStore } from "@/features/edit/edit-store";

import { useEditProgressStore } from "@/features/edit/progress-store";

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

  it("uses the chosen blurred thumbnail in edit mode without transforming the background", async () => {
    const { user, editor } = await openEditor();
    expect(within(editor).queryByTestId("viewer-backdrop")).not.toBeInTheDocument();
    const thumbnail = within(editor).getByTestId("viewer-placeholder").getAttribute("src");

    act(() => useUIStore.getState().setViewerBackdrop("blur"));
    const backdrop = within(editor).getByTestId("viewer-backdrop");
    const backgroundImage = backdrop.querySelector("img");
    expect(backgroundImage).toHaveAttribute("src", thumbnail);
    expect(backgroundImage?.getAttribute("src")).toMatch(/^thumb:\/\//);

    await user.keyboard("rm");
    await user.click(within(editor).getByRole("button", { name: "1:1" }));
    expect(within(editor).getByTestId("viewer-backdrop")).toBe(backdrop);
    expect(backgroundImage).not.toHaveAttribute("style");
    expect(backgroundImage).toHaveAttribute("src", thumbnail);

    await user.keyboard("{Escape}");
    const viewer = await screen.findByRole("dialog", { name: "Viewing IMG_2.jpg" });
    expect(within(viewer).getByTestId("viewer-backdrop")).toBe(backdrop);
    // Re-entering with blur already enabled also uses the chosen background.
    await user.keyboard("e");
    const reopened = await screen.findByRole("dialog", { name: "Editing IMG_2.jpg" });
    expect(within(reopened).getByTestId("viewer-backdrop")).toBe(backdrop);
    act(() => useUIStore.getState().setViewerBackdrop("plain"));
    expect(within(reopened).queryByTestId("viewer-backdrop")).not.toBeInTheDocument();
    expect(within(reopened).getByRole("button", { name: "Save" })).toBeDisabled();
  });

  it.each([false, true])(
    "keeps the same photo and restores viewer controls after editing (rail enabled: %s)",
    async (rail) => {
      useUIStore.getState().setShowThumbnailRail(rail);
      const user = renderApp();
      await findHeading("Pictures");
      await user.click(await screen.findByRole("button", { name: /^IMG_2\.jpg/ }));
      const viewer = await screen.findByRole("dialog", { name: "Viewing IMG_2.jpg" });
      const media = within(viewer).getByTestId("viewer-media-area");
      const photo = within(viewer).getByRole("img", { name: "IMG_2.jpg" });
      Object.defineProperties(photo, {
        naturalWidth: { value: 800 },
        naturalHeight: { value: 600 },
      });
      fireEvent.load(photo);
      await waitFor(() => expect(photo).toHaveClass("opacity-100"));
      const fitted = photo.getAttribute("style");
      await user.keyboard("i");
      const info = within(viewer).getByRole("complementary", { name: "Image info" });
      const dock = within(viewer).queryByTestId("thumbnail-rail-dock");
      expect(!!dock).toBe(rail);

      await user.keyboard("e");
      expect(within(viewer).getByRole("img", { name: "Preview of IMG_2.jpg" })).toBe(photo);
      expect(photo.parentElement).toContainElement(within(viewer).getByTestId("crop-frame"));
      expect(within(viewer).getByTestId("viewer-media-area")).toBe(media);
      expect(media.classList.contains("top-10")).toBe(rail);
      expect(within(viewer).queryByRole("group", { name: "Zoom" })).toBeNull();
      expect(within(viewer).queryByRole("button", { name: "Back to grid" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
      expect(info).toHaveAttribute("inert");
      expect(info).toHaveClass("duration-[160ms]");
      if (dock) expect(dock).toHaveAttribute("inert");
      fireEvent.wheel(photo, { deltaY: -150 });
      await user.keyboard("r");
      expect(photo.style.transform).toContain("rotate(90deg)");
      expect(within(viewer).getByLabelText("Output size")).toHaveTextContent("600 × 800 px");
      await user.keyboard("{Escape}");
      expect(within(viewer).getByRole("img", { name: "IMG_2.jpg" })).toBe(photo);
      expect(photo.getAttribute("style")).toBe(fitted);
      expect(info).not.toHaveAttribute("inert");
      // The return matches the photo too, then the panel goes back to its normal speed.
      expect(info).toHaveClass("duration-[160ms]");
      await waitFor(() => expect(info).toHaveClass("duration-200"));
      if (dock) {
        expect(within(viewer).getByTestId("thumbnail-rail-dock")).toBe(dock);
        expect(dock).not.toHaveAttribute("inert");
      }
      expect(within(viewer).getByRole("group", { name: "Zoom" })).toBeInTheDocument();
      await user.keyboard("{Escape}");
      expect(info).toHaveAttribute("inert");
      expect(viewer).toBeInTheDocument();
    },
  );

  it("scales the photo and crop together in both directions and honours reduced motion", async () => {
    useUIStore.getState().setShowThumbnailRail(false);
    const user = renderApp();
    await findHeading("Pictures");
    const tile = await screen.findByRole("button", { name: /^IMG_2\.jpg/ });
    // At 608px tall the 600px photo fits at 100%, then at 80% between the edit rows.
    for (const [dimension, value] of [
      ["clientWidth", 1000],
      ["clientHeight", 608],
    ] as const) {
      const size = vi.spyOn(Element.prototype, dimension, "get").mockImplementation(function (
        this: Element,
      ) {
        return this.getAttribute("data-testid") === "viewer-media-area" ? value : 0;
      });
      onTestFinished(() => size.mockRestore());
    }
    await user.click(tile);
    const photo = await screen.findByRole("img", { name: "IMG_2.jpg" });
    Object.defineProperties(photo, {
      naturalWidth: { value: 800 },
      naturalHeight: { value: 600 },
    });
    fireEvent.load(photo);
    await waitFor(() => expect(photo).toHaveClass("opacity-100"));
    const animate = vi.fn(() => ({ cancel: vi.fn() }));
    Object.defineProperty(photo.parentElement!, "animate", { value: animate });

    await user.keyboard("e");
    expect(photo.style.transform).toContain("scale(0.8)");
    expect(screen.getByTestId("crop-frame")).toHaveStyle({ height: "480px" });
    await user.keyboard("r{Escape}");
    expect(photo.style.transform).toContain("scale(1)");
    expect(animate).toHaveBeenNthCalledWith(
      1,
      [
        { transform: "translate(0px, 0px) scale(1.25)" },
        { transform: "translate(0px, 0px) scale(1)" },
      ],
      expect.anything(),
    );
    expect(animate).toHaveBeenNthCalledWith(
      2,
      [
        { transform: "translate(0px, 0px) scale(0.8)" },
        { transform: "translate(0px, 0px) scale(1)" },
      ],
      expect.anything(),
    );

    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    await vi.mocked(window.matchMedia).withImplementation(
      () => ({ ...reduced, matches: true }),
      async () => {
        await user.keyboard("e");
        expect(photo.style.transform).toContain("scale(0.8)");
        await user.keyboard("{Escape}");
        expect(photo.style.transform).toContain("scale(1)");
        expect(animate).toHaveBeenCalledTimes(2);
      },
    );
  });

  it("carries zoom to Fit once and cancels that motion when editing is interrupted", async () => {
    const user = renderApp();
    await findHeading("Pictures");
    await user.click(await screen.findByRole("button", { name: /^IMG_2\.jpg/ }));
    const viewer = await screen.findByRole("dialog", { name: "Viewing IMG_2.jpg" });
    const photo = within(viewer).getByRole("img", { name: "IMG_2.jpg" });
    const cancel = vi.fn();
    const animate = vi.fn(() => ({ cancel }));
    Object.defineProperties(photo, {
      naturalWidth: { value: 800 },
      naturalHeight: { value: 600 },
    });
    Object.defineProperty(photo.parentElement!, "animate", { value: animate });
    fireEvent.load(photo);
    await waitFor(() => expect(photo).toHaveClass("opacity-100"));
    const fit = photo.style.transform;
    await user.keyboard("+");
    const zoom = photo.style.transform;
    expect(zoom).not.toBe(fit);
    await user.keyboard("e");
    expect(animate).toHaveBeenCalledExactlyOnceWith(
      [
        { transform: expect.stringContaining("scale(1.25)") },
        { transform: expect.stringContaining("scale(1)") },
      ],
      expect.objectContaining({ duration: 160 }),
    );
    await user.keyboard("{Escape}e");
    expect(cancel).toHaveBeenCalledOnce();
    expect(animate).toHaveBeenCalledOnce();
    expect(photo.style.transform).toBe(fit);
    expect(within(viewer).getByRole("button", { name: "Cancel" })).toBeEnabled();
  });

  it("carries a pending preview rotation through the thumbnail-to-photo swap", async () => {
    const { user, editor } = await openEditor();
    const thumbnail = within(editor).getByTestId("viewer-placeholder");
    const photo = within(editor).getByRole("img", { name: "Preview of IMG_2.jpg" });
    const frame = within(editor).getByTestId("crop-frame");
    await user.keyboard("r");
    expect(thumbnail.style.transform).toBe("rotate(90deg)");
    Object.defineProperties(photo, {
      naturalWidth: { value: 800 },
      naturalHeight: { value: 600 },
    });
    fireEvent.load(photo);
    await waitFor(() => expect(photo).toHaveClass("opacity-100"));
    expect(thumbnail).not.toBeInTheDocument();
    expect(photo.style.transform).toContain("rotate(90deg)");
    expect(within(editor).getByTestId("crop-frame")).toBe(frame);
    expect(frame).toHaveStyle({ width: "600px", height: "800px" });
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
