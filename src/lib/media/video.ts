import type { VideoKind } from "@/types/gallery";

/** The codec strings `canPlayType` is asked about, by the names the metadata reader reports. */
const CODEC_STRINGS: Record<string, string> = {
  h264: "avc1.640028",
  hevc: "hvc1.1.6.L120.90",
  vp9: "vp09.00.10.08",
  vp8: "vp8",
  av1: "av01.0.08M.08",
};

/** QuickTime asks as MP4: WebKit and Chromium accept H.264 and HEVC in a MOV under that type. */
const MIME_TYPES: Record<VideoKind, string> = {
  mp4: "video/mp4",
  mov: "video/mp4",
  webm: "video/webm",
  mkv: "video/x-matroska",
};

let probe: HTMLVideoElement | null = null;

/**
 * Whether this webview can probably play a video of `kind` encoded with `codec`. An empty answer
 * from `canPlayType` means no on this system, so the viewer can show its fallback at once. An
 * unknown or missing codec returns true: try it and let the load decide.
 */
export function canPlayVideo(kind: VideoKind, codec: string | undefined): boolean {
  const codecString = codec === undefined ? undefined : CODEC_STRINGS[codec.toLowerCase()];
  if (codecString === undefined) return true;
  probe ??= document.createElement("video");
  return probe.canPlayType(`${MIME_TYPES[kind]}; codecs="${codecString}"`) !== "";
}
