use super::{
    super::model::NodeTestResponse, dns::resolve_entry_addresses,
    ip::cdn_provider_from_observations,
};
use std::time::Instant;

pub(in crate::modules::testing) async fn test_entry(
    server: &str,
    port: u16,
    resolver_url: Option<&str>,
    timeout_ms: u64,
    retries: usize,
    detect_cdn_type: bool,
) -> NodeTestResponse {
    let started = Instant::now();
    // 入口检测只报告 DNS 或字面量解析得到的地址，不发起节点连接，
    // 因此解析成功不等同于节点可连接。
    let (ipv4, ipv6) =
        resolve_entry_addresses(server, port, resolver_url, timeout_ms, retries).await;
    let elapsed = started.elapsed().as_millis() as u64;
    let provider = detect_cdn_type
        .then(|| cdn_provider_from_observations(&ipv4.addresses, &ipv6.addresses))
        .flatten();
    NodeTestResponse::ip_detection(ipv4, ipv6, elapsed, detect_cdn_type, provider)
}

#[cfg(test)]
mod tests {
    use super::super::super::model::IpFamilyStatus;
    use super::*;
    use serde_json::json;
    use std::{collections::HashMap, sync::Arc, time::Duration};
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
        task::JoinHandle,
    };

    type DohAnswers = HashMap<String, Vec<String>>;

    async fn spawn_doh_server(
        answers: DohAnswers,
        fail_record: Option<&'static str>,
        delay_ms: u64,
    ) -> (String, JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let answers = Arc::new(answers);
        let task = tokio::spawn(async move {
            loop {
                let Ok((mut stream, _)) = listener.accept().await else {
                    break;
                };
                let answers = Arc::clone(&answers);
                tokio::spawn(async move {
                    let mut buffer = [0u8; 4096];
                    let Ok(length) = stream.read(&mut buffer).await else {
                        return;
                    };
                    let request = String::from_utf8_lossy(&buffer[..length]);
                    let target = request
                        .lines()
                        .next()
                        .and_then(|line| line.split_whitespace().nth(1))
                        .unwrap_or("/");
                    let record = if target.contains("type=AAAA") {
                        "AAAA"
                    } else {
                        "A"
                    };
                    if delay_ms > 0 {
                        tokio::time::sleep(Duration::from_millis(delay_ms)).await;
                    }
                    let (status, body) = if fail_record == Some(record) {
                        ("500 Internal Server Error", "{}".to_string())
                    } else {
                        let data = answers.get(record).cloned().unwrap_or_default();
                        let answer: Vec<_> =
                            data.iter().map(|value| json!({ "data": value })).collect();
                        ("200 OK", json!({ "Answer": answer }).to_string())
                    };
                    let response = format!(
                        "HTTP/1.1 {status}\r\nContent-Type: application/dns-json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        body.len()
                    );
                    let _ = stream.write_all(response.as_bytes()).await;
                    let _ = stream.write_all(body.as_bytes()).await;
                    let _ = stream.shutdown().await;
                });
            }
        });
        (format!("http://{address}/dns-query"), task)
    }

    fn doh_answers(ipv4: &[&str], ipv6: &[&str]) -> DohAnswers {
        HashMap::from([
            (
                "A".to_string(),
                ipv4.iter().map(|v| v.to_string()).collect(),
            ),
            (
                "AAAA".to_string(),
                ipv6.iter().map(|v| v.to_string()).collect(),
            ),
        ])
    }

    #[tokio::test]
    async fn entry_literal_ip_detects_family_without_dns_and_reports_cdn() {
        let cdn = test_entry("104.16.0.1", 443, None, 5_000, 0, true).await;
        assert!(cdn.success);
        assert_eq!(cdn.ipv4, vec!["104.16.0.1"]);
        assert!(cdn.ipv6.is_empty());
        assert_eq!(cdn.ipv4_status, Some(IpFamilyStatus::Detected));
        assert_eq!(cdn.ipv6_status, Some(IpFamilyStatus::Empty));
        assert_eq!(cdn.ip_count, Some(1));
        assert_eq!(cdn.cdn_type_detected, Some(true));
        assert_eq!(cdn.cdn_provider.as_deref(), Some("Cloudflare"));

        let ipv6 = test_entry("2606:4700::1111", 443, None, 5_000, 0, true).await;
        assert!(ipv6.success);
        assert_eq!(ipv6.ipv6, vec!["2606:4700::1111"]);
        assert_eq!(ipv6.ipv6_status, Some(IpFamilyStatus::Detected));
        assert_eq!(ipv6.ipv4_status, Some(IpFamilyStatus::Empty));
        assert_eq!(ipv6.cdn_provider.as_deref(), Some("Cloudflare"));

        let not_detected = test_entry("8.8.8.8", 443, None, 5_000, 0, false).await;
        assert!(not_detected.success);
        assert_eq!(not_detected.cdn_type_detected, Some(false));
        assert!(not_detected.cdn_provider.is_none());
    }

    #[tokio::test]
    async fn doh_entry_keeps_all_unique_addresses_and_isolates_family_failure() {
        let (base, server) = spawn_doh_server(
            doh_answers(
                &["203.0.113.2", "203.0.113.1", "203.0.113.1", "invalid"],
                &["2001:0db8::2", "2001:db8::2", "2001:db8::1"],
            ),
            None,
            0,
        )
        .await;
        let result = test_entry("example.test", 443, Some(&base), 1_000, 0, false).await;
        assert!(result.success);
        assert_eq!(result.ipv4, vec!["203.0.113.1", "203.0.113.2"]);
        assert_eq!(result.ipv6, vec!["2001:db8::1", "2001:db8::2"]);
        assert_eq!(result.ip_count, Some(4));
        assert_eq!(result.ipv4_status, Some(IpFamilyStatus::Detected));
        assert_eq!(result.ipv6_status, Some(IpFamilyStatus::Detected));
        server.abort();

        let (base, server) = spawn_doh_server(
            doh_answers(&["203.0.113.1"], &["2001:db8::1"]),
            Some("AAAA"),
            0,
        )
        .await;
        let partial = test_entry("example.test", 443, Some(&base), 1_000, 0, false).await;
        assert!(partial.success);
        assert_eq!(partial.ipv4, vec!["203.0.113.1"]);
        assert!(partial.ipv6.is_empty());
        assert_eq!(partial.ipv4_status, Some(IpFamilyStatus::Detected));
        assert_eq!(partial.ipv6_status, Some(IpFamilyStatus::Failed));
        assert!(partial.ipv6_error.is_some());
        server.abort();
    }

    #[tokio::test]
    async fn doh_entry_distinguishes_empty_records_and_timeout() {
        let (base, server) = spawn_doh_server(doh_answers(&["203.0.113.1"], &[]), None, 0).await;
        let result = test_entry("example.test", 443, Some(&base), 1_000, 0, false).await;
        assert!(result.success);
        assert_eq!(result.ipv4_status, Some(IpFamilyStatus::Detected));
        assert_eq!(result.ipv6_status, Some(IpFamilyStatus::Empty));
        server.abort();

        let (base, server) =
            spawn_doh_server(doh_answers(&["203.0.113.1"], &["2001:db8::1"]), None, 1_500).await;
        let timeout = test_entry("example.test", 443, Some(&base), 1_000, 0, false).await;
        assert!(!timeout.success);
        assert_eq!(timeout.ipv4_status, Some(IpFamilyStatus::Timeout));
        assert_eq!(timeout.ipv6_status, Some(IpFamilyStatus::Timeout));
        assert_eq!(
            timeout.ip_stack,
            Some(super::super::super::model::IpStack::Unknown)
        );
        server.abort();
    }
}
