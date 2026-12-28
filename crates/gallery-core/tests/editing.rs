//! Editing and saving, through the public API. See `tests/common` for fixtures.

mod common;

use std::fs;

use common::*;
use gallery_core::{
    CropRect, EditState, ErrorCode, RecoveryLedger, SaveMode, SaveRequest, Stage, Transform,
    read_details, read_meta, rotate_images, save_edit, save_with_faults,
};
use image::GenericImageView;
use little_exif::exif_tag::ExifTag;
use little_exif::metadata::Metadata;
use little_exif::rational::uR64;

fn request<'a>(source: &'a std::path::Path, edit: EditState, mode: SaveMode) -> SaveRequest<'a> {
    SaveRequest {
        source,
        edit,
        mode,
        expected_modified_ms: None,
    }
}

fn rotate_cw() -> EditState {
    EditState::rotation_only(true)
}

fn pixel(path: &std::path::Path, x: u32, y: u32) -> [u8; 3] {
    decode(path).to_rgb8().get_pixel(x, y).0
}

// ---- save as copy -------------------------------------------------------------------------

#[test]
fn a_copy_is_written_next_to_the_source_which_stays_untouched() {
    let fixture = Fixture::new();
    let source = fixture.path("beach.png");
    write_png(&source, &quadrants(40, 20));
    let before = fs::read(&source).expect("source bytes");

    let outcome = save_edit(&request(&source, rotate_cw(), SaveMode::Copy)).expect("save");

    assert_eq!(outcome.path, fixture.path("beach-edited.png"));
    assert_eq!((outcome.width, outcome.height), (20, 40));
    assert_eq!(decode(&outcome.path).dimensions(), (20, 40));
    assert_eq!(
        fs::read(&source).expect("source"),
        before,
        "source is byte-identical"
    );
    assert!(outcome.original.is_none());
    assert_eq!(fixture.names(), vec!["beach-edited.png", "beach.png"]);
}

#[test]
fn copies_never_overwrite_an_existing_file() {
    let fixture = Fixture::new();
    let source = fixture.path("a.png");
    write_png(&source, &quadrants(8, 8));
    fs::write(fixture.path("a-edited.png"), b"precious one").expect("existing");
    fs::write(fixture.path("a-edited-2.png"), b"precious two").expect("existing");

    let outcome = save_edit(&request(&source, rotate_cw(), SaveMode::Copy)).expect("save");

    assert_eq!(outcome.path, fixture.path("a-edited-3.png"));
    assert_eq!(
        fs::read(fixture.path("a-edited.png")).expect("one"),
        b"precious one"
    );
    assert_eq!(
        fs::read(fixture.path("a-edited-2.png")).expect("two"),
        b"precious two"
    );
    assert!(fixture.temp_files().is_empty());
}

#[test]
fn a_crop_is_applied_in_the_rotated_space_with_defined_rounding() {
    let fixture = Fixture::new();
    let source = fixture.path("crop.png");
    write_png(&source, &quadrants(100, 50));

    // Rotate to 50 × 100, then keep the top half (50 × 50), which holds the red and green
    // quadrants of the original rotated: red ends up top-right, blue top-left.
    let edit = EditState {
        transform: Transform::ROTATE_CW,
        crop: Some(CropRect::new(0.0, 0.0, 1.0, 0.5).expect("crop")),
    };
    let outcome = save_edit(&request(&source, edit, SaveMode::Copy)).expect("save");

    assert_eq!((outcome.width, outcome.height), (50, 50));
    assert!(
        near(pixel(&outcome.path, 45, 5), [220, 20, 20], 2),
        "red is top-right"
    );
    assert!(
        near(pixel(&outcome.path, 5, 5), [20, 20, 220], 2),
        "blue is top-left"
    );
}

// ---- formats ------------------------------------------------------------------------------

#[test]
fn every_lossless_format_keeps_its_format_and_pixels_exactly() {
    let fixture = Fixture::new();
    for extension in ["png", "bmp", "tiff", "webp"] {
        let source = fixture.path(&format!("lossless.{extension}"));
        quadrants(30, 20).save(&source).expect("fixture");
        let expected = decode(&source).rotate90().to_rgb8();

        let outcome = save_edit(&request(&source, rotate_cw(), SaveMode::Copy)).expect(extension);

        assert_eq!(
            outcome.path.extension().and_then(|e| e.to_str()),
            Some(extension),
            "format preserved"
        );
        assert_eq!(
            decode(&outcome.path).to_rgb8(),
            expected,
            "{extension} pixels"
        );
    }
}

