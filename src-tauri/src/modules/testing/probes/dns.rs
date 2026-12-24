use super::{
    super::model::IpFamilyObservation,
    ip::{IpFamily, normalize_addresses, split_addresses},
};
use crate::infrastructure::network::resolve_addresses;
use reqwest::{Client, header::ACCEPT};
use serde_json::Value;
use std::{net::IpAddr, time::Duration};

const MAX_RETRIES: usize = 5;

#[derive(Debug, Clone)]
struct LookupFailure {
    timeout: bool,
    message: String,
}

impl LookupFailure {
    fn timeout(message: impl Into<String>) -> Self {
        Self {
            timeout: true,
            message: message.into(),
        }
    }

    fn failed(message: impl Into<String>) -> Self {
        Self {
            timeout: false,
            message: message.into(),
        }
    }

    fn from_reqwest(error: reqwest::Error) -> Self {
        if error.is_timeout() {
            Self::timeout("DNS 查询超时")
        } else {
            Self::failed(error.to_string())
        }
    }

    fn into_observation(self, family: IpFamily) -> IpFamilyObservation {
        let message = format!("{}：{}", family.name(), self.message);
        if self.timeout {
            IpFamilyObservation::timeout(message)
        } else {
            IpFamilyObservation::failed(message)
        }
    }
}

async fn query_doh(
    resolver: &Client,
    resolver_url: &str,
    server: &str,
    record_type: &str,
) -> Result<Vec<String>, LookupFailure> {
    let response = resolver
        .get(resolver_url)
        .query(&[("name", server), ("type", record_type)])
        .header(ACCEPT, "application/dns-json")
        .send()
        .await
        .map_err(LookupFailure::from_reqwest)?;
    let status = response.status();
    if !status.is_success() {
        return Err(LookupFailure::failed(format!(
            "DNS 查询失败，HTTP {status}"
        )));
    }
    let body = response.text().await.map_err(LookupFailure::from_reqwest)?;
    let value = serde_json::from_str::<Value>(&body)
        .map_err(|error| LookupFailure::failed(error.to_string()))?;
    Ok(value
        .get("Answer")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|answer| answer.get("data").and_then(Value::as_str))
        .map(str::to_string)
        .collect())
}

async fn resolve_doh_family(
    resolver: &Client,
    resolver_url: &str,
    server: &str,
    family: IpFamily,
    timeout: Duration,
    retries: usize,
) -> IpFamilyObservation {
    let mut last_failure: Option<LookupFailure> = None;
    for _ in 0..=retries.min(MAX_RETRIES) {
        let outcome = tokio::time::timeout(
            timeout,
            query_doh(resolver, resolver_url, server, family.record_type()),
        )
        .await;
        match outcome {
            Err(_) => last_failure = Some(LookupFailure::timeout("DNS 查询超时")),
            Ok(Err(failure)) => last_failure = Some(failure),
            Ok(Ok(values)) => {
                let addresses = normalize_addresses(values, family);
                return if addresses.is_empty() {
                    IpFamilyObservation::empty()
                } else {
                    IpFamilyObservation::detected(addresses)
                };
            }
        }
    }
    last_failure
        .map(|failure| failure.into_observation(family))
        .unwrap_or_else(|| IpFamilyObservation::failed(format!("{}：DNS 查询失败", family.name())))
}

async fn resolve_system_families(
    server: &str,
    port: u16,
    timeout: Duration,
    retries: usize,
) -> (IpFamilyObservation, IpFamilyObservation) {
    let mut last_failure: Option<LookupFailure> = None;
    for _ in 0..=retries.min(MAX_RETRIES) {
        match tokio::time::timeout(timeout, resolve_addresses(server, port)).await {
            Err(_) => last_failure = Some(LookupFailure::timeout("DNS 查询超时")),
            Ok(Err(error)) => last_failure = Some(LookupFailure::failed(error.to_string())),
            Ok(Ok(addresses)) => {
                let (ipv4, ipv6) = split_addresses(
                    addresses
                        .into_iter()
                        .map(|address| address.ip().to_string()),
                );
                let make = |addresses: Vec<String>| {
                    if addresses.is_empty() {
                        IpFamilyObservation::empty()
                    } else {
                        IpFamilyObservation::detected(addresses)
                    }
                };
                return (make(ipv4), make(ipv6));
            }
        }
    }
    let failure = last_failure.unwrap_or_else(|| LookupFailure::failed("DNS 查询失败"));
    (
        failure.clone().into_observation(IpFamily::V4),
        failure.into_observation(IpFamily::V6),
    )
}

pub(super) async fn resolve_entry_addresses(
    server: &str,
    port: u16,
    resolver_url: Option<&str>,
    timeout_ms: u64,
    retries: usize,
) -> (IpFamilyObservation, IpFamilyObservation) {
    let host = server.trim().trim_start_matches('[').trim_end_matches(']');
    if let Ok(address) = host.parse::<IpAddr>() {
        let canonical = address.to_string();
        return match address {
            IpAddr::V4(_) => (
                IpFamilyObservation::detected(vec![canonical]),
                IpFamilyObservation::empty(),
            ),
            IpAddr::V6(_) => (
                IpFamilyObservation::empty(),
                IpFamilyObservation::detected(vec![canonical]),
            ),
        };
    }
    let timeout = Duration::from_millis(timeout_ms.clamp(1_000, 30_000));
    let retries = retries.min(MAX_RETRIES);
    if let Some(resolver_url) = resolver_url {
        let resolver = match Client::builder().timeout(timeout).build() {
            Ok(resolver) => resolver,
            Err(error) => {
                let message = format!("无法创建 DNS 客户端：{error}");
                return (
                    IpFamilyObservation::failed(&message),
                    IpFamilyObservation::failed(message),
                );
            }
        };
        // 依次查询两个地址族，保证单个节点不会同时发出多路 DNS 请求。
        let ipv4 = resolve_doh_family(
            &resolver,
            resolver_url,
            host,
            IpFamily::V4,
            timeout,
            retries,
        )
        .await;
        let ipv6 = resolve_doh_family(
            &resolver,
            resolver_url,
            host,
            IpFamily::V6,
            timeout,
            retries,
        )
        .await;
        (ipv4, ipv6)
    } else {
        resolve_system_families(host, port, timeout, retries).await
    }
}
