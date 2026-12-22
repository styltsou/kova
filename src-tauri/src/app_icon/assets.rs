//! The icon images, embedded in the binary. Exported by `bun run icons:export` from the masters
//! in `assets/icon/variants/` (see `docs/proposals/app-icon-picker.md`, section 6).

use super::choice::Variant;

/// The PNG sizes each variant is exported at, which are also the Linux hicolor sizes.
pub const SIZES: [u32; 8] = [16, 24, 32, 48, 64, 128, 256, 512];

/// The size handed to the window as its icon. The window manager scales it down where needed.
pub const WINDOW_SIZE: u32 = 256;

macro_rules! variant_files {
    ($dir:literal) => {
        VariantFiles {
            pngs: [
                include_bytes!(concat!("../../../assets/icon/variants/", $dir, "/16.png")),
                include_bytes!(concat!("../../../assets/icon/variants/", $dir, "/24.png")),
                include_bytes!(concat!("../../../assets/icon/variants/", $dir, "/32.png")),
                include_bytes!(concat!("../../../assets/icon/variants/", $dir, "/48.png")),
                include_bytes!(concat!("../../../assets/icon/variants/", $dir, "/64.png")),
                include_bytes!(concat!("../../../assets/icon/variants/", $dir, "/128.png")),
                include_bytes!(concat!("../../../assets/icon/variants/", $dir, "/256.png")),
                include_bytes!(concat!("../../../assets/icon/variants/", $dir, "/512.png")),
            ],
            svg: include_bytes!(concat!("../../../assets/icon/variants/", $dir, "/kova.svg")),
        }
    };
}

struct VariantFiles {
    /// In the order of [`SIZES`].
    pngs: [&'static [u8]; 8],
    /// A 1024 × 1024 SVG wrapping the 512 px PNG, for the hicolor `scalable` slot.
    svg: &'static [u8],
}

const LIGHT: VariantFiles = variant_files!("light");
const DARK: VariantFiles = variant_files!("dark");
const ACCENT_LIGHT: VariantFiles = variant_files!("accent-light");
const ACCENT_DARK: VariantFiles = variant_files!("accent-dark");

fn files(variant: Variant) -> &'static VariantFiles {
    match variant {
        Variant::Light => &LIGHT,
        Variant::Dark => &DARK,
        Variant::AccentLight => &ACCENT_LIGHT,
        Variant::AccentDark => &ACCENT_DARK,
    }
}

/// The PNG of `variant` at `size`, if `size` is one of [`SIZES`].
pub fn png(variant: Variant, size: u32) -> Option<&'static [u8]> {
    let index = SIZES.iter().position(|&s| s == size)?;
    Some(files(variant).pngs[index])
}

/// The scalable SVG of `variant`. Only the Linux icon theme uses it.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn svg(variant: Variant) -> &'static [u8] {
    files(variant).svg
}

#[cfg(test)]
mod tests {
    use super::*;

    const PNG_SIGNATURE: &[u8] = b"\x89PNG\r\n\x1a\n";

    /// Width and height from the PNG header (IHDR follows the signature).
    fn dimensions(png: &[u8]) -> (u32, u32) {
        let read = |at: usize| u32::from_be_bytes(png[at..at + 4].try_into().unwrap());
        (read(16), read(20))
    }

    #[test]
    fn every_variant_has_every_size_at_its_stated_dimensions() {
        for variant in Variant::ALL {
            for size in SIZES {
                let bytes = png(variant, size).unwrap();
                assert!(bytes.starts_with(PNG_SIGNATURE), "{variant:?} {size}");
                assert_eq!(dimensions(bytes), (size, size), "{variant:?} {size}");
            }
            assert!(svg(variant).starts_with(b"<svg"));
        }
    }

    #[test]
    fn variants_are_different_images() {
        assert_ne!(png(Variant::Light, 64), png(Variant::Dark, 64));
        assert_ne!(png(Variant::AccentLight, 64), png(Variant::AccentDark, 64));
        assert_ne!(png(Variant::Light, 64), png(Variant::AccentLight, 64));
    }

    #[test]
    fn unknown_sizes_have_no_image() {
        assert_eq!(png(Variant::Light, 20), None);
    }

    #[test]
    fn the_default_variant_matches_the_installed_default_icon() {
        // install-local.sh installs assets/icon/<size>.png; going back to the default must write
        // the same art, so Kova's files and the script's never disagree.
        assert_eq!(
            png(Variant::Light, 256).unwrap(),
            include_bytes!("../../../assets/icon/256.png")
        );
    }
}
