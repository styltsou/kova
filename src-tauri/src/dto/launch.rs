use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchTargetDto {
    pub folder: String,
    pub file: Option<String>,
}

impl LaunchTargetDto {
    pub fn from_core(target: gallery_core::LaunchTarget) -> Option<Self> {
        Some(Self {
            folder: target.folder.to_str()?.to_string(),
            file: match target.file {
                Some(file) => Some(file.to_str()?.to_string()),
                None => None,
            },
        })
    }
}
