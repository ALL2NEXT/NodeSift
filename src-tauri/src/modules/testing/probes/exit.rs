use super::{
    super::model::{IpFamilyObservation, NodeTestRequest, NodeTestResponse},
    ip::{IpFamily, cdn_provider_from_observations, merge_addresses, normalize_addresses},
};
use reqwest::Client;
use std::{
    net::IpAddr,
    time::{Duration, Instant},
};

const IPV4_SOURCES: &[(&str, &str)] = &[
    ("ipify_ipv4", "https://api.ipify.org"),
    ("icanhazip_ipv4", "https://ipv4.icanhazip.com"),
];
const IPV6_SOURCES: &[(&str, &str)] = &[
    ("ipify_ipv6", "https://api6.ipify.org"),
    ("icanhazip_ipv6", "https://ipv6.icanhazip.com"),
];
// 双栈查询源只补充额外观测到的出口 IP，不能替代 IPv4 / IPv6 独立探测。
const DUAL_SOURCES: &[(&str, &str)] = &[("ipify_dual", "https://api64.ipify.org")];
const MAX_RETRIES: usize = 5;

#[derive(Debug, Clone)]
enum ExitFetchFailure {
    Timeout(String),
    Failed(String),
}

impl ExitFetchFailure {
    fn from_reqwest(error: reqwest::Error, source_id: &str) -> Self {
        if error.is_timeout() {
            Self::Timeout(format!("{source_id} 查询超时"))
        } else {
            Self::Failed(format!("{source_id} 查询失败：{error}"))
        }
    }

    fn into_observation(self, family: IpFamily) -> IpFamilyObservation {
        match self {
            Self::Timeout(message) => {
                IpFamilyObservation::timeout(format!("{}：{message}", family.name()))
            }
            Self::Failed(message) => {
                IpFamilyObservation::failed(format!("{}：{message}", family.name()))
            }
        }
    }
}

async fn fetch_exit_ip(
    client: &Client,
    source: (&str, &str),
    family: IpFamily,
    remaining: Duration,
) -> Result<String, ExitFetchFailure> {
    let (source_id, url) = source;
    let request = async {
        let response = client
            .get(url)
            .send()
            .await
            .map_err(|error| ExitFetchFailure::from_reqwest(error, source_id))?;
        if !response.status().is_success() {
            return Err(ExitFetchFailure::Failed(format!(
                "{source_id} 返回 HTTP {}",
                response.status()
            )));
        }
        let body = response
            .text()
            .await
            .map_err(|error| ExitFetchFailure::from_reqwest(error, source_id))?;
        let address = body
            .trim()
            .parse::<IpAddr>()
            .map_err(|_| ExitFetchFailure::Failed(format!("{source_id} 返回了无效 IP 地址")))?;
        if !family.matches(address) {
            return Err(ExitFetchFailure::Failed(format!(
                "{source_id} 返回了不匹配的地址族"
            )));
        }
        Ok(address.to_string())
    };
    match tokio::time::timeout(remaining, request).await {
        Ok(result) => result,
        Err(_) => Err(ExitFetchFailure::Timeout(format!("{source_id} 查询超时"))),
    }
}

// 每个地址族独立计时：每轮查询共享一个超时窗口，备用源切换不会叠加超时，
// 失败后按重试次数重新开始新的一轮。
async fn probe_exit_family(
    client: &Client,
    family: IpFamily,
    sources: &[(&str, &str)],
    timeout_ms: u64,
    retries: usize,
) -> IpFamilyObservation {
    let timeout_limit = Duration::from_millis(timeout_ms.clamp(1_000, 30_000));
    let mut last_failure: Option<ExitFetchFailure> = None;
    for _ in 0..=retries.min(MAX_RETRIES) {
        let deadline = Instant::now() + timeout_limit;
        for &source in sources {
            let now = Instant::now();
            if now >= deadline {
                last_failure = Some(ExitFetchFailure::Timeout("出口 IP 查询超时".to_string()));
                break;
            }
            match fetch_exit_ip(client, source, family, deadline - now).await {
                Ok(address) => {
                    return IpFamilyObservation::detected(normalize_addresses([address], family));
                }
                Err(failure) => last_failure = Some(failure),
            }
        }
    }
    last_failure
        .map(|failure| failure.into_observation(family))
        .unwrap_or_else(|| {
            IpFamilyObservation::failed(format!("{}：没有可用的出口 IP 查询源", family.name()))
        })
}

