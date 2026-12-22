//! Tauri IPC adapters. Validation, operations, receipts and undo live in `gallery-core`; these
//! modules only translate between the webview and that crate.

pub mod app_icon;
pub mod browse;
pub mod clipboard;
pub mod cloud;
pub mod color;
pub mod common;
pub mod files;
pub mod folders;
pub mod media;
pub mod search;
pub mod system;
