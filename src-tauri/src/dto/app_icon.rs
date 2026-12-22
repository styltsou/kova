use serde::Serialize;

use crate::app_icon::Status;

/// The app icon setting as the frontend sees it (`src/types/app-icon.ts`).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppIconStatusDto {
    /// The picked icon: `light`, `dark`, `accent-light` or `accent-dark`.
    pub icon: &'static str,
    /// Where it shows: `launcher`, `window` or `none`.
    pub support: &'static str,
}

impl From<Status> for AppIconStatusDto {
    fn from(status: Status) -> Self {
        Self {
            icon: status.icon.as_str(),
            support: status.support.as_str(),
        }
    }
}
