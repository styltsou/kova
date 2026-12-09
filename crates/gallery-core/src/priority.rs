//! Lower CPU priority for Kova's own background threads, so the interface wins the processor when
//! it is busy. Linux only for now.
//!
//! On Linux `nice` is per thread, and a thread starts with the value of the thread that created it,
//! so threads a lowered worker starts (a decoder's, a runtime's pool) are lowered too.

/// Thumbnail workers: below the interface, above search indexing. Thumbnails are work someone is
/// waiting for; at any positive value the interface still gets about three times their share of a
/// contended core, and with idle cores they run at full speed.
pub(crate) const THUMBNAIL_NICE: i32 = 5;

/// The search worker: pure background work.
pub(crate) const SEARCH_NICE: i32 = 10;

/// Sets this thread's nice value to `nice`. Only lowers: a value at or below the current one is
/// left alone (raising priority needs privileges anyway).
#[cfg(all(target_os = "linux", target_env = "gnu"))]
pub(crate) fn lower_current_thread(nice: i32) {
    // SAFETY: gettid has no preconditions; getpriority and setpriority act on our own thread id.
    unsafe {
        let tid = libc::gettid() as libc::id_t;
        // -1 is also a valid nice value, so errno tells an error apart; a failed read just means
        // "set it".
        *libc::__errno_location() = 0;
        let current = libc::getpriority(libc::PRIO_PROCESS, tid);
        if *libc::__errno_location() == 0 && current >= nice {
            return;
        }
        libc::setpriority(libc::PRIO_PROCESS, tid, nice);
    }
}

/// Porting gap: background priority is not set outside Linux glibc yet (Windows needs
/// `SetThreadPriority`, macOS a QoS class).
#[cfg(not(all(target_os = "linux", target_env = "gnu")))]
pub(crate) fn lower_current_thread(_nice: i32) {}

/// The nice value of the calling thread.
#[cfg(all(test, target_os = "linux", target_env = "gnu"))]
pub(crate) fn current_thread_nice() -> i32 {
    // SAFETY: as above.
    unsafe { libc::getpriority(libc::PRIO_PROCESS, libc::gettid() as libc::id_t) }
}

#[cfg(all(test, target_os = "linux", target_env = "gnu"))]
mod tests {
    use super::*;

    #[test]
    fn lowers_only_the_calling_thread_and_what_it_starts() {
        let before = current_thread_nice();
        let (lowered, child) = std::thread::spawn(|| {
            lower_current_thread(THUMBNAIL_NICE);
            let lowered = current_thread_nice();
            let child = std::thread::spawn(current_thread_nice)
                .join()
                .expect("child");
            (lowered, child)
        })
        .join()
        .expect("thread");
        assert_eq!(lowered, THUMBNAIL_NICE.max(before));
        assert_eq!(child, lowered);
        assert_eq!(
            current_thread_nice(),
            before,
            "the caller's own thread is untouched"
        );
    }

    #[test]
    fn never_raises_priority_back() {
        let nice = std::thread::spawn(|| {
            lower_current_thread(SEARCH_NICE);
            lower_current_thread(THUMBNAIL_NICE);
            current_thread_nice()
        })
        .join()
        .expect("thread");
        assert!(nice >= SEARCH_NICE, "{nice}");
    }
}
