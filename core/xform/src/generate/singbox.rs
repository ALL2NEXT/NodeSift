use super::{listeners, tag};
use crate::{
    BuildOptions,
    lowering::{Destination, Outbound, Plan, Predicate, Proxy, Stream},
};
use serde_json::{Value, json};

pub(super) fn outbound(n: &Outbound<'_>) -> Value {
    let mut out = json!({"tag":n.tag,"server":n.host,"server_port":n.port});
    if let Some(udp) = n.udp {
        out["network"] = if udp {
            json!(["tcp", "udp"])
        } else {
            json!("tcp")
        };
    }
    match &n.protocol {
        Proxy::Socks(creds) | Proxy::Http(creds) => {
            if matches!(n.protocol, Proxy::Socks(_)) {
                out["type"] = json!("socks");
                out["version"] = json!("5");
            } else {
                out["type"] = json!("http");
            }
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
            out["security"] = json!(cipher);
        }
        Proxy::Trojan(password) => {
            out["type"] = json!("trojan");
            out["password"] = json!(password);
        }
        Proxy::Hysteria2(auth, obfs) => {
            out["type"] = json!("hysteria2");
            out["password"] = json!(auth);
            if let Some(p) = obfs {
                out["obfs"] = json!({"type":"salamander","password":p});
            }
        }
        Proxy::Tuic(uuid, password, cc, relay) => {
            out["type"] = json!("tuic");
            out["uuid"] = json!(uuid);
            out["password"] = json!(password);
            if let Some(c) = cc {
                out["congestion_control"] = json!(c);
            }
            if let Some(r) = relay {
                out["udp_relay_mode"] = json!(r);
            }
        }
        Proxy::AnyTls(password) => {
            out["type"] = json!("anytls");
            out["password"] = json!(password);
        }
        Proxy::Shadowsocks(method, password) => {
            out["type"] = json!("shadowsocks");
            out["method"] = json!(method);
            out["password"] = json!(password);
        }
    }
    if let Some(tls) = n.tls {
        let mut data = json!({"enabled":true});
        if let Some(sni) = &tls.server_name {
            data["server_name"] = json!(sni);
        }
        if let Some(alpn) = &tls.alpn {
            data["alpn"] = json!(alpn);
        }
        if let Some(fp) = &tls.fingerprint {
            data["utls"] = json!({"enabled":true,"fingerprint":fp});
        }
        if let Some((key, sid, _)) = n.reality {
            data["reality"] = json!({"enabled":true,"public_key":key});
            if let Some(sid) = sid {
                data["reality"]["short_id"] = json!(sid);
            }
        }
        out["tls"] = data;
    }
    if let Some(via) = &n.via {
        out["detour"] = json!(via);
    }
    match n.stream {
        Stream::Tcp | Stream::Quic => (),
        Stream::Ws(host, path) => {
            out["transport"] = json!({"type":"ws","path":path});
            if let Some(host) = host {
                out["transport"]["headers"] = json!({"Host":host});
            }
        }
        Stream::Grpc(name) => out["transport"] = json!({"type":"grpc","service_name":name}),
    }
    out
}

pub(super) fn config(plan: &Plan<'_>, opts: &BuildOptions) -> Value {
    let mut outbounds: Vec<_> = plan.nodes.iter().map(outbound).collect();
    outbounds.push(json!({"type":"direct","tag":"direct"}));
    for g in &plan.groups {
        let members: Vec<_> = g.members.iter().map(|m| tag(m, "direct", "")).collect();
        let mut group = json!({"tag":g.tag,"type":"selector","outbounds":members});
        if let crate::GroupStrategy::UrlTest {
            url,
            interval_seconds,
            tolerance_ms,
        } = g.strategy
        {
            group["type"] = json!("urltest");
            group["url"] = json!(url);
            group["interval"] = json!(format!("{interval_seconds}s"));
            group["tolerance"] = json!(tolerance_ms);
        }
        outbounds.push(group);
    }
    let mut rules = Vec::new();
    for r in &plan.rules {
        let mut rule = match &r.destination {
            Destination::Block => json!({"action":"reject"}),
            dest => json!({"action":"route","outbound":tag(dest,"direct","")}),
        };
        let (key, value) = match &r.predicate {
            Predicate::Exact(s) => ("domain", s),
            Predicate::Suffix(s) => ("domain_suffix", s),
            Predicate::Keyword(s) => ("domain_keyword", s),
            Predicate::IpCidr(s) => ("ip_cidr", s),
            Predicate::Set(id) => ("rule_set", id),
        };
        rule[key] = json!([value]);
        rules.push(rule);
    }
    let mut route = json!({});
    if matches!(plan.fallback, Destination::Block) {
        // The block outbound was removed. Reject all remaining connections as a rule.
        rules.push(json!({"network":["tcp","udp"],"action":"reject"}));
    } else {
        route["final"] = json!(tag(&plan.fallback, "direct", ""));
    }
    route["rules"] = Value::Array(rules);
    if !plan.sets.is_empty() {
        route["rule_set"] = Value::Array(
            plan.sets
                .iter()
                .map(|s| {
                    let format = if matches!(s.format, Some(crate::RuleSetFormat::SingBoxSource)) {
                        "source"
                    } else {
                        "binary"
                    };
                    json!({"tag":s.id,"type":"remote","url":s.location,"format":format})
                })
                .collect(),
        );
    }
    let mut inbounds: Vec<_> = listeners(opts)
        .map(|(kind, port)| json!({"type":kind,"listen":"127.0.0.1","listen_port":port}))
        .collect();
    if let Some(tun) = &opts.runtime.tun {
        inbounds.push(json!({"type":"tun","interface_name":tun.name,"mtu":tun.mtu,
            "address":["172.19.0.1/30"],"auto_route":false,"dns_mode":"disabled"}));
    }
    let mut config = json!({});
    config["inbounds"] = Value::Array(inbounds);
    config["outbounds"] = Value::Array(outbounds);
    config["route"] = route;
    if let Some(dns) = &opts.runtime.dns {
        let mut server =
            json!({"tag":"app-dns","server":dns.server.ip(),"server_port":dns.server.port()});
        match dns.transport {
            crate::DnsTransport::Udp => server["type"] = json!("udp"),
            crate::DnsTransport::Https => {
                server["type"] = json!("https");
                server["path"] = json!("/dns-query");
            }
        }
        config["dns"] = json!({"servers":[server],"final":"app-dns"});
        config["route"]["default_domain_resolver"] = json!("app-dns");
    }
    if let Some(dns) = plan.dns {
        config["dns"] = json!({"servers":[{"type":"udp","server":dns.servers.first()}]});
    }
    config
}
