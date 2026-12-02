import { describe, expect, it } from "vitest";
import { formatAperture, formatCamera, formatFocalLength, formatShutter } from "@/lib/format";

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
