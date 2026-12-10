import type { FolderAction } from "@/features/folders/folder-action-store";

/** Media rename edits the stem; Rust preserves the extension. */
export function initialActionName(request: FolderAction): string {
  if (request.kind === "create") return "New folder";
  if (request.kind !== "renameMedia") return request.name;
  const dot = request.name.lastIndexOf(".");
  return dot > 0 ? request.name.slice(0, dot) : request.name;
}

/** Shared by the naming dialog and the command palette. Rust also validates every name. */
export function invalidActionName(request: FolderAction, name: string): boolean {
  return (
    name.trim().length === 0 ||
    name.includes("/") ||
    name.includes("\\") ||
    [...name].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) ||
    name === "." ||
    name === ".." ||
    (request.kind !== "create" && name === initialActionName(request))
  );
}
