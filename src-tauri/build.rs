use std::env;
use std::path::PathBuf;

fn main() {
    if env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("linux") {
        build_udmabuf_shim();
    }
    tauri_build::build()
}

/// Compiles `native/udmabuf_off.c` into a shared library, which `src/webkit_env.rs` embeds.
fn build_udmabuf_shim() {
    const SOURCE: &str = "native/udmabuf_off.c";
    println!("cargo:rerun-if-changed={SOURCE}");
    let output = PathBuf::from(env::var_os("OUT_DIR").expect("cargo sets OUT_DIR"))
        .join("kova_udmabuf_off.so");
    let status = cc::Build::new()
        .get_compiler()
        .to_command()
        .args(["-shared", "-fPIC", "-O2", "-Wall", "-Wextra", "-s", "-o"])
        .arg(&output)
        .args([SOURCE, "-ldl"])
        .status()
        .expect("could not run the C compiler");
    assert!(status.success(), "could not build {SOURCE}");
}