#[test]
fn png_transparency_survives() {
    let fixture = Fixture::new();
    let source = fixture.path("sticker.png");
    alpha_png(&source, 16, 12);
    let expected = decode(&source).rotate90().to_rgba8();

    let outcome = save_edit(&request(&source, rotate_cw(), SaveMode::Copy)).expect("save");

    assert!(decode(&outcome.path).color().has_alpha());
    assert_eq!(decode(&outcome.path).to_rgba8(), expected);
}

#[test]
fn four_rotations_through_real_saves_return_identical_pixels() {
    let fixture = Fixture::new();
    let source = fixture.path("round.png");
    write_png(&source, &quadrants(24, 14));
    let original = decode(&source).to_rgb8();

    for _ in 0..4 {
        save_edit(&request(&source, rotate_cw(), SaveMode::Replace)).expect("rotate");
    }

    assert_eq!(decode(&source).to_rgb8(), original);
}

#[test]
fn gifs_symlinks_folders_and_corrupt_files_are_refused_cleanly() {
    let fixture = Fixture::new();
    let gif = fixture.path("anim.gif");
    image::RgbImage::from_pixel(4, 4, image::Rgb([1, 2, 3]))
        .save(&gif)
        .expect("gif");
    let real = fixture.path("real.png");
    write_png(&real, &quadrants(8, 8));
    let link = fixture.path("link.png");
    std::os::unix::fs::symlink(&real, &link).expect("symlink");
    let folder = fixture.path("folder.png");
    fs::create_dir(&folder).expect("dir");
    let corrupt = fixture.path("broken.jpg");
    fs::write(&corrupt, b"not an image").expect("corrupt");
    let before = fixture.names();

    let code = |path: &std::path::Path| {
        save_edit(&request(path, rotate_cw(), SaveMode::Copy))
            .expect_err("refused")
            .code()
    };

    assert_eq!(code(&gif), ErrorCode::UnsupportedFormat);
    assert_eq!(code(&link), ErrorCode::InvalidPath);
    assert_eq!(code(&folder), ErrorCode::InvalidPath);
    assert!(matches!(
        code(&corrupt),
        ErrorCode::CorruptImage | ErrorCode::DecodeFailed
    ));
    assert_eq!(
        fixture.names(),
        before,
        "nothing created, nothing left behind"
    );
}

#[cfg(feature = "video")]
#[test]
fn videos_are_refused_by_save_and_rotate() {
    let fixture = Fixture::new();
    let clip = fixture.path("clip.mp4");
    fs::write(&clip, b"").expect("clip");
    let before = fixture.names();

    for mode in [SaveMode::Copy, SaveMode::Replace] {
        let error = save_edit(&request(&clip, rotate_cw(), mode)).expect_err("refused");
        assert_eq!(error.code(), ErrorCode::UnsupportedFormat);
        assert!(error.to_string().contains("videos can't be edited"));
    }

    let results = rotate_images(std::slice::from_ref(&clip), true, |_, _| {});
    assert_eq!(results.len(), 1);
    assert_eq!(
        results[0].1.as_ref().expect_err("refused").code(),
        ErrorCode::UnsupportedFormat
    );
    assert_eq!(fixture.names(), before);
    assert!(read_meta(&clip).is_err(), "video metadata is T3's job");
}

#[test]
fn an_edit_that_changes_nothing_is_refused() {
    let fixture = Fixture::new();
    let source = fixture.path("same.png");
    write_png(&source, &quadrants(8, 8));
    let full_crop = EditState {
        transform: Transform::IDENTITY,
        crop: Some(CropRect::new(0.0, 0.0, 1.0, 1.0).expect("full")),
    };

    for edit in [EditState::default(), full_crop] {
        let error = save_edit(&request(&source, edit, SaveMode::Replace)).expect_err("no-op");
        assert_eq!(error.code(), ErrorCode::InvalidEdit);
    }
    assert_eq!(fixture.names(), vec!["same.png"]);
    assert!(
        trashed_from(&fixture.root()).is_empty(),
        "the original was not trashed"
    );
}

