export interface Breadcrumb {
  name: string;
  path: string;
}

/** 42_000 -> "0:42", 3_790_000 -> "1:03:10". Negative or NaN -> "0:00". */
export function formatDuration(ms: number): string {
  const totalSeconds = Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : 0;
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const two = (value: number) => String(value).padStart(2, "0");
  return hours > 0 ? `${hours}:${two(minutes)}:${two(seconds)}` : `${minutes}:${two(seconds)}`;
}

export function basename(path: string): string {
  const normalized = path.replace(/\/+$/, "");
  if (!normalized) return "/";
  const index = normalized.lastIndexOf("/");
  return index >= 0 ? normalized.slice(index + 1) || "/" : normalized;
}

/** Shorten a user-supplied name in a toast while retaining its recognizable end/extension. */
export function toastName(name: string): string {
  const chars = Array.from(name);
  if (chars.length <= 32) return name;
  return `${chars.slice(0, 20).join("")}…${chars.slice(-11).join("")}`;
}

export function parentPath(path: string): string | null {
  const normalized = path.replace(/\/+$/, "");
  if (!normalized || normalized === "/") return null;
  const index = normalized.lastIndexOf("/");
  if (index < 0) return null;
  return index === 0 ? "/" : normalized.slice(0, index);
}

export function joinPath(parent: string, name: string): string {
  return parent === "/" ? `/${name}` : `${parent}/${name}`;
}

export function isPathInside(path: string, parent: string): boolean {
  if (path === parent) return true;
  const normalizedParent = parent.replace(/\/+$/, "");
  return path.startsWith(`${normalizedParent}/`);
}

export function displayPath(path: string, home: string | null): string {
  if (home && isPathInside(path, home)) {
    const relative = path.slice(home.replace(/\/+$/, "").length).replace(/^\/+/, "");
    return relative ? `~/${relative}` : "~";
  }
  return path;
}

export function breadcrumbs(path: string, home: string | null): Breadcrumb[] {
  const normalized = path.replace(/\/+$/, "") || "/";

  if (home && isPathInside(normalized, home)) {
    const relative = normalized.slice(home.replace(/\/+$/, "").length).split("/").filter(Boolean);
    const crumbs: Breadcrumb[] = [{ name: "Home", path: home }];
    let current = home.replace(/\/+$/, "");
    for (const segment of relative) {
      current = `${current}/${segment}`;
      crumbs.push({ name: segment, path: current });
    }
    return crumbs;
  }

  const segments = normalized.split("/").filter(Boolean);
  const crumbs: Breadcrumb[] = [{ name: "/", path: "/" }];
  let current = "";
  for (const segment of segments) {
    current += `/${segment}`;
    crumbs.push({ name: segment, path: current });
  }
  return crumbs;
}

export function formatCount(count: number, singular: string, plural = `${singular}s`): string {
  return `${count.toLocaleString()} ${count === 1 ? singular : plural}`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = "B";
  for (const next of units) {
    value /= 1024;
    unit = next;
    if (value < 1024) break;
  }
  return `${value >= 10 ? value.toFixed(0) : value.toFixed(1)} ${unit}`;
}

export function formatDate(timestampMs: number): string {
  return new Intl.DateTimeFormat(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  }).format(new Date(timestampMs));
}

export function formatDateTime(timestampMs: number): string {
  return new Intl.DateTimeFormat(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(timestampMs));
}

/**
 * How long ago something happened, for status lines: "just now", "5 min ago", "today at 10:41",
 * "yesterday at 10:41", then the date alone.
 */
export function formatSince(timestampMs: number, nowMs: number = Date.now()): string {
  const minutes = Math.floor((nowMs - timestampMs) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const then = new Date(timestampMs);
  const time = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }).format(
    then,
  );
  const startOfToday = new Date(nowMs);
  startOfToday.setHours(0, 0, 0, 0);
  const day = 24 * 60 * 60 * 1000;
  if (timestampMs >= startOfToday.getTime()) return `today at ${time}`;
  if (timestampMs >= startOfToday.getTime() - day) return `yesterday at ${time}`;
  return formatDate(timestampMs);
}

/** `1.4` -> `ƒ/1.4`, `8` -> `ƒ/8`. */
export function formatAperture(aperture: number): string {
  return `ƒ/${Number.isInteger(aperture) ? aperture : Number(aperture.toFixed(1))}`;
}

/** `[1, 250]` -> `1/250 s`; long exposures read as seconds (`2 s`, `0.8 s`). */
export function formatShutter([numerator, denominator]: [number, number]): string {
  if (denominator === 0) return "—";
  if (numerator === 1 || numerator >= denominator) {
    const seconds = numerator / denominator;
    if (numerator >= denominator) {
      return `${Number.isInteger(seconds) ? seconds : Number(seconds.toFixed(1))} s`;
    }
    return `1/${denominator} s`;
  }
  // Something like 10/600 reads better as 1/60.
  const reciprocal = Math.round(denominator / numerator);
  return `1/${reciprocal} s`;
}

export function formatFocalLength(millimetres: number): string {
  return `${Number.isInteger(millimetres) ? millimetres : Number(millimetres.toFixed(1))} mm`;
}

/** Joins make and model without repeating the brand ("Canon" + "Canon EOS R5"). */
export function formatCamera(make: string | null, model: string | null): string | null {
  if (make && model) {
    return model.toLowerCase().startsWith(make.toLowerCase()) ? model : `${make} ${model}`;
  }
  return model ?? make;
}

/** The folder that holds `path`. */
export function parentFolder(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash <= 0 ? "/" : path.slice(0, slash);
}
