use std::io;

/// Stable error categories exposed to the frontend.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ErrorCode {
    InvalidPath,
    NotFound,
    PermissionDenied,
    UnsupportedFormat,
    CorruptImage,
    DecodeFailed,
    EncodeFailed,
    MetadataFailed,
    TrashFailed,
    RestoreFailed,
    SaveFailed,
    MoveFailed,
    Cancelled,
    InvalidEdit,
    /// Photo search cannot run: no model installed, or no searchable folder.
    SearchUnavailable,
    InvalidQuery,
    Internal,
}

impl ErrorCode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::InvalidPath => "invalidPath",
            Self::NotFound => "notFound",
            Self::PermissionDenied => "permissionDenied",
            Self::UnsupportedFormat => "unsupportedFormat",
            Self::CorruptImage => "corruptImage",
            Self::DecodeFailed => "decodeFailed",
            Self::EncodeFailed => "encodeFailed",
            Self::MetadataFailed => "metadataFailed",
            Self::TrashFailed => "trashFailed",
            Self::RestoreFailed => "restoreFailed",
            Self::SaveFailed => "saveFailed",
            Self::MoveFailed => "moveFailed",
            Self::Cancelled => "cancelled",
            Self::InvalidEdit => "invalidEdit",
            Self::SearchUnavailable => "searchUnavailable",
            Self::InvalidQuery => "invalidQuery",
            Self::Internal => "internal",
        }
    }
}

#[derive(Debug, thiserror::Error)]
pub enum CoreError {
    #[error("invalid path: {0}")]
    InvalidPath(String),
    #[error("not found: {0}")]
    NotFound(String),
    #[error("permission denied: {0}")]
    PermissionDenied(String),
    #[error("unsupported format: {0}")]
    UnsupportedFormat(String),
    #[error("corrupt image: {0}")]
    CorruptImage(String),
    #[error("decode failed: {0}")]
    DecodeFailed(String),
    #[error("encode failed: {0}")]
    EncodeFailed(String),
    #[error("metadata failed: {0}")]
    MetadataFailed(String),
    #[error("trash failed: {0}")]
    TrashFailed(String),
    #[error("restore failed: {0}")]
    RestoreFailed(String),
    #[error("save failed: {0}")]
    SaveFailed(String),
    #[error("move failed: {0}")]
    MoveFailed(String),
    #[error("invalid edit: {0}")]
    InvalidEdit(String),
    #[error("search unavailable: {0}")]
    SearchUnavailable(String),
    #[error("invalid query: {0}")]
    InvalidQuery(String),
    #[error("cancelled")]
    Cancelled,
    #[error("internal error: {0}")]
    Internal(String),
    #[error("io error: {0}")]
    Io(#[from] io::Error),
}

impl CoreError {
    pub fn code(&self) -> ErrorCode {
        match self {
            Self::InvalidPath(_) => ErrorCode::InvalidPath,
            Self::NotFound(_) => ErrorCode::NotFound,
            Self::PermissionDenied(_) => ErrorCode::PermissionDenied,
            Self::UnsupportedFormat(_) => ErrorCode::UnsupportedFormat,
            Self::CorruptImage(_) => ErrorCode::CorruptImage,
            Self::DecodeFailed(_) => ErrorCode::DecodeFailed,
            Self::EncodeFailed(_) => ErrorCode::EncodeFailed,
            Self::MetadataFailed(_) => ErrorCode::MetadataFailed,
            Self::TrashFailed(_) => ErrorCode::TrashFailed,
            Self::RestoreFailed(_) => ErrorCode::RestoreFailed,
            Self::SaveFailed(_) => ErrorCode::SaveFailed,
            Self::MoveFailed(_) => ErrorCode::MoveFailed,
            Self::InvalidEdit(_) => ErrorCode::InvalidEdit,
            Self::SearchUnavailable(_) => ErrorCode::SearchUnavailable,
            Self::InvalidQuery(_) => ErrorCode::InvalidQuery,
            Self::Cancelled => ErrorCode::Cancelled,
            Self::Internal(_) => ErrorCode::Internal,
            Self::Io(error) => match error.kind() {
                io::ErrorKind::NotFound => ErrorCode::NotFound,
                io::ErrorKind::PermissionDenied => ErrorCode::PermissionDenied,
                _ => ErrorCode::Internal,
            },
        }
    }

    /// Rebuild an error of the same category from a stored code and detail string.
    pub fn from_code(code: ErrorCode, message: String) -> Self {
        match code {
            ErrorCode::InvalidPath => Self::InvalidPath(message),
            ErrorCode::NotFound => Self::NotFound(message),
            ErrorCode::PermissionDenied => Self::PermissionDenied(message),
            ErrorCode::UnsupportedFormat => Self::UnsupportedFormat(message),
            ErrorCode::CorruptImage => Self::CorruptImage(message),
            ErrorCode::DecodeFailed => Self::DecodeFailed(message),
            ErrorCode::EncodeFailed => Self::EncodeFailed(message),
            ErrorCode::MetadataFailed => Self::MetadataFailed(message),
            ErrorCode::TrashFailed => Self::TrashFailed(message),
            ErrorCode::RestoreFailed => Self::RestoreFailed(message),
            ErrorCode::SaveFailed => Self::SaveFailed(message),
            ErrorCode::MoveFailed => Self::MoveFailed(message),
            ErrorCode::InvalidEdit => Self::InvalidEdit(message),
            ErrorCode::SearchUnavailable => Self::SearchUnavailable(message),
            ErrorCode::InvalidQuery => Self::InvalidQuery(message),
            ErrorCode::Cancelled => Self::Cancelled,
            ErrorCode::Internal => Self::Internal(message),
        }
    }

    /// A concise message that never includes a raw path.
    pub fn user_message(&self) -> String {
        match self {
            Self::InvalidPath(_) => "The selected location cannot be opened.".into(),
            Self::NotFound(_) => "This location no longer exists.".into(),
            Self::PermissionDenied(_) => {
                "Kova does not have permission to open this location.".into()
            }
            Self::UnsupportedFormat(_) => "This image format is not supported.".into(),
            Self::CorruptImage(_) => "This image appears to be damaged.".into(),
            Self::DecodeFailed(_) => "This image could not be decoded.".into(),
            Self::EncodeFailed(_) => "The image could not be saved.".into(),
            Self::MetadataFailed(_) => "Image details could not be read.".into(),
            Self::TrashFailed(_) => "The file could not be moved to Trash.".into(),
            // Restore and save messages are authored for the user (see trash.rs, save.rs).
            Self::RestoreFailed(message) if !message.is_empty() => message.clone(),
            Self::RestoreFailed(_) => "The file could not be restored.".into(),
            Self::SaveFailed(message) if !message.is_empty() => message.clone(),
            Self::SaveFailed(_) => "The changes could not be saved.".into(),
            // Authored for the user (relocate.rs).
            Self::MoveFailed(message) => message.clone(),
            Self::InvalidEdit(_) => "That edit cannot be applied to this image.".into(),
            // Authored for the user (retrieval/search.rs).
            Self::SearchUnavailable(message) | Self::InvalidQuery(message) => message.clone(),
            Self::Cancelled => "The operation was cancelled.".into(),
            Self::Internal(_) => "Something went wrong.".into(),
            Self::Io(error) => match error.kind() {
                io::ErrorKind::NotFound => "This location no longer exists.".into(),
                io::ErrorKind::PermissionDenied => {
                    "Kova does not have permission to open this location.".into()
                }
                _ => "The filesystem operation failed.".into(),
            },
        }
    }
}

pub type CoreResult<T> = Result<T, CoreError>;
