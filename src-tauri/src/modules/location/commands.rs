use super::service::{
    LookupMethod, RegionLookupCache, RegionLookupNode, RegionLookupResult, lookup_nodes,
};
use std::path::PathBuf;
use tauri::{Manager, path::BaseDirectory};

#[tauri::command]
pub(crate) async fn lookup_node_regions(
    app: tauri::AppHandle,
    nodes: Vec<RegionLookupNode>,
    lookup_method: String,
    geo_ip_database_path: Option<String>,
    concurrency: usize,
) -> Vec<RegionLookupResult> {
    let concurrency = concurrency.max(1);
    let method = match lookup_method.as_str() {
        "LOCAL_GEOIP" => LookupMethod::LocalGeoIp,
        "REMOTE_API" => LookupMethod::RemoteApi,
        _ => {
            return nodes
                .into_iter()
                .map(|node| RegionLookupResult {
                    id: node.id,
                    country_code: None,
                })
                .collect();
        }
    };

    let cache = app.state::<RegionLookupCache>().inner().clone();
    let database = if matches!(method, LookupMethod::LocalGeoIp) {
        let mut candidates = Vec::new();
        if let Some(path) = geo_ip_database_path {
            candidates.push(PathBuf::from(path));
        }
        if let Ok(path) = app
            .path()
            .resolve("resources/geoip.dat", BaseDirectory::Resource)
        {
            candidates.push(path);
        }
        let cache_for_load = cache.clone();
        tauri::async_runtime::spawn_blocking(move || {
            candidates
                .into_iter()
                .find_map(|path| cache_for_load.load_geoip(&path))
        })
        .await
        .ok()
        .flatten()
    } else {
        None
    };

    lookup_nodes(nodes, method, database, concurrency, &cache).await
}
