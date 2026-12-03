import type { TreeEntry } from "@/features/tree/tree-store";
import { isVideoKind, type FileEntry, FolderEntry, FolderListing } from "@/types/gallery";

export type GalleryItem =
  | { kind: "folder"; entry: FolderEntry }
  /** `folder` is set in All photos: the directory relative to the open folder ("" for itself). */
  | { kind: "image"; entry: FileEntry; folder?: string };

/** Folders lead, images follow. The Rust listing is already sorted, so order is preserved. */
export function buildGalleryItems(
  listing: FolderListing | undefined,
  showVideos = true,
): GalleryItem[] {
  if (!listing) return [];

  const folders: GalleryItem[] = listing.folders.map((entry) => ({ kind: "folder", entry }));
  const images: GalleryItem[] = listing.images
    .filter((entry) => showVideos || !isVideoKind(entry.kind))
    .map((entry): GalleryItem => ({ kind: "image", entry }));
  return [...folders, ...images];
}

/** All photos: no folder tiles, already in the order Rust sent them. */
export function buildTreeItems(entries: TreeEntry[], showVideos = true): GalleryItem[] {
  return entries
    .filter((entry) => showVideos || !isVideoKind(entry.kind))
    .map((entry): GalleryItem => ({ kind: "image", entry, folder: entry.folder }));
}

export function itemPath(item: GalleryItem): string {
  return item.entry.path;
}

export function imagePaths(items: GalleryItem[]): string[] {
  return items.filter((item) => item.kind === "image").map((item) => item.entry.path);
}
