import type { FileEntry, FolderEntry, FolderListing } from "@/types/gallery";

export type GalleryItem =
  { kind: "folder"; entry: FolderEntry } | { kind: "image"; entry: FileEntry };

/** Folders lead, images follow. The Rust listing is already sorted, so order is preserved. */
export function buildGalleryItems(listing: FolderListing | undefined): GalleryItem[] {
  if (!listing) return [];

  const folders: GalleryItem[] = listing.folders.map((entry) => ({ kind: "folder", entry }));
  const images: GalleryItem[] = listing.images.map((entry) => ({ kind: "image", entry }));
  return [...folders, ...images];
}

export function itemPath(item: GalleryItem): string {
  return item.entry.path;
}

export function imagePaths(items: GalleryItem[]): string[] {
  return items.filter((item) => item.kind === "image").map((item) => item.entry.path);
}
