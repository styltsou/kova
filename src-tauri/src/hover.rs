//! GTK sees pointer exits even when WebKitGTK leaves DOM hover state behind.

use gtk::{gdk, glib::Propagation, prelude::*};

pub fn install(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    let handle = window.clone();
    window.with_webview(move |webview| {
        let widget = webview.inner();
        widget.add_events(gdk::EventMask::LEAVE_NOTIFY_MASK);
        widget.connect_leave_notify_event(move |_, event| {
            // Entering a native child or a temporary pointer grab is not a window exit.
            if event.mode() == gdk::CrossingMode::Normal
                && event.detail() != gdk::NotifyType::Inferior
                && let Err(error) =
                    handle.eval("window.dispatchEvent(new Event('kova:window-pointer-left'));")
            {
                eprintln!("Could not reset window hover: {error}");
            }
            Propagation::Proceed
        });
    })
}
