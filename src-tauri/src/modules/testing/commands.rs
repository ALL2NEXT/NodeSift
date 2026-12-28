use super::{
    coordinator::run_test,
    model::{NodeTestRequest, NodeTestResponse},
};
use crate::shared::cancellation::{TaskCancellation, TaskCancellationRegistry};

#[tauri::command]
pub(crate) async fn run_node_test(
    app: tauri::AppHandle,
    request: NodeTestRequest,
) -> Result<NodeTestResponse, String> {
    run_test(&app, request).await
}

#[tauri::command]
pub(crate) async fn run_node_test_group(
    app: tauri::AppHandle,
    request: super::model::NodeTestGroupRequest,
    cancellations: tauri::State<'_, TaskCancellationRegistry>,
) -> Result<super::model::NodeTestGroupResponse, String> {
    let request_id = request.request_id.clone();
    let registered = request_id
        .as_deref()
        .map(|id| cancellations.track(id))
        .transpose()
        .map_err(|_| "节点测试请求 ID 无效或重复。".to_string())?;
    let fallback = TaskCancellation::default();
    let token = registered
        .as_ref()
        .map_or(&fallback, |request| request.token());
    tokio::select! {
        biased;
        _ = token.cancelled() => Err("节点测试已取消。".to_string()),
        result = super::coordinator::run_test_group(&app, request) => result,
    }
}

#[tauri::command]
pub(crate) fn cancel_node_tests(
    request_id: String,
    cancellations: tauri::State<'_, TaskCancellationRegistry>,
) -> bool {
    cancellations.cancel(&request_id)
}
