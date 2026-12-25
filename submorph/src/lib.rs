use serde_json::json;
use submorph::{
    Config, ConvertOptions, Diagnostics, Severity,
    model::{Protocol, Proxy},
    output::{links::proxy_link, mihomo::proxy_map, singbox, xray},
    parse,
    value::Value,
};
use wasm_bindgen::prelude::*;

// Never transport diagnostic messages: upstream includes names and values.
fn issues(d: &Diagnostics) -> Vec<serde_json::Value> {
    d.iter()
        .filter(|i| i.severity != Severity::Info)
        .map(|i| json!({"field": i.field, "kind": format!("{:?}", i.kind)}))
        .collect()
}

// Proxy is not serde-serializable. Materialize independent targets while the
// complete typed IR is alive. Never reparse a share link or carry source policy.
fn native_target(mut p: Proxy) -> serde_json::Value {
    let is_xray = matches!(p.protocol, Protocol::Vless { .. });
    let target = if is_xray { "xray" } else { "sing-box" };
    p.name = "proxy".into();
    // Opaque provider keys must never become arbitrary executable core options.
    let opaque: Vec<_> = p.extra.drain(..).map(|(key, _)| key).collect();
    p.variants = None;
    let cfg = Config {
        proxies: vec![p],
        ..Default::default()
    };
    let mut opts = ConvertOptions::default();
    opts.add_defaults = false;
    let mut d = Diagnostics::default();
    let render = if is_xray {
        xray::render
    } else {
        singbox::render
    };
    let output = render(&cfg, &opts, &mut d);
    let root: serde_json::Value = serde_json::from_str(&output).unwrap_or_default();
    let outbound = root["outbounds"]
        .as_array()
        .and_then(|items| items.iter().find(|o| o["tag"] == "proxy"));
    json!({"target":target, "outbound":outbound, "issues":issues(&d), "opaque":opaque})
}

#[wasm_bindgen]
pub fn parse_fragment(text: &str, max_nodes: u32, bytes: u32) -> String {
    if text.len() > bytes as usize {
        return r#"{"error":"resource_limit"}"#.into();
    }
    let Ok((cfg, parsed)) = parse(text, &Default::default()) else {
        return "null".into();
    };
    if cfg.proxies.is_empty() || cfg.proxies.len() > max_nodes as usize {
        return "null".into();
    }
    // The parser repairs dangling detours by removing them. Such a repair
    // must not turn a dependent proxy into a standalone test/export target.
    let missing_hops: std::collections::HashSet<_> = parsed
        .iter()
        .filter(|issue| issue.field.as_deref() == Some("dialer-proxy"))
        .map(|issue| issue.location.as_str())
        .collect();
    let nodes: Vec<_> = cfg
        .proxies
        .into_iter()
        .map(|mut p| {
            let mut d = Diagnostics::default();
            let chain = p.dial.detour.is_some()
                || (!missing_hops.is_empty()
                    && missing_hops.contains(submorph::diag::proxy_loc(&p.name).as_str()));
            let region = submorph::value::take(&mut p.extra, "region").map(|v| v.to_json());
            let uri = if chain { None } else { proxy_link(&p, &mut d) };
            let proxy = Value::Map(proxy_map(&p)).to_json();
            let native = (!chain).then(|| native_target(p));
            json!({"proxy":proxy, "chain":chain, "uri":uri, "region":region,
            "uriIssues":issues(&d), "native":native})
        })
        .collect();
    json!({"nodes":nodes}).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value as Json;

    #[test]
    fn uri_loss_does_not_remove_native_tcp_restriction() {
        let text = r#"{"proxies":[{"name":"test","server":"example.test","port":443,"type":"vmess","uuid":"11111111-1111-4111-8111-111111111111","udp":false,"region":"XX","vendor":42}],"dns":{"nameserver":["policy.example"]}}"#;
        let parsed: Json = serde_json::from_str(&parse_fragment(text, 1, 4096)).unwrap();
        let row = &parsed["nodes"][0];
        assert_eq!(row["native"]["outbound"]["network"], "tcp");
        assert_eq!(row["native"]["outbound"]["tag"], "proxy");
        assert_eq!(row["region"], "XX");
        assert!(row["proxy"].get("region").is_none());
        assert!(row["native"]["outbound"].get("vendor").is_none());
        assert!(!row.to_string().contains("policy.example"));
        assert!(
            row["uriIssues"]
                .as_array()
                .unwrap()
                .iter()
                .any(|i| i["field"] == "udp")
        );
    }

    #[test]
    fn chain_has_no_standalone_target() {
        let text = "proxies:\n  - {name: test, type: socks5, server: example.test, port: 1080, dialer-proxy: upstream}";
        let parsed: Json = serde_json::from_str(&parse_fragment(text, 1, 4096)).unwrap();
        let row = &parsed["nodes"][0];
        assert_eq!(row["chain"], true);
        assert!(row["uri"].is_null() && row["native"].is_null());
    }
}
