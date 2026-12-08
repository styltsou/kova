import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { trashFolder, trashImages, undoFileActions } from "@/lib/bindings";
import { requestTrash } from "@/features/trash/actions";
import { TrashConfirmDialog } from "@/features/trash/TrashConfirmDialog";
import { useTrashConfirmStore } from "@/features/trash/trash-confirm-store";
import { useToastStore } from "@/features/trash/toast-store";
import { useUndoStore } from "@/features/trash/undo-store";

vi.mock("@/lib/bindings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/bindings")>()),
  trashImages: vi.fn(async (paths: string[]) => ({
    trashed: paths.map((path) => ({ path, token: `tok:${path}` })),
    failed: [],
  })),
  trashFolder: vi.fn(async (path: string) => ({
    path,
    token: `tok:${path}`,
    warning: null,
    pathChanges: [],
  })),
  undoFileActions: vi.fn(async (tokens: string[]) => ({
    restored: tokens.map((token) => ({ path: token.slice(4), token })),
    failed: [],
  })),
}));

const photos = (count: number) =>
  Array.from({ length: count }, (_, index) => `/pictures/IMG_${index}.jpg`);
const trips = { path: "/pictures/Trips", name: "Trips" };
const pets = { path: "/pictures/Pets", name: "Pets" };

describe("Trash confirmation", () => {
  beforeEach(() => {
    vi.mocked(trashImages).mockClear();
    vi.mocked(trashFolder).mockClear();
    vi.mocked(undoFileActions).mockClear();
    useTrashConfirmStore.getState().close();
    useUndoStore.getState().clear();
  });

  it("moves fewer than 20 photos straight away", async () => {
    render(<TrashConfirmDialog />);
    requestTrash({ photos: photos(19), folders: [] });

    await waitFor(() => expect(trashImages).toHaveBeenCalledWith(photos(19)));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("asks before moving 20 or more, with Cancel focused", async () => {
    const user = userEvent.setup();
    render(<TrashConfirmDialog />);
    requestTrash({ photos: photos(20), folders: [] });

    const dialog = await screen.findByRole("alertdialog", { name: "Move 20 photos to Trash?" });
    expect(trashImages).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    expect(trashImages).not.toHaveBeenCalled();
  });

  it("moves them once Move to Trash is chosen", async () => {
    const user = userEvent.setup();
    render(<TrashConfirmDialog />);
    requestTrash({ photos: photos(25), folders: [] });

    await user.click(await screen.findByRole("button", { name: "Move to Trash" }));

    await waitFor(() => expect(trashImages).toHaveBeenCalledWith(photos(25)));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it("asks for a small selection that has a folder, and moves photos and folders together", async () => {
    const user = userEvent.setup();
    render(<TrashConfirmDialog />);
    requestTrash({ photos: photos(3), folders: [trips, pets] });

    await screen.findByRole("alertdialog", { name: "Move 3 photos and 2 folders to Trash?" });
    expect(trashImages).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Move to Trash" }));

    await waitFor(() => expect(trashFolder).toHaveBeenCalledTimes(2));
    expect(trashImages).toHaveBeenCalledWith(photos(3));
    expect(trashFolder).toHaveBeenCalledWith(trips.path);
    expect(trashFolder).toHaveBeenCalledWith(pets.path);
    await waitFor(() =>
      expect(useToastStore.getState().toast?.message).toBe(
        "Moved 3 photos and 2 folders to Trash",
      ),
    );

    // One Undo brings everything back.
    expect(useUndoStore.getState().batches).toHaveLength(1);
    expect(useUndoStore.getState().batches[0]).toHaveLength(5);
  });

  it("names a single folder like the folder menu does", async () => {
    render(<TrashConfirmDialog />);
    requestTrash({ photos: [], folders: [trips] });

    expect(
      await screen.findByRole("alertdialog", { name: "Move “Trips” to Trash?" }),
    ).toBeInTheDocument();
  });
});
