import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { trashFolder, trashImages, undoFileActions } from "@/lib/bindings";

import {
  ERROR_TOAST_MS,
  INFO_TOAST_MS,
  UNDO_TOAST_MS,
  useToastStore,
} from "@/features/trash/toast-store";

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
