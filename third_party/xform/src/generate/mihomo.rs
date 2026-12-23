use super::{listeners, tag};
use crate::{
    BuildOptions,
    lowering::{Outbound, Plan, Predicate, Proxy, Stream},
};
use serde_json::{Value, json};

pub(super) fn outbound(n: &Outbound<'_>) -> Value {
    let mut out = json!({"name":n.tag,"server":n.host,"port":n.port});
    if let Some(udp) = n.udp {
        out["udp"] = json!(udp);
    }
    match &n.protocol {
        Proxy::Socks(creds) | Proxy::Http(creds) => {
            out["type"] = if matches!(n.protocol, Proxy::Socks(_)) {
                json!("socks5")
            } else {
                json!("http")
            };
            if let Some(c) = creds {
                out["username"] = json!(c.username);
                out["password"] = json!(c.password);
            }
        }
        Proxy::Vless(id, flow) => {
            out["type"] = json!("vless");
            out["uuid"] = json!(id);
            if let Some(flow) = flow {
                out["flow"] = json!(flow);
            }
        }
        Proxy::Vmess(id, cipher) => {
            out["type"] = json!("vmess");
            out["uuid"] = json!(id);
            out["cipher"] = json!(cipher);
            out["alterId"] = json!(0);
        }
        Proxy::Trojan(password) => {
            out["type"] = json!("trojan");
            out["password"] = json!(password);
        }
        Proxy::Hysteria2(auth, obfs) => {
            out["type"] = json!("hysteria2");
            out["password"] = json!(auth);
            if let Some(p) = obfs {
                out["obfs"] = json!("salamander");
                out["obfs-password"] = json!(p);
            }
        }
        Proxy::Tuic(uuid, password, cc, relay) => {
            out["type"] = json!("tuic");
            out["uuid"] = json!(uuid);
            out["password"] = json!(password);
            if let Some(c) = cc {
                out["congestion-controller"] = json!(c);
            }
            if let Some(r) = relay {
                out["udp-relay-mode"] = json!(r);
            }
        }
        Proxy::AnyTls(password) => {
            out["type"] = json!("anytls");
            out["password"] = json!(password);
        }
        Proxy::Shadowsocks(method, password) => {
            out["type"] = json!("ss");
            out["cipher"] = json!(method);
            out["password"] = json!(password);
        }
    }
    if let Some(tls) = n.tls {
        if matches!(
            n.protocol,
            Proxy::Http(_) | Proxy::Vmess(..) | Proxy::Vless(..)
        ) {
            out["tls"] = json!(true);
        }
        if let Some(fp) = &tls.fingerprint {
            out["client-fingerprint"] = json!(fp);
        }
        if let Some((key, sid, _)) = n.reality {
            out["reality-opts"] = json!({"public-key":key});
            if let Some(sid) = sid {
                out["reality-opts"]["short-id"] = json!(sid);
            }
        }
        if let Some(sni) = &tls.server_name {
            let key = if matches!(n.protocol, Proxy::Vmess(..) | Proxy::Vless(..)) {
                "servername"
            } else {
                "sni"
            };
            out[key] = json!(sni);
        }
        if let Some(alpn) = &tls.alpn {
            out["alpn"] = json!(alpn);
        }
    }
    if let Some(via) = &n.via {
        out["dialer-proxy"] = json!(via);
    }
    match n.stream {
        Stream::Tcp | Stream::Quic => (),
        Stream::Ws(host, path) => {
            out["network"] = json!("ws");
            out["ws-opts"] = json!({"path":path});
            if let Some(host) = host {
                out["ws-opts"]["headers"] = json!({"Host":host});
            }
        }
        Stream::Grpc(name) => {
            out["network"] = json!("grpc");
            out["grpc-opts"] = json!({"grpc-service-name":name});
        }
    }
    out
}

