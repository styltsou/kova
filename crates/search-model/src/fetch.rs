//! The model download over HTTPS.
//!
//! Only ever given URLs built from Kova's compiled-in model list (gallery-core `models.rs`).
//! HTTPS only, including redirects (Hugging Face redirects large files to its CDN). A stalled
//! connection fails after a minute without data; the installer keeps what arrived and resumes.

use std::time::Duration;

use gallery_core::retrieval::{Fetcher, Response};
use gallery_core::{CoreError, CoreResult};

pub struct HttpsFetcher {
    agent: ureq::Agent,
}

impl Default for HttpsFetcher {
    fn default() -> Self {
        let config = ureq::Agent::config_builder()
            .https_only(true)
            .max_redirects(5)
            .http_status_as_error(false)
            .user_agent(concat!("Kova/", env!("CARGO_PKG_VERSION")))
            .timeout_connect(Some(Duration::from_secs(30)))
            .timeout_recv_response(Some(Duration::from_secs(60)))
            .timeout_per_read(Some(Duration::from_secs(60)))
            .build();
        Self {
            agent: ureq::Agent::new_with_config(config),
        }
    }
}

fn network(error: impl std::fmt::Display) -> CoreError {
    CoreError::Internal(format!("model download: {error}"))
}

/// The first byte of a `Content-Range: bytes <first>-<last>/<total>` header.
fn range_start(value: &str) -> Option<u64> {
    value
        .strip_prefix("bytes ")?
        .split('-')
        .next()?
        .trim()
        .parse()
        .ok()
}

impl Fetcher for HttpsFetcher {
    fn get(&self, url: &str, offset: u64) -> CoreResult<Response> {
        let mut request = self.agent.get(url);
        if offset > 0 {
            request = request.header("Range", format!("bytes={offset}-"));
        }
        let response = request.call().map_err(network)?;
        let status = response.status().as_u16();
        let header = |name: &str| {
            response
                .headers()
                .get(name)
                .and_then(|v| v.to_str().ok())
                .map(str::to_owned)
        };
        let length = header("content-length").and_then(|v| v.parse().ok());
        let resumed = match status {
            200 => false,
            206 => {
                if header("content-range").as_deref().and_then(range_start) != Some(offset) {
                    return Err(network("the server sent a different part of the file"));
                }
                true
            }
            other => return Err(network(format!("the server answered {other}"))),
        };
        if header("content-encoding").is_some_and(|e| e != "identity") {
            return Err(network("the server compressed the file"));
        }
        Ok(Response {
            resumed,
            length,
            body: Box::new(response.into_body().into_reader()),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn content_range_start_is_parsed() {
        assert_eq!(range_start("bytes 100-199/200"), Some(100));
        assert_eq!(range_start("bytes 0-0/1"), Some(0));
        assert_eq!(range_start("bytes */200"), None);
        assert_eq!(range_start("items 1-2/3"), None);
    }
}
