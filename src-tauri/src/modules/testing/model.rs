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
    pub(super) entry_dns_retries: Option<usize>,
    #[serde(default)]
    pub(super) detect_cdn_type: Option<bool>,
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

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "kebab-case")]
pub(super) enum IpFamilyStatus {
    Detected,
    Empty,
    Timeout,
    Failed,
    #[default]
    NotTested,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum IpStack {
    Dual,
    Ipv4,
    Ipv6,
    Unknown,
}

#[derive(Debug, Clone, Default)]
pub(super) struct IpFamilyObservation {
    pub(super) addresses: Vec<String>,
    pub(super) status: IpFamilyStatus,
    pub(super) error: Option<String>,
}

impl IpFamilyObservation {
    pub(super) fn detected(addresses: Vec<String>) -> Self {
        Self {
            addresses,
            status: IpFamilyStatus::Detected,
            error: None,
        }
    }

    pub(super) fn empty() -> Self {
        Self {
            status: IpFamilyStatus::Empty,
            ..Self::default()
        }
    }

    pub(super) fn timeout(error: impl Into<String>) -> Self {
        Self {
            status: IpFamilyStatus::Timeout,
            error: Some(error.into()),
            ..Self::default()
        }
    }

    pub(super) fn failed(error: impl Into<String>) -> Self {
        Self {
            status: IpFamilyStatus::Failed,
            error: Some(error.into()),
            ..Self::default()
        }
    }

    pub(super) fn is_detected(&self) -> bool {
        self.status == IpFamilyStatus::Detected && !self.addresses.is_empty()
    }

    pub(super) fn has_outcome(&self) -> bool {
        matches!(
            self.status,
            IpFamilyStatus::Detected | IpFamilyStatus::Empty
        )
    }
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
    pub(super) ipv4: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(super) ipv6: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) ipv4_status: Option<IpFamilyStatus>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) ipv6_status: Option<IpFamilyStatus>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) ip_stack: Option<IpStack>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) ip_count: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) detection_time_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) ipv4_error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) ipv6_error: Option<String>,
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

    pub(super) fn ip_detection(
        ipv4: IpFamilyObservation,
        ipv6: IpFamilyObservation,
        detection_time_ms: u64,
        detect_cdn_type: bool,
        cdn_provider: Option<String>,
    ) -> Self {
        let success = ipv4.has_outcome() || ipv6.has_outcome();
        let error = (!success).then(|| ip_failure_message(&ipv4, &ipv6));
        let ip_stack = match (ipv4.is_detected(), ipv6.is_detected()) {
            (true, true) => IpStack::Dual,
            (true, false) => IpStack::Ipv4,
            (false, true) => IpStack::Ipv6,
            (false, false) => IpStack::Unknown,
        };
        let ip_count = (ipv4.addresses.len() + ipv6.addresses.len()) as u32;
        Self {
            success,
            ipv4: ipv4.addresses,
            ipv6: ipv6.addresses,
            ipv4_status: Some(ipv4.status),
            ipv6_status: Some(ipv6.status),
            ip_stack: Some(ip_stack),
            ip_count: Some(ip_count),
            detection_time_ms: Some(detection_time_ms),
            ipv4_error: ipv4.error,
            ipv6_error: ipv6.error,
            cdn_type_detected: Some(detect_cdn_type),
            cdn_provider,
            error,
            ..Self::default()
        }
    }
}

