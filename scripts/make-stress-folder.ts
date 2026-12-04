/**
 * Generate a throwaway folder of PNGs (and optionally videos) for scanning and thumbnail
 * performance work.
 *
 *   bun scripts/make-stress-folder.ts /tmp/opencode/kova-stress 5000
 *   bun scripts/make-stress-folder.ts /tmp/opencode/kova-mixed 500 --videos 500
 *
 * Videos are copies of the committed synthetic clips under new names.
 *
 * The folder must be new or empty: this script never overwrites user data.
 */
import { copyFileSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const usage = "usage: bun scripts/make-stress-folder.ts <empty-dir> [count] [--videos <n>]";
const args = process.argv.slice(2);
let videos = 0;
const videosAt = args.indexOf("--videos");
if (videosAt !== -1) {
  videos = Number(args[videosAt + 1]);
  args.splice(videosAt, 2);
}
const [targetArg, countArg = "5000", ...extra] = args;

if (!targetArg || extra.length > 0) {
  console.error(usage);
  process.exit(1);
}

const target = targetArg;
const count = Number(countArg);
if (!Number.isInteger(count) || !Number.isInteger(videos) || count < 0 || videos < 0) {
  console.error("count and --videos must be whole numbers of 0 or more");
  process.exit(1);
}
if (count + videos === 0) {
  console.error("nothing to write");
  process.exit(1);
}

try {
  mkdirSync(target, { recursive: true });
} catch (error) {
  console.error(`cannot create ${target}: ${(error as Error).message}`);
  process.exit(1);
}
if (readdirSync(target).length > 0) {
  console.error(`${target} is not empty; choose a fresh directory`);
  process.exit(1);
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let value = n;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[n] = value >>> 0;
  }
  return table;
})();

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const payload = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(payload), 0);
  return Buffer.concat([length, payload, crc]);
}

function encodePng(width: number, height: number, hue: number): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // truecolour
  header[10] = 0;
  header[11] = 0;
  header[12] = 0;

  const stride = width * 3 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * stride;
    raw[row] = 0; // no filter
    for (let x = 0; x < width; x += 1) {
      const offset = row + 1 + x * 3;
      const blend = (x / width + y / height) / 2;
      raw[offset] = Math.round(40 + 170 * Math.sin((blend + hue / 360) * Math.PI));
      raw[offset + 1] = Math.round(50 + 150 * blend);
      raw[offset + 2] = Math.round(60 + 150 * Math.cos((blend + hue / 720) * Math.PI));
    }
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw, { level: 6 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const variants = Array.from({ length: 24 }, (_, index) =>
  encodePng(
    index % 3 === 0 ? 480 : 640,
    index % 3 === 0 ? 640 : 420,
    (index * 360) / 24,
  ),
);

console.log(`writing ${count} images to ${target} (${variants.length} variants)`);

const started = performance.now();
for (let index = 0; index < count; index += 1) {
  const bytes = variants[index % variants.length];
  const name = `stress_${String(index + 1).padStart(5, "0")}.png`;
  writeFileSync(join(target, name), bytes);
  if ((index + 1) % 500 === 0) {
    console.log(`  ${index + 1}/${count}`);
  }
}

if (videos > 0) {
  const fixtures = fileURLToPath(new URL("../crates/video-frames/tests/fixtures", import.meta.url));
  // The truncated clip is left out: it is there to fail.
  const clips = readdirSync(fixtures)
    .filter((name) => name !== "truncated.mp4")
    .sort();
  console.log(`copying ${videos} videos (${clips.length} variants)`);
  for (let index = 0; index < videos; index += 1) {
    const clip = clips[index % clips.length];
    const name = `stress_${String(index + 1).padStart(5, "0")}${extname(clip)}`;
    copyFileSync(join(fixtures, clip), join(target, name));
  }
}

const elapsed = ((performance.now() - started) / 1000).toFixed(1);
console.log(`done in ${elapsed}s`);
