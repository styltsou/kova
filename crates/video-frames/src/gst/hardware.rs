//! Which H.264 decoder playback would pick, and whether it is a hardware one.

use gstreamer as gst;
use gstreamer::prelude::*;

/// One video decoder that takes H.264, as the registry describes it.
#[derive(Debug, Clone, Copy)]
pub(super) struct Decoder<'a> {
    pub(super) name: &'a str,
    pub(super) rank: i32,
    pub(super) klass: &'a str,
}

/// Whether the decoder playback would pick, by rank and then by name as decodebin orders them, is
/// a hardware one. Legacy `vaapi*` decoders do not count: WebKitGTK leaves them out unless
/// `WEBKIT_GST_ENABLE_LEGACY_VAAPI` is set.
pub(super) fn first_is_hardware<'a>(
    decoders: impl IntoIterator<Item = Decoder<'a>>,
) -> Option<bool> {
    decoders
        .into_iter()
        .filter(|decoder| !decoder.name.starts_with("vaapi"))
        .max_by(|a, b| a.rank.cmp(&b.rank).then_with(|| b.name.cmp(a.name)))
        .map(|decoder| decoder.klass.split('/').any(|part| part == "Hardware"))
}

/// See [`crate::h264_decoder_is_hardware`].
pub(crate) fn h264_decoder_is_hardware() -> Option<bool> {
    gst::init().ok()?;
    let caps = gst::Caps::builder("video/x-h264")
        .field("stream-format", "avc")
        .field("alignment", "au")
        .build();
    // decodebin only plugs decoders from MARGINAL up, so a rank lowered to NONE drops out here too.
    let factories = gst::ElementFactory::factories_with_type(
        gst::ElementFactoryType::DECODER | gst::ElementFactoryType::MEDIA_VIDEO,
        gst::Rank::MARGINAL,
    );
    let decoders: Vec<_> = factories
        .iter()
        .filter(|factory| factory.can_sink_any_caps(&caps))
        .map(|factory| {
            (
                factory.name().to_string(),
                i32::from(factory.rank()),
                factory
                    .metadata(gst::ELEMENT_METADATA_KLASS)
                    .unwrap_or_default()
                    .to_owned(),
            )
        })
        .collect();
    first_is_hardware(decoders.iter().map(|(name, rank, klass)| Decoder {
        name,
        rank: *rank,
        klass,
    }))
}
