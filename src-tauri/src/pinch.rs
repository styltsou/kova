//! WebKitGTK consumes touchpad pinch natively, without sending DOM wheel events.
//! Intercept it before the widget's default handler and route it through our existing zoom UI.

use std::cell::Cell;

use gtk::{gdk, glib::Propagation, prelude::*};

pub fn install(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    let handle = window.clone();
    window.with_webview(move |webview| {
        let previous = Cell::new(1.0);
        webview.inner().connect_event(move |_, event| {
            let Some(pinch) = event.downcast_ref::<gdk::EventTouchpadPinch>() else {
                return Propagation::Proceed;
            };
            // gtk-rs 0.19's is_phase() incorrectly exposes this enum as a bool.
            let raw: &gdk::ffi::GdkEventTouchpadPinch = pinch.as_ref();
            match i32::from(raw.phase) {
                gdk::ffi::GDK_TOUCHPAD_GESTURE_PHASE_BEGIN => previous.set(1.0),
                gdk::ffi::GDK_TOUCHPAD_GESTURE_PHASE_UPDATE => {
                    let scale = pinch.scale();
                    if let Some(delta) = wheel_delta(previous.get(), scale) {
                        previous.set(scale);
                        let (x, y) = pinch.position();
                        if x.is_finite() && y.is_finite() {
                            // Coordinates and scale are native numbers only. Dispatch at the
                            // pointer so grid/viewer listeners retain their normal ownership.
                            let script = format!(
                                "document.elementFromPoint({x},{y})?.dispatchEvent(new WheelEvent('wheel',{{ctrlKey:true,deltaY:{delta},clientX:{x},clientY:{y},bubbles:true,cancelable:true}}));"
                            );
                            if let Err(error) = handle.eval(&script) {
                                eprintln!("Could not route touchpad pinch: {error}");
                            }
                        }
                    }
                }
                _ => previous.set(1.0),
            }
            // Returning Stop prevents WebKit's page magnification, including outside the grid.
            Propagation::Stop
        });
    })
}

fn wheel_delta(previous: f64, scale: f64) -> Option<f64> {
    if !previous.is_finite() || !scale.is_finite() || previous <= 0.0 || scale <= 0.0 {
        return None;
    }
    // Inverse of GalleryView's exp(-deltaY * 0.002). GDK scale is cumulative,
    // so forward only the change since the preceding update.
    Some(-(scale.ln() - previous.ln()) / 0.002)
}

#[cfg(test)]
mod tests {
    use super::wheel_delta;

    #[test]
    fn cumulative_pinch_updates_produce_the_requested_grid_scale() {
        let scales = [1.0, 1.1, 1.4, 1.2, 0.8];
        let mut size = 200.0;
        for pair in scales.windows(2) {
            size *= (-wheel_delta(pair[0], pair[1]).unwrap() * 0.002).exp();
        }
        assert!((size - 160.0).abs() < 1e-9);
    }

    #[test]
    fn invalid_scales_are_not_forwarded_to_javascript() {
        for scale in [0.0, -1.0, f64::NAN, f64::INFINITY] {
            assert!(wheel_delta(1.0, scale).is_none());
            assert!(wheel_delta(scale, 1.0).is_none());
        }
    }
}
