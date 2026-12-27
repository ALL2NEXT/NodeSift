use serde_json::json;
use submorph::{
    Diagnostics, Severity,
    output::{links::proxy_link, mihomo::proxy_map},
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
            // Mihomo is the only native target. Keep opaque provider keys in
            // the proxy mapping so a newer core can still consume them, while
            // reporting them separately for NodeSift's compatibility audit.
            let opaque: Vec<_> = p.extra.iter().map(|(key, _)| key.clone()).collect();
            let uri = if chain { None } else { proxy_link(&p, &mut d) };
            let proxy = Value::Map(proxy_map(&p)).to_json();
            json!({"proxy":proxy, "chain":chain, "uri":uri, "region":region,
            "uriIssues":issues(&d), "opaque":opaque})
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
        assert_eq!(row["proxy"]["udp"], false);
        assert_eq!(row["region"], "XX");
        assert!(row["proxy"].get("region").is_none());
        assert_eq!(row["proxy"]["vendor"], 42);
        assert_eq!(row["opaque"], json!(["vendor"]));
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
        assert!(row["uri"].is_null());
    }

    #[test]
    fn vless_uses_native_mihomo_mapping() {
        let id = "11111111-1111-4111-8111-111111111111";
        let plain = format!("vless://{id}@example.test:443?security=tls#a");
        let parsed: Json = serde_json::from_str(&parse_fragment(&plain, 1, 4096)).unwrap();
        assert_eq!(parsed["nodes"][0]["proxy"]["type"], "vless");
        let ws = format!("vless://{id}@example.test:443?security=tls&type=ws&path=%2Fws#a");
        let parsed: Json = serde_json::from_str(&parse_fragment(&ws, 1, 4096)).unwrap();
        assert_eq!(parsed["nodes"][0]["proxy"]["ws-opts"]["path"], "/ws");
        let xhttp = format!("vless://{id}@example.test:443?type=xhttp&path=%2Fx#a");
        let parsed: Json = serde_json::from_str(&parse_fragment(&xhttp, 1, 4096)).unwrap();
        assert_eq!(parsed["nodes"][0]["proxy"]["network"], "xhttp");
        assert_eq!(parsed["nodes"][0]["proxy"]["xhttp-opts"]["path"], "/x");
        let flow = format!("vless://{id}@example.test:443?flow=xtls-rprx-vision-udp443#a");
        let parsed: Json = serde_json::from_str(&parse_fragment(&flow, 1, 4096)).unwrap();
        assert_eq!(
            parsed["nodes"][0]["proxy"]["flow"],
            "xtls-rprx-vision-udp443"
        );
        let encrypted =
            format!("vless://{id}@example.test:443?encryption=mlkem768x25519plus.native.1rtt.k#a");
        let parsed: Json = serde_json::from_str(&parse_fragment(&encrypted, 1, 4096)).unwrap();
        assert_eq!(
            parsed["nodes"][0]["proxy"]["encryption"],
            "mlkem768x25519plus.native.1rtt.k"
        );
    }
}
