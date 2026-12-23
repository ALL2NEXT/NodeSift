use super::{
    model::{
        NodeTestGroupProbeResult, NodeTestGroupRequest, NodeTestGroupResponse, NodeTestRequest,
        NodeTestResponse,
    },
    probes::{
        bandwidth::{BANDWIDTH_WARMUP_MS, test_bandwidth},
        entry::test_entry,
        exit::test_exit,
        loss::{DEFAULT_LOSS_ATTEMPTS, DEFAULT_LOSS_TIMEOUT_MS, test_loss},
        tcping::tcping,
        url204::test_url204,
    },
};
use crate::infrastructure::engine::{CoreKind, CoreProcess};
use std::collections::BTreeMap;
use tokio::task::JoinSet;

const DEFAULT_TEST_TIMEOUT_MS: u64 = 10_000;
const DEFAULT_TCPING_TIMEOUT_MS: u64 = 2_000;
const DEFAULT_ENTRY_DNS_TIMEOUT_MS: u64 = 5_000;
const DEFAULT_204_WARMUP_TIMEOUT_MS: u64 = 4_000;
const DEFAULT_204_MEASUREMENT_TIMEOUT_MS: u64 = 1_000;
const DEFAULT_BANDWIDTH_DURATION_MS: u64 = 3_000;
const DEFAULT_204_URL: &str = "https://www.google.com/generate_204";
const DEFAULT_204_BACKUP_URL: &str = "https://www.gstatic.com/generate_204";
const DEFAULT_BANDWIDTH_URL: &str = "https://speed.cloudflare.com/__down?bytes=25000000";

struct ProxyCoreConfiguration {
    kind: CoreKind,
    outbound: Option<serde_json::Value>,
    endpoint: Option<serde_json::Value>,
}

fn shared_proxy_configuration(
    probes: &[(usize, NodeTestRequest)],
) -> Result<Option<ProxyCoreConfiguration>, String> {
    let Some((_, first)) = probes.first() else {
        return Ok(None);
    };
    if probes.iter().any(|(_, probe)| {
        probe.core != first.core
            || probe.outbound != first.outbound
            || probe.endpoint != first.endpoint
    }) {
        return Err("同一批代理探针的核心配置不一致".to_string());
    }
    if first.outbound.is_none() && first.endpoint.is_none() {
        return Ok(None);
    }
    Ok(Some(ProxyCoreConfiguration {
        kind: first.core.unwrap_or(CoreKind::SingBox),
        outbound: first.outbound.clone(),
        endpoint: first.endpoint.clone(),
    }))
}

fn timeout_ms(request: &NodeTestRequest) -> u64 {
    let (default_timeout_ms, min_timeout_ms) = match request.kind.as_str() {
        "tcping" => (DEFAULT_TCPING_TIMEOUT_MS, 500),
        "loss" => (DEFAULT_LOSS_TIMEOUT_MS, 500),
        "entry" => (DEFAULT_ENTRY_DNS_TIMEOUT_MS, 1_000),
        "url204" => (DEFAULT_204_MEASUREMENT_TIMEOUT_MS, 1_000),
        _ => (DEFAULT_TEST_TIMEOUT_MS, 1_000),
    };
    request
        .timeout_ms
        .unwrap_or(default_timeout_ms)
        .clamp(min_timeout_ms, 120_000)
}

fn is_proxy_probe(kind: &str) -> bool {
    matches!(kind, "url204" | "bandwidth" | "exit")
}

async fn run_direct_probe(request: &NodeTestRequest) -> Option<NodeTestResponse> {
    let timeout_ms = timeout_ms(request);
    match request.kind.as_str() {
        "tcping" => Some(tcping(&request.server, request.port, timeout_ms).await),
        "loss" => Some(
            test_loss(
                &request.server,
                request.port,
                request.loss_attempts.unwrap_or(DEFAULT_LOSS_ATTEMPTS),
                timeout_ms,
            )
            .await,
        ),
        "entry" => Some(
            test_entry(
                &request.server,
                request.port,
                request.entry_dns_url.as_deref(),
                request.entry_ip_family.as_deref().unwrap_or("all"),
                timeout_ms,
                request.entry_dns_retries.unwrap_or(0),
                request.detect_cdn_type.unwrap_or(true),
            )
            .await,
        ),
        _ => None,
    }
}

