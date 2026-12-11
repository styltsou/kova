import { defaultFilter } from "cmdk";
import { basename } from "@/lib/format";
import { places } from "@/lib/places";
import { useUIStore } from "@/stores/ui-store";
import type { SpecialDirs } from "@/types/gallery";
import type { NameFolderHit } from "@/types/search";
import { MAX_FOLDERS } from "@/features/palette/constants";

/** Known folders that match first, then folders found by name across searchable folders. */
export function mergeFolders(known: string[], named: NameFolderHit[]): string[] {
  return [...new Set([...known, ...named.map((hit) => hit.path)])].slice(0, MAX_FOLDERS);
}

/** The home folder is "Home", as in the sidebar, not the user's name. */
export function folderName(path: string, dirs: SpecialDirs | undefined): string {
  return path === dirs?.home ? "Home" : basename(path);
}

/**
 * One row of folders: pinned then recent (the places when there are neither), or with a query
 * the best name matches among everything known.
 */
export function paletteFolders(
  query: string,
  subfolders: string[],
  dirs: SpecialDirs | undefined,
  limit: number,
) {
  const { pinnedFolders, recentFolders, currentFolder } = useUIStore.getState();
  const known = places(dirs).map((place) => place.path);
  const search = query.trim();
  const elsewhere = (paths: Iterable<string>) =>
    [...new Set(paths)].filter((path) => path !== currentFolder);

  if (!search) {
    const mine = elsewhere([...pinnedFolders, ...recentFolders]);
    return (mine.length > 0 ? mine : elsewhere(known)).slice(0, limit);
  }

  return elsewhere([...pinnedFolders, ...subfolders, ...recentFolders, ...known])
    .map((path) => ({ path, score: defaultFilter(folderName(path, dirs), search) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((entry) => entry.path);
}