fn ip_failure_message(ipv4: &IpFamilyObservation, ipv6: &IpFamilyObservation) -> String {
    let mut details = Vec::new();
    if let Some(error) = &ipv4.error {
        details.push(format!("IPv4：{error}"));
    }
    if let Some(error) = &ipv6.error {
        details.push(format!("IPv6：{error}"));
    }
    if details.is_empty() {
        "无法获取 IP 地址".to_string()
    } else {
        format!("IP 地址检测失败：{}", details.join("；"))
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
        assert_eq!(request.core, Some(CoreKind::SingBox));
        assert_eq!(request.timeout_ms, Some(1_000));
        assert_eq!(request.loss_attempts, None);
        assert_eq!(request.endpoint, None);
        assert_eq!(serde_json::to_value(request).unwrap(), wire);
        let legacy: NodeTestRequest = serde_json::from_value(serde_json::json!({
            "server": "localhost", "port": 80, "kind": "tcping",
            "entryIpFamily": "ipv4", "exitIpFamily": "auto", "exitIpSources": ["ipify_ipv4"]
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
        assert_eq!(response.ip_stack, Some(IpStack::Dual));
        assert_eq!(response.ipv4_status, Some(IpFamilyStatus::Detected));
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
        assert_eq!(response.results[1].response.ipv4, vec!["1.1.1.1"]);
        assert_eq!(response.results[1].response.ip_stack, Some(IpStack::Ipv4));
        assert_eq!(response.results[2].kind, "loss");
        assert_eq!(response.results[2].response.loss_rate, Some(10.0));
        assert_eq!(serde_json::to_value(response).unwrap(), response_wire);
    }

    #[test]
    fn ip_detection_response_derives_stack_count_and_partial_success() {
        let partial = NodeTestResponse::ip_detection(
            IpFamilyObservation::detected(vec!["1.1.1.1".to_string()]),
            IpFamilyObservation::timeout("IPv6 超时"),
            120,
            false,
            None,
        );
        assert!(partial.success);
        assert_eq!(partial.ip_stack, Some(IpStack::Ipv4));
        assert_eq!(partial.ip_count, Some(1));
        assert_eq!(partial.ipv4_status, Some(IpFamilyStatus::Detected));
        assert_eq!(partial.ipv6_status, Some(IpFamilyStatus::Timeout));
        assert!(partial.error.is_none());

        let failed = NodeTestResponse::ip_detection(
            IpFamilyObservation::timeout("IPv4 超时"),
            IpFamilyObservation::failed("IPv6 失败"),
            240,
            false,
            None,
        );
        assert!(!failed.success);
        assert_eq!(failed.ip_stack, Some(IpStack::Unknown));
        assert_eq!(failed.ip_count, Some(0));
        assert!(
            failed
                .error
                .as_deref()
                .is_some_and(|message| message.contains("IPv4"))
        );
    }

    #[test]
    fn ip_detection_covers_ipv4_ipv6_dual_and_unknown_combinations() {
        let ipv4 = || IpFamilyObservation::detected(vec!["203.0.113.1".to_string()]);
        let ipv6 = || IpFamilyObservation::detected(vec!["2001:db8::1".to_string()]);
        let cases = [
            (
                "ipv4 + failed",
                ipv4(),
                IpFamilyObservation::failed("no ipv6"),
                IpStack::Ipv4,
                1,
                true,
            ),
            ("dual", ipv4(), ipv6(), IpStack::Dual, 2, true),
            (
                "timeout + ipv6",
                IpFamilyObservation::timeout("no ipv4"),
                ipv6(),
                IpStack::Ipv6,
                1,
                true,
            ),
            (
                "empty + failed",
                IpFamilyObservation::empty(),
                IpFamilyObservation::failed("no ipv6"),
                IpStack::Unknown,
                0,
                true,
            ),
            (
                "failed + timeout",
                IpFamilyObservation::failed("no ipv4"),
                IpFamilyObservation::timeout("no ipv6"),
                IpStack::Unknown,
                0,
                false,
            ),
        ];
        for (label, ipv4, ipv6, stack, count, success) in cases {
            let response = NodeTestResponse::ip_detection(ipv4, ipv6, 10, false, None);
            assert_eq!(response.ip_stack, Some(stack), "{label}");
            assert_eq!(response.ip_count, Some(count), "{label}");
            assert_eq!(response.success, success, "{label}");
        }
    }
}
