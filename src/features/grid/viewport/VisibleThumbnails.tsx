import { useVisibleThumbnails } from "@/features/grid/viewport/use-visible-thumbnails";
import { useFolderPreviewPaths } from "@/features/folders/use-folder-summary";

/**
 * Tells the thumbnail queue what is on screen: the mounted images plus the preview files of the
 * mounted folder cards. Its own component, so a folder summary arriving re-renders only this.
 */
export function VisibleThumbnails({ images, folders }: { images: string[]; folders: string[] }) {
  return folders.length > 0 ? (
    <VisibleWithFolderPreviews images={images} folders={folders} />
  ) : (
    <VisibleImages images={images} />
  );
}

function VisibleImages({ images }: { images: string[] }) {
  useVisibleThumbnails(images);
  return null;
}

function VisibleWithFolderPreviews({ images, folders }: { images: string[]; folders: string[] }) {
  const previews = useFolderPreviewPaths(folders);
  useVisibleThumbnails(previews.length > 0 ? [...images, ...previews] : images);
  return null;
}
