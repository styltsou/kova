//! Helpers shared by the IPC command modules.

use crate::dto::ApiError;

pub type ApiResult<T> = Result<T, ApiError>;

pub fn internal(message: &str) -> ApiError {
    ApiError {
        code: "internal".into(),
        message: message.into(),
    }
}