#[test]
fn saving_is_refused_when_the_file_changed_since_editing_began() {
    let fixture = Fixture::new();
    let source = fixture.path("moving.png");
    write_png(&source, &quadrants(8, 8));
    let stale = read_meta(&source).expect("meta");
    let _ = stale;
    let mut stale_request = request(&source, rotate_cw(), SaveMode::Replace);
    stale_request.expected_modified_ms = Some(1);
    let before = fs::read(&source).expect("bytes");

    let error = save_edit(&stale_request).expect_err("stale");

    assert_eq!(error.code(), ErrorCode::SaveFailed);
    assert!(error.user_message().contains("changed on disk"));
    assert_eq!(fs::read(&source).expect("untouched"), before);
    assert!(fixture.temp_files().is_empty());
    assert!(trashed_from(&fixture.root()).is_empty());
}

// ---- replace and undo ---------------------------------------------------------------------

#[test]
fn replace_swaps_in_the_edit_and_undo_brings_the_original_back() {
    let fixture = Fixture::new();
    let source = fixture.path("swap.png");
    write_png(&source, &quadrants(40, 20));
    let original_bytes = fs::read(&source).expect("bytes");

    let outcome = save_edit(&request(&source, rotate_cw(), SaveMode::Replace)).expect("replace");

    assert_eq!(outcome.path, source);
    assert_eq!(
        decode(&source).dimensions(),
        (20, 40),
        "the edit is in place"
    );
    assert_eq!(
        trashed_from(&fixture.root()),
        vec![source.clone()],
        "original is in the Trash"
    );
    assert!(fixture.temp_files().is_empty());

    let ledger = RecoveryLedger::new();
    let token = ledger.record_replace(
        outcome.path.clone(),
        outcome.original.clone().expect("receipt"),
    );
    assert_eq!(ledger.undo(&token).expect("undo"), source);

    assert_eq!(fs::read(&source).expect("restored"), original_bytes);
    assert!(!ledger.contains(&token), "a token is single-use");
}

#[test]
fn replace_keeps_the_original_file_permissions() {
    use std::os::unix::fs::PermissionsExt;
    let fixture = Fixture::new();
    let source = fixture.path("perm.png");
    write_png(&source, &quadrants(8, 8));
    fs::set_permissions(&source, fs::Permissions::from_mode(0o640)).expect("chmod");

    save_edit(&request(&source, rotate_cw(), SaveMode::Replace)).expect("replace");

    let mode = fs::metadata(&source).expect("meta").permissions().mode() & 0o777;
    assert_eq!(mode, 0o640);
}

// ---- metadata -----------------------------------------------------------------------------

fn jpeg_with_camera_exif(path: &std::path::Path, orientation: u16, icc: Option<&[u8]>) {
    write_jpeg(path, &quadrants(40, 20), icc);
    let mut metadata = Metadata::new();
    metadata.set_tag(ExifTag::Orientation(vec![orientation]));
    metadata.set_tag(ExifTag::Make("Fujifilm".into()));
    metadata.set_tag(ExifTag::Model("X-T5".into()));
    metadata.set_tag(ExifTag::LensModel("XF35mmF1.4 R".into()));
    metadata.set_tag(ExifTag::DateTimeOriginal("2023:07:04 12:30:00".into()));
    metadata.set_tag(ExifTag::ISO(vec![400]));
    metadata.set_tag(ExifTag::FNumber(vec![uR64 {
        nominator: 14,
        denominator: 10,
    }]));
    metadata.write_to_file(path).expect("write exif");
}

#[test]
fn orientation_is_baked_into_the_pixels_and_the_exif_flag_reset_to_one() {
    let fixture = Fixture::new();
    let source = fixture.path("rotated.jpg");
    // Stored 40 × 20 with orientation 6, so it is displayed 20 × 40 with the red quadrant top-right.
    jpeg_with_camera_exif(&source, 6, None);
    assert_eq!(read_meta(&source).expect("meta").orientation, 6);

    // Rotate clockwise once more from the *displayed* state: now 40 × 20, red at bottom-right.
    let outcome = save_edit(&request(&source, rotate_cw(), SaveMode::Copy)).expect("save");

    assert_eq!((outcome.width, outcome.height), (40, 20));
    assert_eq!(
        read_meta(&outcome.path).expect("meta").orientation,
        1,
        "no stale rotation"
    );
    assert_eq!(decode(&outcome.path).dimensions(), (40, 20));
    // Stored TL red, TR green, BL blue, BR yellow. EXIF 6 then one more clockwise turn is a
    // half turn overall, so every quadrant ends diagonally opposite where it was stored.
    assert!(
        near(pixel(&outcome.path, 35, 15), [220, 20, 20], 40),
        "red is bottom-right"
    );
    assert!(
        near(pixel(&outcome.path, 5, 15), [20, 200, 20], 40),
        "green is bottom-left"
    );
    assert!(
        near(pixel(&outcome.path, 35, 5), [20, 20, 220], 40),
        "blue is top-right"
    );
    assert!(
        near(pixel(&outcome.path, 5, 5), [230, 230, 20], 40),
        "yellow is top-left"
    );
}

