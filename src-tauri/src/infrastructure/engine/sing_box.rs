use serde_json::{Value, json};

pub(super) fn config(
    port: u16,
    outbound: Option<Value>,
    endpoint: Option<Value>,
    clash_api_port: Option<u16>,
) -> Result<Value, String> {
    if outbound.is_none() && endpoint.is_none() {
        return Err("当前节点没有可用的 sing-box 配置".to_string());
    }
    let mut outbounds = Vec::new();
    if let Some(outbound) = outbound {
        outbounds.push(outbound);
    }
    outbounds.push(json!({ "type": "direct", "tag": "direct" }));
    let mut config = json!({
        "log": { "level": "error", "timestamp": false },
        "dns": { "servers": [{ "type": "local", "tag": "dns-local" }] },
        "inbounds": [{ "type": "mixed", "tag": "test-in", "listen": "127.0.0.1", "listen_port": port }],
        "outbounds": outbounds,
        "route": { "final": "proxy", "default_domain_resolver": "dns-local" }
    });
    if let Some(mut endpoint) = endpoint {
        if endpoint["type"] == "masque-client" {
            let pem = endpoint["tls"]["client_key"]
                .as_str()
                .ok_or("WARP 缺少客户端私钥")?;
            let key = rcgen::KeyPair::from_pem(pem).map_err(|_| "WARP 客户端私钥无效")?;
            let cert = rcgen::CertificateParams::default()
                .self_signed(&key)
                .map_err(|_| "无法生成 WARP 客户端证书")?;
            endpoint["tls"]["client_certificate"] = json!(cert.pem());
        }
        config["endpoints"] = json!([endpoint]);
    }
    if let Some(api_port) = clash_api_port {
        config["experimental"] = json!({
            "clash_api": { "external_controller": format!("127.0.0.1:{api_port}") }
        });
    }
    Ok(config)
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use std::io::Write;
    use std::process::{Command, Stdio};

    #[test]
    fn bundled_sing_box_accepts_warp_client_certificate() {
        let key = rcgen::KeyPair::generate().unwrap();
        let endpoint = json!({
            "type":"masque-client","tag":"proxy","server":"127.0.0.1","server_port":443,
            "address":["10.0.0.2/32"],"version":2,"http2_connect_mode":"plain",
            "on_demand":true,"capsule_include_context_id":false,"path":"/",
            "tls":{"enabled":true,"server_name":"www.cloudflare.com","alpn":["h2"],
                "client_key":key.serialize_pem(),"certificate_public_key_sha256":["AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="]}
        });
        let cfg = config(12345, None, Some(endpoint), None).unwrap();
        let mut child = Command::new(concat!(env!("OUT_DIR"), "/sing-box.exe"))
            .args(["check", "-c", "stdin"])
            .stdin(Stdio::piped())
            .spawn()
            .unwrap();
        child
            .stdin
            .take()
            .unwrap()
            .write_all(cfg.to_string().as_bytes())
            .unwrap();
        assert!(child.wait().unwrap().success());
    }
}
