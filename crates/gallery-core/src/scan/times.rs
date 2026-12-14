//! File times as the scan reports them: modified time, and when a file arrived.

use std::fs::Metadata;
use std::time::UNIX_EPOCH;

/// When the file arrived in its folder, as near as the platform can tell, in nanoseconds. On
/// Unix this is the inode change time: set when the file is created, copied or moved in (and also
/// when it is rewritten, renamed or its permissions change). Elsewhere it is the later of the
/// creation and modification times, which a move within one volume keeps (a porting gap: see
/// docs/progress.md).
pub(super) fn added_ns(metadata: &Metadata) -> i128 {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        i128::from(metadata.ctime()) * 1_000_000_000 + i128::from(metadata.ctime_nsec())
    }
    #[cfg(not(unix))]
    {
        let nanos = |time: std::io::Result<std::time::SystemTime>| {
            time.ok()
                .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
                .map_or(0, |duration| duration.as_nanos() as i128)
        };
        nanos(metadata.created()).max(nanos(metadata.modified()))
    }
}

pub(super) fn modified_ms(metadata: &Metadata) -> u64 {
    metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}
