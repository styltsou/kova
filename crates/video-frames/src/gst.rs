//! Linux backend: GStreamer, in-process.
//!
//! One short-lived pipeline per request:
//!
//! ```text
//! uridecodebin (caps=video/x-raw, software decoders) -> videoscale
//!     -> capsfilter (width/height in [1, max_edge], square pixels) -> videoflip (auto)
//!     -> videoconvert -> appsink (RGBA)
//! ```
//!
//! Audio and subtitle streams never match the video-only `caps`, so decodebin exposes no pad for
//! them and nothing is linked or decoded for them.
//!
//! Seeking happens before the pipeline prerolls. Prerolling needs a decoded picture, so seeking
//! afterwards would decode the first frame of the file only to throw it away (tens of
//! milliseconds at 4K). Instead the video decoder is held at its first compressed buffer, when the
//! demuxer already knows the duration and can seek, and the seek is sent upstream from there. The
//! flush releases the decoder, and the keyframe at the target is the first thing it decodes. A
//! file that cannot be handled that way is prerolled first and sought afterwards: one with several
//! video tracks (which of them gets linked would then be down to timing), one the demuxer refuses
//! to seek, and one that prerolls without its decoder being handed anything.
//!
//! Gap markers are removed where a demuxer hands out pictures. A demuxer sends one where a stream
//! has nothing yet, as in a file whose picture starts seconds after its sound, and the pipeline
//! would preroll on it with no picture to show. Matroska's also reach the parser before it has seen
//! any data, which for VP9 ends in a failed negotiation. Without them the pipeline waits for the
//! first picture there is.
//!
//! The end of the stream must not reach a decoder that was sought this way. It would make the
//! decoder give up the pictures it holds, and in GStreamer's libav plugin (seen with 1.28.2) a
//! pipeline closing during that, as on cancel, crashes the process. So where the stream ends before
//! the first picture is out (a clip with a frame or two after the keyframe, a truncated file), the
//! end is stopped at the decoder and the file is decoded again, prerolled first.
//!
//! Software decoders only: one keyframe at thumbnail size decodes in tens of milliseconds, while a
//! hardware decoder opens a GPU device per pipeline and hands back GPU memory that has to be
//! copied out again. Playback in the webview still uses hardware decoding.
//!
//! libav decoders thread inside a frame, not across frames. Across frames, their default, they keep
//! one picture per core in flight and decode all of them before the first comes out: for two 4K
//! HEVC clips at once that was 1.7 GB on 16 cores, against 0.7 GB and half the time this way.
//!
//! Scaling comes first, so the colour conversion and the flip work on the small frame (about
//! 30 ms less per 4K frame than converting first).
//!
//! Output size: the capsfilter does not name a size, it gives a box (`width` and `height` each in
//! `[1, max_edge]`). `videoscale` fixates a range to the value closest to its input while keeping
//! the display aspect ratio, so the frame is scaled down to fit the box, never up. The box is
//! square, so the rotation `videoflip` applies afterwards keeps the frame inside it.
//! The real size is read from the caps of the pulled sample, so no source dimensions have to be
//! known in advance (they can change when the rotation tag arrives after the first caps).

mod backend;
mod decoder_hold;
mod frame;
mod hardware;
mod pipeline;

#[cfg(test)]
mod tests;

pub(crate) use backend::backend;
pub(crate) use hardware::h264_decoder_is_hardware;
