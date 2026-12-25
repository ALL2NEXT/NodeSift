use serde_json::json;
use submorph::{
    Diagnostics,
    output::{links::proxy_link, mihomo::proxy_map},
    parse,
    value::Value,
};
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub fn parse_fragment(text: &str, max_nodes: u32, bytes: u32) -> String {
    if text.len() > bytes as usize {
        return r#"{"error":"resource_limit"}"#.into();
    }
    let Ok((cfg, _)) = parse(text, &Default::default()) else {
        return "null".into();
    };
    if cfg.proxies.is_empty() || cfg.proxies.len() > max_nodes as usize {
        return "null".into();
    }
    let nodes: Vec<_> = cfg.proxies.iter().map(|p| {
        let mut d = Diagnostics::default();
        let chain = p.dial.detour.is_some();
        let uri = if chain { None } else { proxy_link(p, &mut d) };
        json!({"proxy":Value::Map(proxy_map(p)).to_json(),"chain":chain,"uri":uri,
            "warnings":d.iter().filter(|i| !matches!(i.severity, submorph::Severity::Info)).count()})
    }).collect();
    json!({"nodes":nodes}).to_string()
}