async fn run_proxy_probe(core: &CoreProcess, request: &NodeTestRequest) -> NodeTestResponse {
    if request.outbound.is_none() && request.endpoint.is_none() {
        return NodeTestResponse::error("当前节点没有可用的代理核心配置");
    }

    let timeout_ms = timeout_ms(request);
    let warmup_timeout_ms = request
        .warmup_timeout_ms
        .unwrap_or_else(|| {
            if request.kind == "url204" {
                DEFAULT_204_WARMUP_TIMEOUT_MS
            } else {
                timeout_ms
            }
        })
        .clamp(1_000, 120_000);
    let measurement_timeout_ms = request
        .measurement_timeout_ms
        .unwrap_or_else(|| {
            if request.kind == "url204" {
                DEFAULT_204_MEASUREMENT_TIMEOUT_MS
            } else {
                timeout_ms
            }
        })
        .clamp(1_000, 120_000);
    let bandwidth_duration_ms = request
        .duration_ms
        .unwrap_or(DEFAULT_BANDWIDTH_DURATION_MS)
        .clamp(1_000, 60_000);
    let client_timeout_ms = if request.kind == "bandwidth" {
        timeout_ms.max(bandwidth_duration_ms + BANDWIDTH_WARMUP_MS + 5_000)
    } else {
        timeout_ms
            .max(warmup_timeout_ms)
            .max(measurement_timeout_ms)
    };
    let client = match core.proxy_client(client_timeout_ms) {
        Ok(client) => client,
        Err(error) => return NodeTestResponse::error(error),
    };
    match request.kind.as_str() {
        "url204" => {
            test_url204(
                &client,
                request.url.as_deref().unwrap_or(DEFAULT_204_URL),
                Some(
                    request
                        .backup_url
                        .as_deref()
                        .unwrap_or(DEFAULT_204_BACKUP_URL),
                ),
                warmup_timeout_ms,
                measurement_timeout_ms,
            )
            .await
        }
        "bandwidth" => {
            test_bandwidth(
                core,
                client_timeout_ms,
                request.url.as_deref().unwrap_or(DEFAULT_BANDWIDTH_URL),
                bandwidth_duration_ms,
                request.bandwidth_streams.unwrap_or(4),
            )
            .await
        }
        "exit" => test_exit(&client, request, timeout_ms).await,
        other => NodeTestResponse::error(format!("未知测试类型：{other}")),
    }
}

pub(super) async fn run_test(
    app: &tauri::AppHandle,
    request: NodeTestRequest,
) -> Result<NodeTestResponse, String> {
    if let Some(response) = run_direct_probe(&request).await {
        return Ok(response);
    }
    if !is_proxy_probe(&request.kind) {
        return Ok(NodeTestResponse::error(format!(
            "未知测试类型：{}",
            request.kind
        )));
    }
    if request.outbound.is_none() && request.endpoint.is_none() {
        return Ok(NodeTestResponse::error("当前节点没有可用的代理核心配置"));
    }
    let core = CoreProcess::start(
        app,
        request.core.unwrap_or(CoreKind::SingBox),
        request.outbound.clone(),
        request.endpoint.clone(),
    )
    .await?;
    Ok(run_proxy_probe(&core, &request).await)
}