async fn fetch_any_ip(
    client: &Client,
    source: (&str, &str),
    remaining: Duration,
) -> Result<IpAddr, ()> {
    let (_, url) = source;
    let request = async {
        let response = client.get(url).send().await.ok()?;
        if !response.status().is_success() {
            return None;
        }
        let body = response.text().await.ok()?;
        body.trim().parse::<IpAddr>().ok()
    };
    tokio::time::timeout(remaining, request)
        .await
        .ok()
        .flatten()
        .ok_or(())
}

async fn supplement_with_dual_sources(
    client: &Client,
    sources: &[(&str, &str)],
    timeout_ms: u64,
    ipv4: &mut IpFamilyObservation,
    ipv6: &mut IpFamilyObservation,
) {
    // 没有任何独立地址族探测结果时跳过补充，避免双栈来源替代地址族探测。
    if !ipv4.is_detected() && !ipv6.is_detected() {
        return;
    }
    let deadline = Instant::now() + Duration::from_millis(timeout_ms.clamp(1_000, 30_000));
    for &source in sources {
        let now = Instant::now();
        if now >= deadline {
            break;
        }
        let Ok(address) = fetch_any_ip(client, source, deadline - now).await else {
            continue;
        };
        let canonical = address.to_string();
        match address {
            IpAddr::V4(_) if ipv4.is_detected() => {
                merge_addresses(&mut ipv4.addresses, &canonical, IpFamily::V4);
            }
            IpAddr::V6(_) if ipv6.is_detected() => {
                merge_addresses(&mut ipv6.addresses, &canonical, IpFamily::V6);
            }
            _ => {}
        }
        return;
    }
}

async fn probe_exit_sources(
    client: &Client,
    ipv4_sources: &[(&str, &str)],
    ipv6_sources: &[(&str, &str)],
    dual_sources: &[(&str, &str)],
    timeout_ms: u64,
    retries: usize,
) -> (IpFamilyObservation, IpFamilyObservation) {
    // 两个地址族依次探测且每种来源串行请求，实际网络请求数受节点并发上限约束。
    // 某个地址族成功不会跳过另一个地址族。
    let mut ipv4 = probe_exit_family(client, IpFamily::V4, ipv4_sources, timeout_ms, retries).await;
    let mut ipv6 = probe_exit_family(client, IpFamily::V6, ipv6_sources, timeout_ms, retries).await;
    supplement_with_dual_sources(client, dual_sources, timeout_ms, &mut ipv4, &mut ipv6).await;
    (ipv4, ipv6)
}

pub(in crate::modules::testing) async fn test_exit(
    client: &Client,
    request: &NodeTestRequest,
    timeout_ms: u64,
) -> NodeTestResponse {
    let started = Instant::now();
    let retries = request.exit_ip_retries.unwrap_or(0);
    let detect_cdn_type = request.detect_cdn_type.unwrap_or(true);
    let (ipv4, ipv6) = probe_exit_sources(
        client,
        IPV4_SOURCES,
        IPV6_SOURCES,
        DUAL_SOURCES,
        timeout_ms,
        retries,
    )
    .await;
    let elapsed = started.elapsed().as_millis() as u64;
    let provider = detect_cdn_type
        .then(|| cdn_provider_from_observations(&ipv4.addresses, &ipv6.addresses))
        .flatten();
    NodeTestResponse::ip_detection(ipv4, ipv6, elapsed, detect_cdn_type, provider)
}

