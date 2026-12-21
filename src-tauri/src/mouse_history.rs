//! Route the GTK mouse side buttons before WebKitGTK loses their button IDs.

use gtk::{gdk, glib::Propagation, prelude::*};

pub fn install(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    let handle = window.clone();
    window.with_webview(move |webview| {
        let widget = webview.inner();
        widget.add_events(gdk::EventMask::BUTTON_PRESS_MASK | gdk::EventMask::BUTTON_RELEASE_MASK);
        widget.connect_event(move |_, event| {
            let Some(button) = event.downcast_ref::<gdk::EventButton>() else {
                return Propagation::Proceed;
            };
            let dom_button = match button.button() {
                8 => 3,
                9 => 4,
                _ => return Propagation::Proceed,
            };
            if event.event_type() == gdk::EventType::ButtonRelease {
                let script = format!(
                    "window.dispatchEvent(new MouseEvent('auxclick', {{button: {dom_button}, cancelable: true}}));"
                );
                if let Err(error) = handle.eval(&script) {
                    eprintln!("Could not route mouse history button: {error}");
                }
            }
            Propagation::Stop
        });
    })
}
