use crate::shared::CommandError;
use serde::Serialize;

pub(super) const DEFAULT_MAX_REDIRECTS: usize = 5;
const DEFAULT_REMOTE_TIMEOUT_SECONDS: u64 = 10;
const MIN_REMOTE_TIMEOUT_SECONDS: u64 = 1;
pub(crate) const MAX_REMOTE_RESPONSE_BYTES: usize = 64 * 1024 * 1024;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FetchedSubscription {
    pub(super) content: String,
    pub(super) final_url: String,
    pub(super) content_type: Option<String>,
    pub(super) subscription_user_info: Option<String>,
    pub(super) bytes: usize,
    pub(super) used_user_agent: String,
}

#[derive(Debug, Clone, Copy)]
pub(super) struct RequestOptions {
    pub(super) skip_certificate_verification: bool,
    pub(super) max_redirects: usize,
    pub(super) timeout_seconds: u64,
    pub(super) max_bytes: usize,
}

impl Default for RequestOptions {
    fn default() -> Self {
        Self {
            skip_certificate_verification: false,
            max_redirects: DEFAULT_MAX_REDIRECTS,
            timeout_seconds: DEFAULT_REMOTE_TIMEOUT_SECONDS,
            max_bytes: MAX_REMOTE_RESPONSE_BYTES,
        }
    }
}

impl RequestOptions {
    pub(super) fn validate(self) -> Result<Self, CommandError> {
        if self.timeout_seconds < MIN_REMOTE_TIMEOUT_SECONDS {
            return Err(CommandError::new(
                "invalid_timeout",
                "远程订阅超时不能小于 1 秒。",
            ));
        }
        if self.max_bytes == 0 || self.max_bytes > MAX_REMOTE_RESPONSE_BYTES {
            return Err(CommandError::new(
                "invalid_response_limit",
                "远程订阅响应上限必须在 1 字节到 64 MiB 之间。",
            ));
        }
        Ok(self)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn subscription_metadata_uses_camel_case_and_nullable_headers() {
        let response = FetchedSubscription {
            content: "test".to_string(),
            final_url: "https://example.test/sub".to_string(),
            content_type: Some("text/plain".to_string()),
            subscription_user_info: None,
            bytes: 4,
            used_user_agent: "TestClient/1.0".to_string(),
        };
        assert_eq!(
            serde_json::to_value(response).unwrap(),
            crate::shared::wire_fixture("subscription")
        );
    }
}
