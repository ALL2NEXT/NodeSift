use super::super::model::NodeTestResponse;
use crate::infrastructure::engine::CoreProcess;
use std::time::Duration;

// 直接调用内核自带的 Clash API 延迟测试（单次 URLTest），不做预热、采样或备用地址回退。
pub(in crate::modules::testing) async fn test_url204(
    core: &CoreProcess,
    url: &str,
    timeout_ms: u64,
) -> NodeTestResponse {
    let Some(port) = core.api_port() else {
        return NodeTestResponse::error("核心未启用延迟测试接口");
    };
    let client = match reqwest::Client::builder().build() {
        Ok(client) => client,
        Err(error) => return NodeTestResponse::error(format!("HTTP 客户端初始化失败：{error}")),
    };
    let response = client
        .get(format!("http://127.0.0.1:{port}/proxies/proxy/delay"))
        .query(&[("url", url), ("timeout", &timeout_ms.to_string())])
        .timeout(Duration::from_millis(timeout_ms.saturating_add(1_000)))
        .send()
        .await;
    let response = match response {
        Ok(response) => response,
        Err(error) => return NodeTestResponse::error(format!("204 请求失败：{error}")),
    };
    let status = response.status();
    let bytes = response.bytes().await.unwrap_or_default();
    let body: serde_json::Value = serde_json::from_slice(&bytes).unwrap_or_default();
    if status.is_success() {
        return match body["delay"].as_u64() {
            Some(delay) => NodeTestResponse {
                success: true,
                latency_ms: Some(delay.max(1)),
                ..NodeTestResponse::default()
            },
            None => NodeTestResponse::error("核心未返回延迟结果"),
        };
    }
    NodeTestResponse::error(
        body["message"]
            .as_str()
            .unwrap_or("204 测试失败")
            .to_string(),
    )
}