#[test]
fn camera_details_and_date_taken_carry_over() {
    let fixture = Fixture::new();
    let source = fixture.path("camera.jpg");
    jpeg_with_camera_exif(&source, 1, None);
    let before = read_meta(&source).expect("meta");

    let outcome = save_edit(&request(&source, rotate_cw(), SaveMode::Copy)).expect("save");
    let after = read_meta(&outcome.path).expect("meta");
    let details = read_details(&outcome.path).expect("details");

    assert!(
        outcome.warnings.is_empty(),
        "nothing was lost: {:?}",
        outcome.warnings
    );
    assert_eq!(after.date_taken_ms, before.date_taken_ms);
    assert!(after.date_taken_ms.is_some());
    assert_eq!(details.make.as_deref(), Some("Fujifilm"));
    assert_eq!(details.model.as_deref(), Some("X-T5"));
    assert_eq!(details.lens.as_deref(), Some("XF35mmF1.4 R"));
    assert_eq!(details.iso, Some(400));
    assert_eq!(details.aperture, Some(1.4));
    // The saved file's own dimensions are what the metadata reports.
    assert_eq!((after.width, after.height), (20, 40));
}

#[test]
fn the_icc_profile_is_preserved_in_jpeg_and_png() {
    let fixture = Fixture::new();
    let profile: &[u8] = b"FAKE-ICC-PROFILE-0123456789-FAKE-ICC-PROFILE";

    let jpeg = fixture.path("tagged.jpg");
    write_jpeg(&jpeg, &quadrants(24, 16), Some(profile));
    let png = fixture.path("tagged.png");
    {
        use image::ImageEncoder;
        let image = quadrants(24, 16);
        let mut bytes = Vec::new();
        let mut encoder = image::codecs::png::PngEncoder::new(&mut bytes);
        encoder.set_icc_profile(profile.to_vec()).expect("icc");
        encoder
            .write_image(image.as_raw(), 24, 16, image::ExtendedColorType::Rgb8)
            .expect("png");
        fs::write(&png, bytes).expect("write");
    }

    for source in [&jpeg, &png] {
        let outcome = save_edit(&request(source, rotate_cw(), SaveMode::Copy)).expect("save");
        let reader = image::ImageReader::open(&outcome.path)
            .expect("open")
            .with_guessed_format()
            .expect("format");
        let mut decoder = reader.into_decoder().expect("decoder");
        use image::ImageDecoder;
        assert_eq!(
            decoder.icc_profile().expect("icc read").as_deref(),
            Some(profile),
            "{}",
            outcome.path.display()
        );
    }
}

#[test]
fn xmp_is_preserved_in_jpeg() {
    let fixture = Fixture::new();
    let source = fixture.path("xmp.jpg");
    write_jpeg(&source, &quadrants(24, 16), None);
    let packet = b"http://ns.adobe.com/xap/1.0/\0<x:xmpmeta><rdf:Description dc:title='Lisbon'/></x:xmpmeta>";
    let with_xmp =
        gallery_core::encode::insert_jpeg_xmp(&fs::read(&source).expect("bytes"), packet)
            .expect("insert");
    fs::write(&source, with_xmp).expect("write");

    let outcome = save_edit(&request(&source, rotate_cw(), SaveMode::Copy)).expect("save");

    let saved = fs::read(&outcome.path).expect("saved");
    assert_eq!(
        gallery_core::encode::read_jpeg_xmp(&saved).as_deref(),
        Some(&packet[..])
    );
    assert!(outcome.warnings.is_empty(), "{:?}", outcome.warnings);
}

#[test]
fn xmp_helpers_handle_edge_cases() {
    use gallery_core::encode::{insert_jpeg_xmp, read_jpeg_xmp};
    let fixture = Fixture::new();
    let path = fixture.path("plain.jpg");
    write_jpeg(&path, &quadrants(16, 16), None);
    let bytes = fs::read(&path).expect("bytes");

    assert_eq!(read_jpeg_xmp(&bytes), None, "no XMP in a plain JPEG");
    assert_eq!(insert_jpeg_xmp(b"not a jpeg", b"x"), None);
    assert_eq!(
        insert_jpeg_xmp(&bytes, &vec![0u8; 70_000]),
        None,
        "must fit one segment"
    );

    let inserted = insert_jpeg_xmp(&bytes, b"http://ns.adobe.com/xap/1.0/\0<x/>").expect("insert");
    assert!(
        image::load_from_memory(&inserted).is_ok(),
        "still a valid JPEG"
    );
}

