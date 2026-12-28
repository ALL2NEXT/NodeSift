use super::{
    model::{FetchedSubscription, RequestOptions},
    service::fetch_subscription_inner_with_budget,
};
use crate::shared::{
    CommandError,
    cancellation::{SharedMemoryBudget, TaskCancellation, TaskCancellationRegistry, cancellable},
};
use std::time::Duration;

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub(crate) async fn fetch_subscription(
    url: String,
    user_agent: Option<String>,
    request_id: Option<String>,
    skip_certificate_verification: Option<bool>,
    max_redirects: Option<usize>,
    timeout_seconds: Option<u64>,
    max_bytes: Option<usize>,
    cancellations: tauri::State<'_, TaskCancellationRegistry>,
    budget: tauri::State<'_, SharedMemoryBudget>,
) -> Result<FetchedSubscription, CommandError> {
    let defaults = RequestOptions::default();
    let options = RequestOptions {
        skip_certificate_verification: skip_certificate_verification
            .unwrap_or(defaults.skip_certificate_verification),
        max_redirects: max_redirects.unwrap_or(defaults.max_redirects),
        timeout_seconds: timeout_seconds.unwrap_or(defaults.timeout_seconds),
        max_bytes: max_bytes.unwrap_or(defaults.max_bytes),
    }
    .validate()?;
    let registered = request_id
        .as_deref()
        .map(|id| cancellations.track(id))
        .transpose()?;
    let fallback = TaskCancellation::default();
    let token = registered
        .as_ref()
        .map_or(&fallback, |request| request.token());
    cancellable(
        token,
        tokio::time::timeout(
            Duration::from_secs(options.timeout_seconds),
            fetch_subscription_inner_with_budget(&url, user_agent.as_deref(), options, &budget),
        ),
    )
    .await?
    .map_err(|_| {
        CommandError::new(
            "timeout",
            format!("远程订阅请求超过 {} 秒。", options.timeout_seconds),
        )
    })?
}

#[tauri::command]
pub(crate) fn cancel_subscription(
    request_id: String,
    cancellations: tauri::State<'_, TaskCancellationRegistry>,
) -> bool {
    cancellations.cancel(&request_id)
}