pub(super) async fn run_test_group(
    app: &tauri::AppHandle,
    request: NodeTestGroupRequest,
) -> Result<NodeTestGroupResponse, String> {
    let probes = request.probes;
    if let Some(first) = probes.first()
        && probes
            .iter()
            .any(|probe| probe.server != first.server || probe.port != first.port)
    {
        return Err("同一批节点测试必须使用相同的服务器地址和端口".to_string());
    }

    let mut results = std::iter::repeat_with(|| None)
        .take(probes.len())
        .collect::<Vec<Option<NodeTestGroupProbeResult>>>();
    let mut proxy_probes = Vec::new();
    let mut direct_tasks = JoinSet::new();
    let mut direct_pending = BTreeMap::new();

    for (index, probe) in probes.into_iter().enumerate() {
        if matches!(probe.kind.as_str(), "tcping" | "loss" | "entry") {
            direct_pending.insert(index, probe.kind.clone());
            direct_tasks.spawn(async move {
                let kind = probe.kind.clone();
                let response = run_direct_probe(&probe)
                    .await
                    .unwrap_or_else(|| NodeTestResponse::error("未知直连探针"));
                (index, kind, response)
            });
        } else if is_proxy_probe(&probe.kind) {
            proxy_probes.push((index, probe));
        } else {
            let kind = probe.kind.clone();
            results[index] = Some(NodeTestGroupProbeResult {
                kind: kind.clone(),
                response: NodeTestResponse::error(format!("未知测试类型：{kind}")),
            });
        }
    }

    if !proxy_probes.is_empty() {
        match shared_proxy_configuration(&proxy_probes) {
            Err(error) => {
                for (index, probe) in proxy_probes {
                    let kind = probe.kind.clone();
                    results[index] = Some(NodeTestGroupProbeResult {
                        kind,
                        response: NodeTestResponse::error(error.clone()),
                    });
                }
            }
            Ok(None) => {
                for (index, probe) in proxy_probes {
                    let kind = probe.kind.clone();
                    results[index] = Some(NodeTestGroupProbeResult {
                        kind,
                        response: NodeTestResponse::error("当前节点没有可用的代理核心配置"),
                    });
                }
            }
            Ok(Some(configuration)) => {
                // 一个节点组只启动一次核心；所有代理探针复用这个本地代理生命周期。
                match CoreProcess::start(
                    app,
                    configuration.kind,
                    configuration.outbound,
                    configuration.endpoint,
                )
                .await
                {
                    Ok(core) => {
                        for (index, probe) in proxy_probes {
                            let kind = probe.kind.clone();
                            results[index] = Some(NodeTestGroupProbeResult {
                                kind,
                                response: run_proxy_probe(&core, &probe).await,
                            });
                        }
                        drop(core);
                    }
                    Err(error) => {
                        for (index, probe) in proxy_probes {
                            let kind = probe.kind.clone();
                            results[index] = Some(NodeTestGroupProbeResult {
                                kind,
                                response: NodeTestResponse::error(format!(
                                    "代理核心启动失败：{error}"
                                )),
                            });
                        }
                    }
                }
            }
        }
    }

    while let Some(joined) = direct_tasks.join_next().await {
        match joined {
            Ok((index, kind, response)) => {
                direct_pending.remove(&index);
                results[index] = Some(NodeTestGroupProbeResult { kind, response });
            }
            Err(error) => {
                if let Some((&index, kind)) = direct_pending.first_key_value() {
                    let kind = kind.clone();
                    direct_pending.remove(&index);
                    results[index] = Some(NodeTestGroupProbeResult {
                        kind,
                        response: NodeTestResponse::error(format!("直连探针任务失败：{error}")),
                    });
                }
            }
        }
    }

    for (index, kind) in direct_pending {
        results[index] = Some(NodeTestGroupProbeResult {
            kind,
            response: NodeTestResponse::error("直连探针任务未完成"),
        });
    }

    Ok(NodeTestGroupResponse {
        results: results.into_iter().flatten().collect(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn probe(kind: &str, outbound: Option<serde_json::Value>) -> NodeTestRequest {
        NodeTestRequest {
            server: "example.test".to_string(),
            port: 443,
            kind: kind.to_string(),
            core: Some(CoreKind::Xray),
            outbound,
            endpoint: None,
            url: None,
            backup_url: None,
            timeout_ms: None,
            loss_attempts: None,
            entry_dns_url: None,
            entry_ip_family: None,
            entry_dns_retries: None,
            detect_cdn_type: None,
            exit_ip_family: None,
            exit_ip_sources: None,
            exit_ip_retries: None,
            warmup_timeout_ms: None,
            measurement_timeout_ms: None,
            duration_ms: None,
            bandwidth_streams: None,
        }
    }

    #[test]
    fn proxy_probe_group_resolves_one_shared_core_configuration() {
        let outbound = json!({ "protocol": "freedom", "tag": "proxy" });
        let probes = vec![
            (1, probe("url204", Some(outbound.clone()))),
            (2, probe("exit", Some(outbound.clone()))),
        ];
        let configuration = shared_proxy_configuration(&probes).unwrap().unwrap();
        assert_eq!(configuration.kind, CoreKind::Xray);
        assert_eq!(configuration.outbound, Some(outbound));
        assert_eq!(configuration.endpoint, None);
        assert_eq!(probes.len(), 2);
    }

    #[test]
    fn proxy_probe_group_does_not_require_a_core_for_direct_only_results() {
        assert!(shared_proxy_configuration(&[]).unwrap().is_none());
        assert!(
            shared_proxy_configuration(&[(0, probe("exit", None))])
                .unwrap()
                .is_none()
        );
    }

    #[test]
    fn proxy_probe_group_rejects_mixed_core_profiles() {
        let probes = vec![
            (0, probe("url204", Some(json!({ "protocol": "freedom" })))),
            (1, probe("exit", Some(json!({ "protocol": "blackhole" })))),
        ];
        assert!(shared_proxy_configuration(&probes).is_err());
    }
}
