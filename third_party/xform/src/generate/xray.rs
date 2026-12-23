use super::{listeners, tag};
use crate::{
    BuildOptions,
    lowering::{Outbound, Plan, Predicate, Proxy, Stream},
};
use serde_json::{Value, json};

pub(super) fn outbound(n: &Outbound<'_>) -> Option<Value> {
    let mut settings = json!({"address":n.host,"port":n.port});
    let protocol = match &n.protocol {
        Proxy::Socks(creds) | Proxy::Http(creds) => {
            if let Some(c) = creds {
                settings["user"] = json!(c.username);
                settings["pass"] = json!(c.password);
            }
            if matches!(n.protocol, Proxy::Socks(_)) {
                "socks"
            } else {
                "http"
            }
        }
        Proxy::Vless(id, flow) => {
            settings["id"] = json!(id);
            settings["encryption"] = json!("none");
            if let Some(flow) = flow {
                settings["flow"] = json!(flow);
            }
            "vless"
        }
        Proxy::Vmess(id, cipher) => {
            settings["id"] = json!(id);
            settings["security"] = json!(cipher);
            "vmess"
        }
        Proxy::Trojan(password) => {
            settings["password"] = json!(password);
            "trojan"
        }
        Proxy::Hysteria2(..) | Proxy::Tuic(..) | Proxy::AnyTls(..) => return None,
        Proxy::Shadowsocks(method, password) => {
            settings["method"] = json!(method);
            settings["password"] = json!(password);
            "shadowsocks"
        }
    };
    let mut stream = match n.stream {
        Stream::Quic => return None,
        Stream::Tcp => json!({"network":"raw"}),
        Stream::Ws(host, path) => {
            let mut data = json!({"network":"ws","wsSettings":{"path":path}});
            if let Some(host) = host {
                data["wsSettings"]["host"] = json!(host);
            }
            data
        }
        Stream::Grpc(name) => json!({"network":"grpc","grpcSettings":{"serviceName":name}}),
    };
    if let Some(tls) = n.tls {
        stream["security"] = json!("tls");
        let mut data = json!({});
        if let Some(sni) = &tls.server_name {
            data["serverName"] = json!(sni);
        }
        if let Some(alpn) = &tls.alpn {
            data["alpn"] = json!(alpn);
        }
        if let Some(fp) = &tls.fingerprint {
            data["fingerprint"] = json!(fp);
        }
        if let Some((key, sid, spider)) = n.reality {
            stream["security"] = json!("reality");
            data["password"] = json!(key);
            if let Some(sid) = sid {
                data["shortId"] = json!(sid);
            }
            if let Some(path) = spider {
                data["spiderX"] = json!(path);
            }
            stream["realitySettings"] = data;
        } else {
            stream["tlsSettings"] = data;
        }
    }
    if let Some(via) = &n.via {
        stream["sockopt"] = json!({"dialerProxy":via});
    }
    let mut node = json!({"tag":n.tag,"protocol":protocol});
    node["settings"] = settings;
    node["streamSettings"] = stream;
    Some(node)
}

pub(super) fn config(plan: &Plan<'_>, opts: &BuildOptions) -> Option<Value> {
    let mut outbounds: Vec<_> = plan.nodes.iter().map(outbound).collect::<Option<_>>()?;
    let mut direct = json!({"protocol":"freedom","tag":"direct"});
    if opts.runtime.dns.is_some() {
        direct["streamSettings"] = json!({"sockopt":{"domainStrategy":"ForceIP"}});
    }
    outbounds.push(direct);
    outbounds.push(json!({"protocol":"blackhole","tag":"block"}));
    // Xray takes the first outbound when no rule matches.
    let default = tag(&plan.fallback, "direct", "block");
    outbounds.sort_by_key(|o| o.get("tag").and_then(Value::as_str) != Some(default));
    let mut rules: Vec<_> = plan
        .rules
        .iter()
        .map(|r| {
            let mut rule =
                json!({"type":"field","outboundTag":tag(&r.destination,"direct","block")});
            let (key, value) = match &r.predicate {
                Predicate::Exact(s) => ("domain", format!("full:{s}")),
                Predicate::Suffix(s) => ("domain", format!("domain:{s}")),
                Predicate::Keyword(s) => ("domain", format!("keyword:{s}")),
                Predicate::IpCidr(s) => ("ip", s.clone()),
                Predicate::Set(_) => return None,
            };
            rule[key] = json!([value]);
            Some(rule)
        })
        .collect::<Option<_>>()?;
    let mut inbounds: Vec<_> = listeners(opts)
        .map(|(kind, port)| json!({"protocol":kind,"listen":"127.0.0.1","port":port,"settings":{}}))
        .collect();
    if let Some(tun) = &opts.runtime.tun {
        inbounds.push(json!({"protocol":"tun","settings":{"name":tun.name,"mtu":tun.mtu}}));
    }
    if opts.runtime.dns.is_some() {
        // Route the internal DNS client explicitly to avoid recursion via a proxy.
        rules.insert(
            0,
            json!({"type":"field","inboundTag":["app-dns"],"outboundTag":"direct"}),
        );
    }
    let mut config = json!({"routing":{"domainStrategy":"AsIs"}});
    config["inbounds"] = Value::Array(inbounds);
    config["outbounds"] = Value::Array(outbounds);
    config["routing"]["rules"] = Value::Array(rules);
    if let Some(dns) = &opts.runtime.dns {
        let server = match dns.transport {
            crate::DnsTransport::Udp => json!({"address":dns.server.ip(),"port":dns.server.port()}),
            crate::DnsTransport::Https => json!(format!("https+local://{}/dns-query", dns.server)),
        };
        config["dns"] = json!({"tag":"app-dns","servers":[server],"disableFallback":true});
    }
    if let Some(dns) = plan.dns {
        config["dns"] = json!({"servers":dns.servers});
    }
    Some(config)
}
