import { describe, expect, it } from "vitest";
import { formatDate, formatSince, toastName } from "@/lib/format";

describe("toast names", () => {
  it("keeps short names and shortens long names with their ending", () => {
    expect(toastName("photo.jpg")).toBe("photo.jpg");
    expect(toastName("a".repeat(32))).toBe("a".repeat(32));
    expect(toastName(`${"a".repeat(40)}.jpeg`)).toBe(`${"a".repeat(20)}…${"a".repeat(6)}.jpeg`);
    expect(Array.from(toastName(`${"📷".repeat(35)}.jpg`))).toHaveLength(32);
  });
});
import {
  formatAperture,
  formatCamera,
  formatDuration,
  formatFocalLength,
  formatShutter,
} from "@/lib/format";

describe("exposure formatting", () => {
  it("formats aperture", () => {
    expect(formatAperture(1.4)).toBe("ƒ/1.4");
    expect(formatAperture(8)).toBe("ƒ/8");
    expect(formatAperture(2.8000001)).toBe("ƒ/2.8");
  });

  it("formats shutter speeds as fractions, whole seconds, or reduced fractions", () => {
    expect(formatShutter([1, 250])).toBe("1/250 s");
    expect(formatShutter([1, 1])).toBe("1 s");
    expect(formatShutter([2, 1])).toBe("2 s");
    expect(formatShutter([5, 2])).toBe("2.5 s");
    expect(formatShutter([10, 600])).toBe("1/60 s");
    expect(formatShutter([1, 0])).toBe("—");
  });

  it("formats focal length", () => {
    expect(formatFocalLength(35)).toBe("35 mm");
    expect(formatFocalLength(5.7)).toBe("5.7 mm");
  });

  it("does not repeat the make when the model already starts with it", () => {
    expect(formatCamera("Canon", "Canon EOS R5")).toBe("Canon EOS R5");
    expect(formatCamera("Fujifilm", "X-T5")).toBe("Fujifilm X-T5");
    expect(formatCamera(null, "Pixel 8")).toBe("Pixel 8");
    expect(formatCamera("Sony", null)).toBe("Sony");
    expect(formatCamera(null, null)).toBeNull();
  });
});

describe("formatDuration", () => {
  it("formats minutes and seconds, adding hours only when needed", () => {
    expect(formatDuration(0)).toBe("0:00");
    expect(formatDuration(42_000)).toBe("0:42");
    expect(formatDuration(59_999)).toBe("0:59");
    expect(formatDuration(60_000)).toBe("1:00");
    expect(formatDuration(3_599_000)).toBe("59:59");
    expect(formatDuration(3_600_000)).toBe("1:00:00");
    expect(formatDuration(3_790_000)).toBe("1:03:10");
    expect(formatDuration(36_000_000)).toBe("10:00:00");
  });

  it("shows 0:00 for negative, NaN and infinite values", () => {
    expect(formatDuration(-5000)).toBe("0:00");
    expect(formatDuration(Number.NaN)).toBe("0:00");
    expect(formatDuration(Number.POSITIVE_INFINITY)).toBe("0:00");
  });
});

describe("time since", () => {
  it("counts minutes in the last hour, then names the day", () => {
    const now = new Date(2026, 11, 10, 15, 30).getTime();
    expect(formatSince(now - 20_000, now)).toBe("just now");
    expect(formatSince(now - 5 * 60_000, now)).toBe("5 min ago");
    expect(formatSince(new Date(2026, 11, 10, 9, 5).getTime(), now)).toMatch(/^today at /);
    expect(formatSince(new Date(2026, 11, 9, 22, 0).getTime(), now)).toMatch(/^yesterday at /);
    const older = new Date(2026, 11, 1, 12, 0).getTime();
    expect(formatSince(older, now)).toBe(formatDate(older));
  });
});
