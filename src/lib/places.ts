import { Download, FileText, House, Image, Monitor, Scan, type LucideIcon } from "lucide-react";
import type { SpecialDirs } from "@/types/gallery";

export interface Place {
  path: string;
  label: string;
  icon: LucideIcon;
}

/** The XDG places this machine has, in the sidebar's order. */
export function places(dirs: SpecialDirs | undefined): Place[] {
  if (!dirs) return [];

  return [
    { path: dirs.home, label: "Home", icon: House },
    { path: dirs.pictures, label: "Pictures", icon: Image },
    { path: dirs.screenshots, label: "Screenshots", icon: Scan },
    { path: dirs.documents, label: "Documents", icon: FileText },
    { path: dirs.downloads, label: "Downloads", icon: Download },
    { path: dirs.desktop, label: "Desktop", icon: Monitor },
  ].flatMap((place) => (place.path ? [{ ...place, path: place.path }] : []));
}
