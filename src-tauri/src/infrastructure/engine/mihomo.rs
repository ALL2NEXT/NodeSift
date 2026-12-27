use serde_json::{Value, json};

pub(super) fn config(
    port: u16,
    proxy: Option<Value>,
    clash_api_port: Option<u16>,
) -> Result<Value, String> {
    let proxy = proxy.ok_or_else(|| "当前节点没有可用的 Mihomo 配置".to_string())?;
    let mut config = json!({
        "mixed-port": port,
        "allow-lan": false,
        "mode": "rule",
        "log-level": "error",
        "ipv6": true,
        "unified-delay": false,
        "find-process-mode": "off",
        "geodata-mode": false,
        "geo-auto-update": false,
        "profile": {
            "store-selected": false,
            "store-fake-ip": false
        },
        "dns": { "enable": false },
        "proxies": [proxy],
        "rules": ["MATCH,proxy"]
    });
    if let Some(api_port) = clash_api_port {
        config["external-controller"] = json!(format!("127.0.0.1:{api_port}"));
    }
    Ok(config)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn minimal_config_routes_through_the_test_proxy_and_optionally_opens_clash_api() {
        let proxy = json!({
            "name": "proxy",
            "type": "socks5",
            "server": "127.0.0.1",
            "port": 1080
        });
        let plain = config(1234, Some(proxy.clone()), None).unwrap();
        assert_eq!(plain["mixed-port"], 1234);
        assert_eq!(plain["proxies"][0], proxy);
        assert_eq!(plain["rules"][0], "MATCH,proxy");
        assert_eq!(plain["unified-delay"], false);
        assert!(plain.get("external-controller").is_none());

        let with_api = config(1234, Some(proxy), Some(5678)).unwrap();
        assert_eq!(with_api["external-controller"], "127.0.0.1:5678");
        assert!(config(1234, None, None).is_err());
    }
}