pub(super) fn config(plan: &Plan<'_>, opts: &BuildOptions) -> Value {
    let proxies: Vec<_> = plan.nodes.iter().map(outbound).collect();
    let mut rules: Vec<_> = plan
        .rules
        .iter()
        .map(|r| {
            let (kind, value) = match &r.predicate {
                Predicate::Exact(s) => ("DOMAIN", s),
                Predicate::Suffix(s) => ("DOMAIN-SUFFIX", s),
                Predicate::Keyword(s) => ("DOMAIN-KEYWORD", s),
                Predicate::IpCidr(s) => {
                    let kind = if s.contains(':') {
                        "IP-CIDR6"
                    } else {
                        "IP-CIDR"
                    };
                    return format!(
                        "{kind},{s},{},no-resolve",
                        tag(&r.destination, "DIRECT", "REJECT")
                    );
                }
                Predicate::Set(id) => ("RULE-SET", id),
            };
            format!(
                "{kind},{},{}",
                value,
                tag(&r.destination, "DIRECT", "REJECT")
            )
        })
        .collect();
    rules.push(format!("MATCH,{}", tag(&plan.fallback, "DIRECT", "REJECT")));
    let mut config = json!({"allow-lan":false,"mode":"rule"});
    config["proxies"] = Value::Array(proxies);
    config["rules"] = Value::Array(rules.into_iter().map(Value::String).collect());
    if !plan.groups.is_empty() {
        config["proxy-groups"] = Value::Array(
            plan.groups
                .iter()
                .map(|g| {
                    let members: Vec<_> = g
                        .members
                        .iter()
                        .map(|m| tag(m, "DIRECT", "REJECT"))
                        .collect();
                    let mut group = json!({"name":g.tag,"type":"select","proxies":members});
                    use crate::GroupStrategy::*;
                    if let UrlTest {
                        url,
                        interval_seconds,
                        ..
                    }
                    | Fallback {
                        url,
                        interval_seconds,
                    }
                    | LoadBalance {
                        url,
                        interval_seconds,
                    } = g.strategy
                    {
                        group["url"] = json!(url);
                        group["interval"] = json!(interval_seconds);
                        match g.strategy {
                            UrlTest { tolerance_ms, .. } => {
                                group["type"] = json!("url-test");
                                group["tolerance"] = json!(tolerance_ms);
                            }
                            Fallback { .. } => group["type"] = json!("fallback"),
                            LoadBalance { .. } => {
                                group["type"] = json!("load-balance");
                                group["strategy"] = json!("round-robin");
                            }
                            Select => (),
                        }
                    }
                    if !g.providers.is_empty() {
                        group["use"] = json!(g.providers);
                    }
                    group
                })
                .collect(),
        );
    }
    if let Some(dns) = plan.dns {
        config["dns"] = json!({"enable":true,"nameserver":dns.servers});
    }
    for provider in plan.providers {
        let mut entry = json!({"type":"http","url":provider.location});
        if let Some(seconds) = provider.interval_seconds {
            entry["interval"] = json!(seconds);
        }
        config["proxy-providers"][provider.id.0.as_str()] = entry;
    }
    for set in plan.sets {
        let mut entry =
            json!({"type":"http","behavior":"domain","format":"yaml","url":set.location});
        if let Some(crate::RuleSetFormat::MihomoDomainYaml {
            interval_seconds: Some(seconds),
        }) = &set.format
        {
            entry["interval"] = json!(seconds);
        }
        config["rule-providers"][set.id.0.as_str()] = entry;
    }
    for (kind, port) in listeners(opts) {
        config[match kind {
            "socks" => "socks-port",
            "mixed" => "mixed-port",
            _ => "port",
        }] = json!(port);
    }
    if let Some(tun) = &opts.runtime.tun {
        config["tun"] = json!({"enable":true,"device":tun.name,"mtu":tun.mtu,
            "auto-route":false,"auto-detect-interface":false,"auto-redirect":false,"dns-hijack":[]});
    }
    if let Some(dns) = &opts.runtime.dns {
        let server = match dns.transport {
            crate::DnsTransport::Udp => format!("udp://{}", dns.server),
            crate::DnsTransport::Https => format!("https://{}/dns-query", dns.server),
        };
        let mode = if dns.fake_ip { "fake-ip" } else { "redir-host" };
        config["dns"] = json!({"enable":true,"enhanced-mode":mode,"nameserver":[server],
            "proxy-server-nameserver":[server],"default-nameserver":[server],"fallback":[]});
    }
    config
}