#[test]
fn a_photo_without_any_metadata_stays_that_way() {
    let fixture = Fixture::new();
    let source = fixture.path("bare.jpg");
    write_jpeg(&source, &quadrants(24, 16), None);

    let outcome = save_edit(&request(&source, rotate_cw(), SaveMode::Copy)).expect("save");

    assert!(outcome.warnings.is_empty());
    assert!(read_details(&outcome.path).expect("details").is_empty());
}

// ---- failure injection --------------------------------------------------------------------

fn assert_untouched(fixture: &Fixture, source: &std::path::Path, original: &[u8]) {
    assert_eq!(
        fs::read(source).expect("original still there"),
        original,
        "original intact"
    );
    assert!(
        fixture.temp_files().is_empty(),
        "no leftover temp files: {:?}",
        fixture.names()
    );
    assert_eq!(
        fixture.names().len(),
        1,
        "nothing but the original remains: {:?}",
        fixture.names()
    );
}

#[test]
fn a_failure_before_anything_visible_changes_leaves_the_original_and_no_temp_file() {
    for mode in [SaveMode::Copy, SaveMode::Replace] {
        for stage in [Stage::Encoded, Stage::Validated] {
            let fixture = Fixture::new();
            let source = fixture.path("safe.png");
            write_png(&source, &quadrants(20, 20));
            let original = fs::read(&source).expect("bytes");

            let error = save_with_faults(&request(&source, rotate_cw(), mode), &FailAt(stage))
                .expect_err("injected");

            assert_eq!(error.code(), ErrorCode::Internal, "{mode:?} {stage:?}");
            assert_untouched(&fixture, &source, &original);
            assert!(
                trashed_from(&fixture.root()).is_empty(),
                "{mode:?} {stage:?}: not trashed"
            );
        }
    }
}

#[test]
fn a_failed_copy_at_the_last_step_creates_no_copy_and_no_temp_file() {
    let fixture = Fixture::new();
    let source = fixture.path("copy-fail.png");
    write_png(&source, &quadrants(20, 20));
    let original = fs::read(&source).expect("bytes");

    save_with_faults(
        &request(&source, rotate_cw(), SaveMode::Copy),
        &FailAt(Stage::Finalizing),
    )
    .expect_err("injected");

    assert_untouched(&fixture, &source, &original);
}

#[test]
fn a_failed_replace_after_the_original_was_trashed_restores_it() {
    for stage in [Stage::OriginalTrashed, Stage::Finalizing] {
        let fixture = Fixture::new();
        let source = fixture.path("restored.png");
        write_png(&source, &quadrants(20, 20));
        let original = fs::read(&source).expect("bytes");

        let error = save_with_faults(
            &request(&source, rotate_cw(), SaveMode::Replace),
            &FailAt(stage),
        )
        .expect_err("injected");

        assert_eq!(error.code(), ErrorCode::SaveFailed, "{stage:?}");
        assert!(
            error.user_message().contains("unchanged"),
            "{}",
            error.user_message()
        );
        assert_untouched(&fixture, &source, &original);
        assert!(
            trashed_from(&fixture.root()).is_empty(),
            "{stage:?}: the restore took it back out of the Trash"
        );
    }
}

/// Fails after the original is trashed *and* occupies the original path, so the rollback itself
/// cannot restore. The user must be told where the original is, and it must really be there.
struct SabotageRestore {
    path: std::path::PathBuf,
}

impl gallery_core::Faults for SabotageRestore {
    fn at(&self, stage: Stage) -> std::io::Result<()> {
        if stage == Stage::OriginalTrashed {
            fs::write(&self.path, b"someone else's file")?;
            return Err(std::io::Error::other("injected"));
        }
        Ok(())
    }
}

