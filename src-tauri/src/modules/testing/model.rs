use crate::infrastructure::engine::CoreKind;
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Deserialize)]
#[cfg_attr(test, derive(Serialize))]
#[serde(rename_all = "camelCase")]
pub(crate) struct NodeTestRequest {
    pub(super) server: String,
    pub(super) port: u16,
    pub(super) kind: String,
    #[serde(default)]
    pub(super) core: Option<CoreKind>,
    #[serde(default)]
    pub(super) outbound: Option<Value>,
    #[serde(default)]
    pub(super) endpoint: Option<Value>,
    #[serde(default)]
    pub(super) url: Option<String>,
    #[serde(default)]
    pub(super) backup_url: Option<String>,
    #[serde(default)]
    pub(super) timeout_ms: Option<u64>,
    #[serde(default)]
    pub(super) loss_attempts: Option<usize>,
    #[serde(default)]
    pub(super) entry_dns_url: Option<String>,
    #[serde(default)]
    pub(super) entry_ip_family: Option<String>,
    #[serde(default)]
    pub(super) entry_dns_retries: Option<usize>,
    #[serde(default)]
    pub(super) detect_cdn_type: Option<bool>,
    #[serde(default)]
    pub(super) exit_ip_family: Option<String>,
    #[serde(default)]
    pub(super) exit_ip_sources: Option<Vec<String>>,
    #[serde(default)]
    pub(super) exit_ip_retries: Option<usize>,
    #[serde(default)]
    pub(super) warmup_timeout_ms: Option<u64>,
    #[serde(default)]
    pub(super) measurement_timeout_ms: Option<u64>,
    #[serde(default)]
    pub(super) duration_ms: Option<u64>,
    #[serde(default)]
    pub(super) bandwidth_streams: Option<usize>,
}

#[derive(Debug, Deserialize)]
#[cfg_attr(test, derive(Serialize))]
#[serde(rename_all = "camelCase")]
pub(crate) struct NodeTestGroupRequest {
    pub(super) probes: Vec<NodeTestRequest>,
}

#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(Deserialize))]
#[serde(rename_all = "camelCase")]
pub(crate) struct NodeTestGroupProbeResult {
    pub(super) kind: String,
    pub(super) response: NodeTestResponse,
}

#[derive(Debug, Serialize, Default)]
#[cfg_attr(test, derive(Deserialize))]
#[serde(rename_all = "camelCase")]
pub(crate) struct NodeTestGroupResponse {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(super) results: Vec<NodeTestGroupProbeResult>,
}

#[derive(Debug, Serialize, Default)]
#[cfg_attr(test, derive(Deserialize))]
#[serde(rename_all = "camelCase")]
pub(crate) struct NodeTestResponse {
    pub(super) success: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) latency_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) latency_min_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) latency_max_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) latency_jitter_ms: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) loss_rate: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) loss_attempts: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) loss_successes: Option<u32>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(super) latency_samples_ms: Vec<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) download_mbps: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) download_max_mbps: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) download_jitter_mbps: Option<f64>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(super) download_samples: Vec<BandwidthSample>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) status_code: Option<u16>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(super) entry_ips: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) exit_ip: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) cdn_type_detected: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) cdn_provider: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) error: Option<String>,
}

#[derive(Debug, Serialize, Default)]
#[cfg_attr(test, derive(Deserialize))]
#[serde(rename_all = "camelCase")]
pub(super) struct BandwidthSample {
    pub(super) duration_ms: u64,
    pub(super) mbps: f64,
}

impl NodeTestResponse {
    pub(super) fn error(message: impl Into<String>) -> Self {
        Self {
            success: false,
            error: Some(message.into()),
            ..Self::default()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shared::wire_fixture;

    #[test]
    fn node_test_request_accepts_camel_case_and_nullable_options() {
        let wire = wire_fixture("nodeTestRequest");
        let request: NodeTestRequest = serde_json::from_value(wire.clone()).unwrap();
        assert_eq!(request.core, Some(CoreKind::Xray));
        assert_eq!(request.timeout_ms, Some(1_000));
        assert_eq!(request.loss_attempts, None);
        assert_eq!(request.endpoint, None);
        assert_eq!(serde_json::to_value(request).unwrap(), wire);
        let legacy: NodeTestRequest = serde_json::from_value(serde_json::json!({
            "server": "localhost", "port": 80, "kind": "tcping"
        }))
        .unwrap();
        assert_eq!(legacy.core, None);
        assert_eq!(legacy.timeout_ms, None);
    }

    #[test]
    fn node_test_result_serializes_samples_and_omits_empty_details() {
        let wire = wire_fixture("nodeTestResponse");
        let response: NodeTestResponse = serde_json::from_value(wire.clone()).unwrap();
        assert_eq!(response.latency_min_ms, Some(15));
        assert_eq!(response.loss_rate, Some(10.0));
        assert_eq!(response.loss_attempts, Some(10));
        assert_eq!(response.loss_successes, Some(9));
        assert_eq!(serde_json::to_value(response).unwrap(), wire);
        assert_eq!(
            serde_json::to_value(NodeTestResponse::default()).unwrap(),
            serde_json::json!({ "success": false })
        );
    }

    #[test]
    fn node_test_group_accepts_probe_lists_and_serializes_kind_results() {
        let request_wire = wire_fixture("nodeTestGroupRequest");
        let request: NodeTestGroupRequest = serde_json::from_value(request_wire.clone()).unwrap();
        assert_eq!(request.probes.len(), 3);
        assert_eq!(request.probes[0].kind, "tcping");
        assert_eq!(request.probes[2].kind, "loss");
        assert_eq!(serde_json::to_value(request).unwrap(), request_wire);

        let response_wire = wire_fixture("nodeTestGroupResponse");
        let response: NodeTestGroupResponse =
            serde_json::from_value(response_wire.clone()).unwrap();
        assert_eq!(response.results[1].kind, "exit");
        assert_eq!(
            response.results[1].response.exit_ip.as_deref(),
            Some("1.1.1.1")
        );
        assert_eq!(response.results[2].kind, "loss");
        assert_eq!(response.results[2].response.loss_rate, Some(10.0));
        assert_eq!(serde_json::to_value(response).unwrap(), response_wire);
    }
}
