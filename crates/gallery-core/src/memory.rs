//! Keeps Kova's memory close to what it is actually using.
//!
//! Thumbnails need large, short-lived buffers: decoded photos, video frames, decoder state.
//! Left to its defaults, glibc learns to keep blocks of that size for later, in a separate pool
//! per thread, so after a folder of videos most of what the process held was free memory.
//! Both functions do nothing with other C libraries.

/// Blocks at least this big get pages of their own, returned the moment they are freed.
#[cfg(all(target_os = "linux", target_env = "gnu"))]
const MMAP_THRESHOLD_BYTES: libc::c_int = 4 * 1024 * 1024;

/// Fixes the size from which a block is returned to the system as soon as it is freed. Call once
/// at startup. A threshold the user set through the environment is left alone.
pub fn tune_allocator() {
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    {
        let chosen_by_user = std::env::var_os("MALLOC_MMAP_THRESHOLD_").is_some()
            || std::env::var("GLIBC_TUNABLES")
                .is_ok_and(|tunables| tunables.contains("glibc.malloc.mmap_threshold"));
        if !chosen_by_user {
            // SAFETY: mallopt only changes allocator settings and takes no pointers. A refusal
            // (return value 0) leaves the default, which is merely heavier.
            unsafe { libc::mallopt(libc::M_MMAP_THRESHOLD, MMAP_THRESHOLD_BYTES) };
        }
    }
}

/// Hands memory that has been freed, but is still held by the allocator, back to the system.
/// Not free, so it is for quiet moments.
pub(crate) fn release_free_memory() {
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    // SAFETY: malloc_trim locks the allocator's own structures and takes no pointers.
    unsafe {
        libc::malloc_trim(0);
    }
}
