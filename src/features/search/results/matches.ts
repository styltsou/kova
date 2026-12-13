import { basename, formatCount, parentPath } from "@/lib/format";
import type { GalleryItem } from "@/features/grid/items";
import { FIELD_LIMITS, type FieldAnswer } from "@/features/search/field-search";
import { rankAnswer } from "@/features/search/scoped-search";
import { isVideoKind } from "@/types/gallery";
import {
  COLOR_SEARCH_MAX_PHOTOS,
  SEARCH_MAX_RESULTS,
  type ColorCoverage,
  type Coverage,
} from "@/types/search";

/**
 * The field's results as grid items. Words alone: the command palette's ranking, matching folders
 * first, then photos in rank order. With colors: the photos that have them, best first (folders
 * have no colors). Photos are captioned with their folder's name.
 */
export function searchMatches(answer: FieldAnswer | null, showVideos: boolean): GalleryItem[] {
  if (!answer) return [];
  if (answer.colors.length > 0) {
    return (answer.colored?.hits ?? [])
      .filter((hit) => showVideos || !isVideoKind(hit.kind))
      .slice(0, SEARCH_MAX_RESULTS)
      .map((hit) => ({
        kind: "image",
        entry: {
          path: hit.path,
          name: hit.name,
          size: hit.size,
          modifiedAtMs: hit.modifiedAtMs,
          kind: hit.kind,
        },
        folder: basename(parentPath(hit.path) ?? hit.path),
      }));
  }
  const ranked = rankAnswer(answer, FIELD_LIMITS, (file) => showVideos || !isVideoKind(file.kind));
  const folders = ranked.folders.map((hit): GalleryItem => ({
    kind: "folder",
    entry: { path: hit.path, name: hit.name, imageCount: null },
  }));
  const photos = ranked.photos.map((file): GalleryItem => ({
    kind: "image",
    entry: {
      path: file.path,
      name: file.name,
      size: file.size,
      modifiedAtMs: file.modifiedAtMs,
      kind: file.kind,
    },
    folder: basename(parentPath(file.path) ?? file.path),
  }));
  return [...folders, ...photos].slice(0, SEARCH_MAX_RESULTS);
}

/** What the results cover, in one short line. Never implies more was searched than was. */
export function coverageNotes(coverage: Coverage): string[] {
  const notes: string[] = [];
  if (coverage.kind === "partial") notes.push("Only part of this folder is searchable");
  if (coverage.waiting > 0) {
    notes.push(`${formatCount(coverage.waiting, "photo")} still being prepared`);
  }
  const unavailable = coverage.folders.filter((folder) => folder.state === "unavailable");
  if (unavailable.length > 0) {
    notes.push(
      unavailable.length === 1
        ? `${basename(unavailable[0]?.path ?? "")} is unavailable`
        : `${unavailable.length} folders are unavailable`,
    );
  }
  if (coverage.unusable > 0) {
    notes.push(`${formatCount(coverage.unusable, "photo")} couldn't be prepared`);
  }
  return notes;
}

/** What color results cover, in short notes beside the field. */
export function colorCoverageNotes(coverage: ColorCoverage): string[] {
  const notes: string[] = [];
  if (coverage.waiting > 0) {
    notes.push(`Reading colors of ${formatCount(coverage.waiting, "photo")}`);
  }
  if (coverage.truncated) {
    notes.push(
      `Only the first ${COLOR_SEARCH_MAX_PHOTOS.toLocaleString("en-US")} photos were searched`,
    );
  }
  return notes;
}

/** The results' own key: each search starts at the top. */
export function answerKey(answer: FieldAnswer): string {
  return [...answer.colors, answer.query].join(" ");
}
