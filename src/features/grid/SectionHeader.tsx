import { basename, formatCount, joinPath } from "@/lib/format";

export const SECTION_HEADER_HEIGHT = 32;

interface SectionHeaderProps {
  /** The open folder, and the section's directory relative to it ("" for the folder itself). */
  rootPath: string;
  folder: string;
  count: number;
  onOpenFolder: (path: string) => void;
}

/** Names a folder section in All photos. Not a grid item: never focused by arrows or selected. */
export function SectionHeader({ rootPath, folder, count, onOpenFolder }: SectionHeaderProps) {
  const label = folder === "" ? basename(rootPath) : folder.split("/").join(" › ");

  return (
    <h2 className="flex h-full min-w-0 items-center">
      <button
        type="button"
        tabIndex={-1}
        onClick={() => onOpenFolder(folder === "" ? rootPath : joinPath(rootPath, folder))}
        className="flex min-w-0 items-baseline gap-2 rounded-sm px-0.5 text-xs outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/60"
      >
        <span className="truncate font-medium">{label}</span>{" "}
        <span className="shrink-0 font-normal text-muted-foreground">
          {formatCount(count, "photo")}
        </span>
      </button>
    </h2>
  );
}
