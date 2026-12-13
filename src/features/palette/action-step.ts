import type { FolderActionRequest } from "@/features/folders/folder-action-store";
import type { TrashRequest } from "@/features/trash/actions/trash";

/** Extra information collected inside the palette before an action runs. */
export type ActionStep =
  | { kind: "folder"; request: Omit<FolderActionRequest, "id"> }
  | { kind: "trash"; request: TrashRequest };