#[test]
fn if_the_rollback_cannot_restore_the_user_is_told_and_the_original_is_in_the_trash() {
    let fixture = Fixture::new();
    let source = fixture.path("stuck.png");
    write_png(&source, &quadrants(20, 20));

    let error = save_with_faults(
        &request(&source, rotate_cw(), SaveMode::Replace),
        &SabotageRestore {
            path: source.clone(),
        },
    )
    .expect_err("injected");

    assert_eq!(error.code(), ErrorCode::SaveFailed);
    assert!(
        error.user_message().contains("in the Trash"),
        "{}",
        error.user_message()
    );
    assert_eq!(
        trashed_from(&fixture.root()),
        vec![source.clone()],
        "recoverable from the Trash"
    );
    assert_eq!(
        fs::read(&source).expect("other file"),
        b"someone else's file",
        "never overwritten"
    );
    assert!(fixture.temp_files().is_empty());
}

// ---- ledger -------------------------------------------------------------------------------

#[test]
fn the_ledger_only_honours_tokens_it_issued_and_only_once() {
    let fixture = Fixture::new();
    let source = fixture.path("ledger.png");
    write_png(&source, &quadrants(8, 8));
    let receipt = gallery_core::trash_image(&source).expect("trash");
    let ledger = RecoveryLedger::new();

    // A made-up token, or a real receipt's id pretending to be one, does nothing.
    for forged in ["", "0", "deadbeef", receipt.trash_id.as_str()] {
        let error = ledger.undo(forged).expect_err("forged token");
        assert_eq!(error.code(), ErrorCode::RestoreFailed);
    }
    assert!(!source.exists(), "nothing was restored by a forged token");

    let token = ledger.record_trash(receipt);
    assert!(ledger.contains(&token));
    ledger.undo(&token).expect("real token");
    assert!(source.exists());
    assert!(ledger.undo(&token).is_err(), "used tokens are gone");
}

#[test]
fn a_failed_undo_keeps_the_token_so_it_can_be_retried() {
    let fixture = Fixture::new();
    let source = fixture.path("retry.png");
    write_png(&source, &quadrants(8, 8));
    let ledger = RecoveryLedger::new();
    let token = ledger.record_trash(gallery_core::trash_image(&source).expect("trash"));

    fs::write(&source, b"in the way").expect("collision");
    let error = ledger.undo(&token).expect_err("collision");
    assert!(
        error.user_message().contains("same name"),
        "{}",
        error.user_message()
    );
    assert!(ledger.contains(&token));

    fs::remove_file(&source).expect("clear");
    ledger.undo(&token).expect("retry succeeds");
}

#[test]
fn undo_explains_when_the_original_folder_is_gone() {
    let fixture = Fixture::new();
    let folder = fixture.path("album");
    fs::create_dir(&folder).expect("dir");
    let source = folder.join("pic.png");
    write_png(&source, &quadrants(8, 8));
    let ledger = RecoveryLedger::new();
    let token = ledger.record_trash(gallery_core::trash_image(&source).expect("trash"));
    fs::remove_dir(&folder).expect("remove folder");

    let error = ledger.undo(&token).expect_err("no folder");

    assert!(
        error.user_message().contains("folder no longer exists"),
        "{}",
        error.user_message()
    );
}

// ---- batch rotate -------------------------------------------------------------------------

#[test]
fn batch_rotate_reports_each_file_and_keeps_going_after_a_failure() {
    let fixture = Fixture::new();
    let a = fixture.path("a.png");
    let c = fixture.path("c.png");
    write_png(&a, &quadrants(30, 10));
    write_png(&c, &quadrants(30, 10));
    let missing = fixture.path("b-missing.png");

    let mut progress = Vec::new();
    let results = rotate_images(
        &[a.clone(), missing.clone(), c.clone()],
        true,
        |done, total| {
            progress.push((done, total));
        },
    );

    assert_eq!(progress, vec![(1, 3), (2, 3), (3, 3)]);
    assert!(results[0].1.is_ok() && results[2].1.is_ok());
    assert_eq!(
        results[1].1.as_ref().expect_err("missing").code(),
        ErrorCode::NotFound
    );
    assert_eq!(decode(&a).dimensions(), (10, 30));
    assert_eq!(decode(&c).dimensions(), (10, 30));
    assert_eq!(
        trashed_from(&fixture.root()).len(),
        2,
        "both originals are recoverable"
    );
}

#[test]
fn rotating_counter_clockwise_undoes_rotating_clockwise() {
    let fixture = Fixture::new();
    let source = fixture.path("pair.png");
    write_png(&source, &quadrants(30, 10));
    let original = decode(&source).to_rgb8();

    rotate_images(std::slice::from_ref(&source), true, |_, _| {});
    rotate_images(std::slice::from_ref(&source), false, |_, _| {});

    assert_eq!(decode(&source).to_rgb8(), original);
}
