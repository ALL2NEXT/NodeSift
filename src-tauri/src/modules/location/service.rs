use super::geoip::{GeoIpDatabase, normalize_country_code};
use crate::infrastructure::network::resolve_addresses;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    net::IpAddr,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, SystemTime},
};
use tokio::task::JoinSet;
use url::Url;

#[derive(Clone, Default)]
pub(crate) struct RegionLookupCache {
    countries: Arc<Mutex<HashMap<String, String>>>,
    databases: Arc<Mutex<HashMap<PathBuf, CachedGeoIp>>>,
}

struct CachedGeoIp {
    length: u64,
    modified: Option<SystemTime>,
    database: Arc<GeoIpDatabase>,
}

impl RegionLookupCache {
    pub(super) fn load_geoip(&self, path: &Path) -> Option<Arc<GeoIpDatabase>> {
        let metadata = std::fs::metadata(path).ok()?;
        if !metadata.is_file() || metadata.len() == 0 {
            return None;
        }
        let length = metadata.len();
        let modified = metadata.modified().ok();
        if let Ok(databases) = self.databases.lock()
            && let Some(cached) = databases.get(path)
            && cached.length == length
            && cached.modified == modified
        {
            return Some(cached.database.clone());
        }

        let database = Arc::new(super::geoip::load_geoip_database(path)?);
        if let Ok(mut databases) = self.databases.lock() {
            databases.insert(
                path.to_path_buf(),
                CachedGeoIp {
                    length,
                    modified,
                    database: database.clone(),
                },
            );
        }
        Some(database)
    }

    fn country(&self, ip: &str) -> Option<String> {
        self.countries.lock().ok()?.get(ip).cloned()
    }