#[cfg(test)]
mod tests {
    use super::super::super::model::{IpFamilyStatus, IpStack, NodeTestResponse};
    use super::*;
    use std::{collections::HashMap, sync::Arc, time::Duration};
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
        task::JoinHandle,
    };

    type Route = (u16, String, u64);

    async fn spawn_http_server(routes: HashMap<String, Route>) -> (String, JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let routes = Arc::new(routes);
        let task = tokio::spawn(async move {
            loop {
                let Ok((mut stream, _)) = listener.accept().await else {
                    break;
                };
                let routes = Arc::clone(&routes);
                tokio::spawn(async move {
                    let mut buffer = [0u8; 2048];
                    let Ok(length) = stream.read(&mut buffer).await else {
                        return;
                    };
                    let request = String::from_utf8_lossy(&buffer[..length]);
                    let path = request
                        .lines()
                        .next()
                        .and_then(|line| line.split_whitespace().nth(1))
                        .unwrap_or("/")
                        .to_string();
                    let (status, body, delay_ms) =
                        routes
                            .get(&path)
                            .cloned()
                            .unwrap_or((404, "not found".to_string(), 0));
                    if delay_ms > 0 {
                        tokio::time::sleep(Duration::from_millis(delay_ms)).await;
                    }
                    let body_bytes = body.as_bytes();
                    let response = format!(
                        "HTTP/1.1 {status} OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        body_bytes.len()
                    );
                    let _ = stream.write_all(response.as_bytes()).await;
                    let _ = stream.write_all(body_bytes).await;
                    let _ = stream.shutdown().await;
                });
            }
        });
        (format!("http://{address}"), task)
    }

    fn route(status: u16, body: &str, delay_ms: u64) -> Route {
        (status, body.to_string(), delay_ms)
    }

    fn sources(base: &str, entries: &[(&'static str, &'static str)]) -> Vec<(String, String)> {
        entries
            .iter()
            .map(|(id, path)| (id.to_string(), format!("{base}{path}")))
            .collect()
    }

    fn borrowed(values: &[(String, String)]) -> Vec<(&str, &str)> {
        values
            .iter()
            .map(|(id, url)| (id.as_str(), url.as_str()))
            .collect()
    }

    #[tokio::test]
    async fn probes_ipv4_and_ipv6_with_failover_and_deduplicates_supplement() {
        let mut routes = HashMap::new();
        routes.insert("/v4-primary".to_string(), route(500, "error", 0));
        routes.insert("/v4-backup".to_string(), route(200, "203.0.113.5\n", 0));
        routes.insert("/v6-primary".to_string(), route(200, "2001:0db8::5\n", 0));
        routes.insert("/dual".to_string(), route(200, "2001:db8:0:0::5\n", 0));
        let (base, server) = spawn_http_server(routes).await;
        let v4 = sources(
            &base,
            &[("v4-primary", "/v4-primary"), ("v4-backup", "/v4-backup")],
        );
        let v6 = sources(&base, &[("v6-primary", "/v6-primary")]);
        let dual = sources(&base, &[("dual", "/dual")]);
        let client = Client::builder()
            .timeout(Duration::from_secs(5))
            .build()
            .unwrap();
        let (ipv4, ipv6) = probe_exit_sources(
            &client,
            &borrowed(&v4),
            &borrowed(&v6),
            &borrowed(&dual),
            2_000,
            0,
        )
        .await;
        assert_eq!(ipv4.addresses, vec!["203.0.113.5"]);
        assert_eq!(ipv6.addresses, vec!["2001:db8::5"]);
        assert!(ipv4.is_detected() && ipv6.is_detected());
        server.abort();
    }

    #[tokio::test]
    async fn rejects_wrong_family_and_keeps_partial_result_without_dual_substitution() {
        let mut routes = HashMap::new();
        routes.insert("/v4".to_string(), route(200, "203.0.113.9", 0));
        routes.insert("/v6-wrong".to_string(), route(200, "203.0.113.10", 0));
        routes.insert("/dual".to_string(), route(200, "2001:db8::99", 0));
        let (base, server) = spawn_http_server(routes).await;
        let v4 = sources(&base, &[("v4", "/v4")]);
        let v6 = sources(&base, &[("v6-wrong", "/v6-wrong")]);
        let dual = sources(&base, &[("dual", "/dual")]);
        let client = Client::builder()
            .timeout(Duration::from_secs(5))
            .build()
            .unwrap();
        let (ipv4, ipv6) = probe_exit_sources(
            &client,
            &borrowed(&v4),
            &borrowed(&v6),
            &borrowed(&dual),
            2_000,
            0,
        )
        .await;
        assert_eq!(ipv4.addresses, vec!["203.0.113.9"]);
        assert!(ipv6.addresses.is_empty());
        assert_eq!(ipv6.status, IpFamilyStatus::Failed);
        server.abort();
    }

    #[tokio::test]
    async fn timeout_is_scoped_per_family_round_and_all_failures_are_reported() {
        let mut routes = HashMap::new();
        routes.insert("/slow".to_string(), route(200, "203.0.113.1", 2_500));
        routes.insert("/error".to_string(), route(500, "error", 0));
        let (base, server) = spawn_http_server(routes).await;
        let slow = sources(&base, &[("slow", "/slow")]);
        let error = sources(&base, &[("error", "/error")]);
        let client = Client::builder()
            .timeout(Duration::from_millis(1_000))
            .build()
            .unwrap();
        let started = Instant::now();
        let (ipv4, ipv6) =
            probe_exit_sources(&client, &borrowed(&slow), &borrowed(&error), &[], 1_000, 0).await;
        assert!(started.elapsed() < Duration::from_millis(2_000));
        assert_eq!(ipv4.status, IpFamilyStatus::Timeout);
        assert_eq!(ipv6.status, IpFamilyStatus::Failed);
        server.abort();
    }

    #[tokio::test]
    async fn dual_source_is_queried_even_when_only_one_family_succeeds_but_does_not_replace_the_other()
     {
        let mut routes = HashMap::new();
        routes.insert("/v4".to_string(), route(200, "203.0.113.1", 0));
        routes.insert("/dual".to_string(), route(200, "2001:db8::10", 0));
        let (base, server) = spawn_http_server(routes).await;
        let v4 = sources(&base, &[("v4", "/v4")]);
        let v6 = sources(&base, &[("missing", "/missing")]);
        let dual = sources(&base, &[("dual", "/dual")]);
        let client = Client::builder()
            .timeout(Duration::from_secs(5))
            .build()
            .unwrap();
        let (ipv4, ipv6) = probe_exit_sources(
            &client,
            &borrowed(&v4),
            &borrowed(&v6),
            &borrowed(&dual),
            2_000,
            0,
        )
        .await;
        assert_eq!(ipv4.addresses, vec!["203.0.113.1"]);
        assert!(ipv6.addresses.is_empty());
        assert!(!ipv6.has_outcome());
        server.abort();
    }

    #[tokio::test]
    async fn detects_ipv6_only_exit_without_substituting_dual_source() {
        let mut routes = HashMap::new();
        routes.insert("/v4".to_string(), route(500, "error", 0));
        routes.insert("/v6".to_string(), route(200, "2001:0db8::7", 0));
        routes.insert("/dual".to_string(), route(200, "203.0.113.44", 0));
        let (base, server) = spawn_http_server(routes).await;
        let v4 = sources(&base, &[("v4", "/v4")]);
        let v6 = sources(&base, &[("v6", "/v6")]);
        let dual = sources(&base, &[("dual", "/dual")]);
        let client = Client::builder()
            .timeout(Duration::from_secs(5))
            .build()
            .unwrap();
        let (ipv4, ipv6) = probe_exit_sources(
            &client,
            &borrowed(&v4),
            &borrowed(&v6),
            &borrowed(&dual),
            2_000,
            0,
        )
        .await;
        assert!(ipv4.addresses.is_empty());
        assert_eq!(ipv4.status, IpFamilyStatus::Failed);
        assert_eq!(ipv6.addresses, vec!["2001:db8::7"]);
        let response = NodeTestResponse::ip_detection(ipv4, ipv6, 20, false, None);
        assert!(response.success);
        assert_eq!(response.ip_stack, Some(IpStack::Ipv6));
        assert_eq!(response.ip_count, Some(1));
        server.abort();
    }

    #[tokio::test]
    async fn all_sources_failing_reports_failed_statuses_and_overall_error() {
        let mut routes = HashMap::new();
        routes.insert("/fail".to_string(), route(500, "error", 0));
        let (base, server) = spawn_http_server(routes).await;
        let failing = sources(&base, &[("only", "/fail")]);
        let client = Client::builder()
            .timeout(Duration::from_secs(5))
            .build()
            .unwrap();
        let (ipv4, ipv6) = probe_exit_sources(
            &client,
            &borrowed(&failing),
            &borrowed(&failing),
            &[],
            2_000,
            0,
        )
        .await;
        assert_eq!(ipv4.status, IpFamilyStatus::Failed);
        assert_eq!(ipv6.status, IpFamilyStatus::Failed);
        let response = NodeTestResponse::ip_detection(ipv4, ipv6, 20, false, None);
        assert!(!response.success);
        assert_eq!(response.ip_stack, Some(IpStack::Unknown));
        assert_eq!(response.ip_count, Some(0));
        assert!(
            response
                .error
                .as_deref()
                .is_some_and(|message| message.contains("IP 地址检测失败"))
        );
        server.abort();
    }
}