    fn remember_country(&self, ip: &str, country: String) {
        if let Ok(mut countries) = self.countries.lock() {
            countries.insert(ip.to_string(), country);
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RegionLookupNode {
    pub(super) id: String,
    pub(super) server: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RegionLookupResult {
    pub(super) id: String,
    pub(super) country_code: Option<String>,
}

#[derive(Clone, Copy)]
pub(super) enum LookupMethod {
    LocalGeoIp,
    RemoteApi,
}

pub(super) async fn lookup_nodes(
    nodes: Vec<RegionLookupNode>,
    method: LookupMethod,
    database: Option<Arc<GeoIpDatabase>>,
    concurrency: usize,
    cache: &RegionLookupCache,
) -> Vec<RegionLookupResult> {
    let client = if matches!(method, LookupMethod::RemoteApi) {
        Client::builder()
            .timeout(Duration::from_secs(5))
            .user_agent(concat!("NodeSift/", env!("CARGO_PKG_VERSION")))
            .build()
            .ok()
    } else {
        None
    };

    let mut tasks = JoinSet::new();
    let mut results: Vec<Option<RegionLookupResult>> = (0..nodes.len()).map(|_| None).collect();
    for (index, node) in nodes.iter().enumerate() {
        let id = node.id.clone();
        let server = node.server.clone();
        let database = database.clone();
        let client = client.clone();
        let cache = cache.clone();
        tasks.spawn(async move {
            let country_code = match method {
                LookupMethod::LocalGeoIp => {
                    let Some(database) = database else {
                        return (
                            index,
                            RegionLookupResult {
                                id,
                                country_code: None,
                            },
                        );
                    };
                    let addresses = resolve_public_addresses(&server).await;
                    addresses
                        .into_iter()
                        .find_map(|address| database.lookup(address))
                }
                LookupMethod::RemoteApi => {
                    let addresses = resolve_public_addresses(&server).await;
                    match (client, addresses.into_iter().next()) {
                        (Some(client), Some(address)) => {
                            resolve_remote_country(&client, address, &cache).await
                        }
                        _ => None,
                    }
                }
            };
            (index, RegionLookupResult { id, country_code })
        });

        if tasks.len() >= concurrency
            && let Some(Ok((index, result))) = tasks.join_next().await
        {
            results[index] = Some(result);
        }
    }

    while let Some(result) = tasks.join_next().await {
        if let Ok((index, value)) = result {
            results[index] = Some(value);
        }
    }
    results.into_iter().flatten().collect()
}

async fn resolve_public_addresses(server: &str) -> Vec<IpAddr> {
    let host = server.trim().trim_start_matches('[').trim_end_matches(']');
    if host.is_empty() || is_local_name(host) {
        return Vec::new();
    }

    resolve_server_addresses(server)
        .await
        .into_iter()
        .filter(|address| !is_special_ip(*address))
        .collect()
}

async fn resolve_server_addresses(server: &str) -> Vec<IpAddr> {
    let host = server.trim().trim_start_matches('[').trim_end_matches(']');
    if host.is_empty() {
        return Vec::new();
    }

    let addresses = resolve_addresses(host, 443).await.unwrap_or_default();

    let mut seen = HashSet::new();
    addresses
        .into_iter()
        .map(|address| address.ip())
        .filter(|address| seen.insert(*address))
        .collect()
}

async fn resolve_remote_country(
    client: &Client,
    address: IpAddr,
    cache: &RegionLookupCache,
) -> Option<String> {
    let ip = address.to_string();
    if let Some(country) = cache.country(&ip) {
        return Some(country);
    }

    let mut url = Url::parse("https://ipwho.is/").ok()?;
    url.path_segments_mut().ok()?.push(&ip);
    let response = client.get(url).send().await.ok()?;
    if !response.status().is_success() {
        return None;
    }
    let body = response.text().await.ok()?;
    let value: serde_json::Value = serde_json::from_str(&body).ok()?;
    if !value.get("success")?.as_bool()? {
        return None;
    }
    let code = normalize_country_code(value.get("country_code")?.as_str()?)?;
    cache.remember_country(&ip, code.clone());
    Some(code)
}

fn is_local_name(host: &str) -> bool {
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    [
        "localhost",
        ".localhost",
        ".local",
        ".lan",
        ".internal",
        ".home.arpa",
    ]
    .iter()
    .any(|suffix| host == *suffix || host.ends_with(suffix))
}

fn is_special_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(value) => {
            let [a, b, c, _] = value.octets();
            value.is_private()
                || value.is_loopback()
                || value.is_link_local()
                || value.is_broadcast()
                || value.is_unspecified()
                || value.is_multicast()
                || a == 0
                || (a == 100 && (64..=127).contains(&b))
                || (a == 192 && b == 0 && c == 0)
                || (a == 192 && b == 0 && c == 2)
                || (a == 192 && b == 88 && c == 99)
                || (a == 198 && (b == 18 || b == 19))
                || (a == 198 && b == 51 && c == 100)
                || (a == 203 && b == 0 && c == 113)
                || a >= 240
        }
        IpAddr::V6(value) => {
            if let Some(ipv4) = value.to_ipv4_mapped() {
                return is_special_ip(IpAddr::V4(ipv4));
            }
            let segments = value.segments();
            let global_unicast = segments[0] & 0xe000 == 0x2000;
            !global_unicast
                || value.is_loopback()
                || value.is_unspecified()
                || value.is_unique_local()
                || value.is_unicast_link_local()
                || value.is_multicast()
                || (segments[0] == 0x2001 && segments[1] == 0x0db8)
                || (segments[0] == 0x2001 && segments[1] == 0x0000)
                || (segments[0] == 0x2001 && segments[1] == 0x0002 && segments[2] == 0)
                || (segments[0] == 0x2001 && segments[1] & 0xfff0 == 0x0010)
                || (segments[0] == 0x2001 && segments[1] & 0xfff0 == 0x0020)
                || segments[0] == 0x2002
                || (segments[0] == 0x3fff && segments[1] & 0xf000 == 0)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn skips_local_and_special_addresses_before_querying_regions() {
        for host in [
            "localhost.",
            "router.local",
            "10.0.0.2",
            "127.0.0.1",
            "[::1]",
            "[::ffff:192.168.1.1]",
        ] {
            assert!(resolve_public_addresses(host).await.is_empty(), "{host}");
        }
        assert_eq!(
            resolve_public_addresses("[2606:4700::1111]").await,
            vec!["2606:4700::1111".parse::<IpAddr>().unwrap()]
        );
    }

    #[test]
    fn region_results_preserve_null_country_codes() {
        let results = vec![
            RegionLookupResult {
                id: "one".to_string(),
                country_code: Some("JP".to_string()),
            },
            RegionLookupResult {
                id: "two".to_string(),
                country_code: None,
            },
        ];
        assert_eq!(
            serde_json::to_value(results).unwrap(),
            crate::shared::wire_fixture("regions")
        );
    }

    #[test]
    fn parsed_geoip_database_is_reused_for_the_same_file() {
        let cache = RegionLookupCache::default();
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/geoip.dat");
        let first = cache.load_geoip(&path).expect("bundled geoip database");
        let second = cache.load_geoip(&path).expect("cached geoip database");
        assert!(Arc::ptr_eq(&first, &second));
    }
}
