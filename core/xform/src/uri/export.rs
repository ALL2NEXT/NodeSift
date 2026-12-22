use super::{
    Code, Diagnostic, Limits, NodeIr, STANDARD, Secret, Security, Severity, Stage, URL_SAFE_NO_PAD,
    parse_node, server_name,
};
use crate::{Credentials, Protocol, Transport};
use base64::Engine as _;
use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
use serde_json::json;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExportStatus {
    Complete,
    Lossy,
    Invalid,
    Unsupported,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SubscriptionEncoding {
    UriLines,
    Base64,
    Base64Url,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UriExport {
    pub status: ExportStatus,
    pub uri: Option<Secret>,
    pub diagnostics: Vec<Diagnostic>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SubscriptionExport {
    /// Absent if no node could be encoded. Inspect the reports before sharing.
    pub content: Option<Secret>,
    /// One report per input, including failed nodes, in input order.
    pub reports: Vec<UriExport>,
}

pub fn export_subscription(nodes: &[NodeIr], encoding: SubscriptionEncoding) -> SubscriptionExport {
    let reports: Vec<_> = nodes
        .iter()
        .enumerate()
        .map(|(index, node)| report(node, index))
        .collect();
    let lines = reports
        .iter()
        .filter_map(|r| r.uri.as_ref().map(Secret::expose))
        .collect::<Vec<_>>()
        .join("\n");
    let content = (!lines.is_empty()).then(|| {
        Secret::new(match encoding {
            SubscriptionEncoding::UriLines => lines,
            SubscriptionEncoding::Base64 => STANDARD.encode(lines),
            SubscriptionEncoding::Base64Url => URL_SAFE_NO_PAD.encode(lines),
        })
    });
    SubscriptionExport { content, reports }
}

pub fn export_uri(node: &NodeIr) -> UriExport {
    report(node, 0)
}

fn report(node: &NodeIr, index: usize) -> UriExport {
    let issue = |code, severity, field: &str| Diagnostic {
        path: Some(format!("nodes[{index}].{field}")),
        node_index: Some(index),
        ..Diagnostic::new(code, severity, Stage::Export)
    };
    let mut diagnostics = Vec::new();
    let (status, uri) = match encode(node) {
        Err((code, field)) => {
            diagnostics.push(issue(code, Severity::Error, field));
            let status = if matches!(
                code,
                Code::UnsupportedProtocol | Code::UnsupportedParameter | Code::UnsupportedTransport
            ) {
                ExportStatus::Unsupported
            } else {
                ExportStatus::Invalid
            };
            (status, None)
        }
        Ok(link) => {
            for (omitted, field) in [
                (node.udp.is_some(), "udp"),
                (!node.extras.is_empty(), "extras"),
            ] {
                if omitted {
                    diagnostics.push(issue(Code::FieldOmitted, Severity::Warning, field));
                }
            }
            let status = if diagnostics.is_empty() {
                ExportStatus::Complete
            } else {
                ExportStatus::Lossy
            };
            if matches!(&node.security,Some(Security::Tls(t)) if t.verify_certificate==Some(false))
            {
                diagnostics.push(issue(
                    Code::VerificationDisabled,
                    Severity::Warning,
                    "security.tls.verify_certificate",
                ));
            }
            (status, Some(Secret::new(link)))
        }
    };
    UriExport {
        status,
        uri,
        diagnostics,
    }
}

type Result<T> = std::result::Result<T, (Code, &'static str)>;

fn escape(s: &str) -> String {
    const SET: &percent_encoding::AsciiSet = &NON_ALPHANUMERIC
        .remove(b'-')
        .remove(b'.')
        .remove(b'_')
        .remove(b'~');
    utf8_percent_encode(s, SET).to_string()
}

fn credentials(c: &Credentials) -> String {
    format!(
        "{}:{}",
        escape(c.username.expose()),
        escape(c.password.expose())
    )
}

#[derive(Default)]
struct Query(Vec<(&'static str, String)>);

impl Query {
    fn put(&mut self, key: &'static str, value: impl Into<String>) {
        self.0.push((key, value.into()));
    }
    fn optional(&mut self, key: &'static str, value: &Option<impl ToString>) {
        if let Some(v) = value {
            self.put(key, v.to_string());
        }
    }
    fn secret(&mut self, key: &'static str, value: &Option<Secret>) {
        if let Some(v) = value {
            self.put(key, v.expose());
        }
    }
    fn stream(&mut self, node: &NodeIr) {
        use Transport::*;
        match &node.transport {
            None | Some(Quic) => {}
            Some(Tcp) => {
                if matches!(
                    node.protocol,
                    Protocol::Vless { .. } | Protocol::Vmess { .. } | Protocol::Trojan { .. }
                ) {
                    self.put("type", "tcp");
                }
            }
            Some(Grpc {
                service_name,
                authority,
                mode,
            }) => {
                self.put("type", "grpc");
                self.secret("serviceName", service_name);
                self.optional("authority", authority);
                self.optional("mode", mode);
            }
            Some(
                t @ (WebSocket { host, path }
                | Http { host, path }
                | HttpUpgrade { host, path }
                | XHttp { host, path, .. }),
            ) => {
                let kind = match t {
                    WebSocket { .. } => "ws",
                    Http { .. } => "http",
                    XHttp { mode, .. } => {
                        self.optional("mode", mode);
                        "xhttp"
                    }
                    _ => "httpupgrade",
                };
                self.put("type", kind);
                self.optional("host", host);
                self.secret("path", path);
            }
        }
        let tls = match &node.security {
            None => return,
            Some(Security::Plain) => {
                self.put("security", "none");
                return;
            }
            Some(Security::Tls(tls)) => {
                if matches!(
                    node.protocol,
                    Protocol::Vless { .. }
                        | Protocol::Vmess { .. }
                        | Protocol::Trojan { .. }
                        | Protocol::Shadowsocks { .. }
                        | Protocol::Socks5(_)
                ) {
                    self.put("security", "tls");
                }
                tls
            }
            Some(Security::Reality {
                tls,
                public_key,
                short_id,
                spider_x,
            }) => {
                self.put("security", "reality");
                self.put("pbk", public_key.expose());
                self.secret("sid", short_id);
                self.secret("spx", spider_x);
                tls
            }
        };
        self.optional("sni", &tls.server_name);
        if let Some(verify) = tls.verify_certificate {
            self.put("allowInsecure", if verify { "0" } else { "1" });
        }
        self.optional("fp", &tls.fingerprint);
        if let Some(alpn) = &tls.alpn {
            self.put("alpn", alpn.join(","));
        }
        self.secret("ech", &tls.ech);
        self.secret("pinSHA256", &tls.pin_sha256);
        self.optional("disable_sni", &tls.disable_sni);
    }
}

fn encode(n: &NodeIr) -> Result<String> {
    if n.dial.via.is_some() {
        return Err((Code::UnsupportedParameter, "dial.via"));
    }
    if n.name.trim().is_empty() || n.name.chars().any(char::is_control) {
        return Err((Code::InvalidField, "name"));
    }
    if n.port == 0 {
        return Err((Code::InvalidField, "port"));
    }
    let server = server_name(&n.server).map_err(|c| (c, "server"))?;
    crate::validate::check_connection(n).map_err(|c| (c, "protocol"))?;
    let mut q = Query::default();
    q.stream(n);
    let link = match &n.protocol {
        Protocol::Vmess {
            uuid,
            cipher,
            alter_id,
        } => {
            let mut v = json!({"v":"2","ps":n.name,"add":server,"port":n.port,"id":uuid.expose(),"aid":alter_id.unwrap_or(0),"scy":cipher.as_deref().unwrap_or("auto")});
            for (key, value) in q.0 {
                let field = match key {
                    "type" => "net",
                    "serviceName" => "path",
                    "authority" => "host",
                    "mode" if matches!(n.transport, Some(Transport::Grpc { .. })) => "type",
                    "security" => "tls",
                    "host" | "path" | "fp" | "sni" | "alpn" | "allowInsecure" => key,
                    _ => return Err((Code::UnsupportedParameter, key)),
                };
                v[field] = value.into();
            }
            format!("vmess://{}", STANDARD.encode(v.to_string()))
        }
        _ => {
            let (scheme, user) = authority(n, &mut q)?;
            let host = if server.contains(':') {
                format!("[{server}]")
            } else {
                server
            };
            let mut s = format!("{scheme}://");
            if !user.is_empty() {
                s.push_str(&user);
                s.push('@');
            }
            s.push_str(&format!("{host}:{}", n.port));
            for (i, (key, value)) in q.0.iter().enumerate() {
                s.push(if i == 0 { '?' } else { '&' });
                s.push_str(key);
                s.push('=');
                s.push_str(&escape(value));
            }
            s.push('#');
            s.push_str(&escape(&n.name));
            s
        }
    };
    // Never emit a link that changes a known connection field on re-import.
    let parsed = parse_node(&link, &Limits::default()).map_err(|c| (c, "uri"))?;
    let mut expected = n.clone();
    expected.extras.clear();
    expected.udp = None;
    let fingerprint = |n| crate::fingerprint(n).map_err(|e| (e.code, "uri"));
    if parsed.name != expected.name || fingerprint(&parsed)? != fingerprint(&expected)? {
        return Err((Code::UnsupportedParameter, "uri"));
    }
    Ok(link)
}

fn authority(n: &NodeIr, q: &mut Query) -> Result<(&'static str, String)> {
    use Protocol::*;
    let auth = |v: &Option<Secret>| v.as_ref().map(|v| escape(v.expose())).unwrap_or_default();
    Ok(match &n.protocol {
        Http(c) | Socks5(c) => {
            let scheme = if matches!(n.protocol, Socks5(_)) {
                "socks5"
            } else if matches!(n.security, Some(Security::Tls(_))) {
                "https"
            } else {
                "http"
            };
            (scheme, c.as_ref().map(credentials).unwrap_or_default())
        }
        Socks4 {
            user_id,
            remote_dns,
        } => (
            if *remote_dns { "socks4a" } else { "socks4" },
            auth(user_id),
        ),
        Naive(c) => ("naive+https", credentials(c)),
        Vless {
            uuid,
            flow,
            encryption,
        } => {
            q.optional("flow", flow);
            q.secret("encryption", encryption);
            ("vless", escape(uuid.expose()))
        }
        Trojan { password } => ("trojan", escape(password.expose())),
        Shadowsocks {
            method,
            password,
            plugin,
        } => {
            q.secret("plugin", plugin);
            let user = if method.starts_with("2022-") {
                format!("{}:{}", escape(method), escape(password.expose()))
            } else {
                URL_SAFE_NO_PAD.encode(format!("{method}:{}", password.expose()))
            };
            ("ss", user)
        }
        Hysteria {
            auth,
            obfs,
            up,
            down,
        } => {
            q.secret("auth", auth);
            q.secret("obfs", obfs);
            q.optional("up", up);
            q.optional("down", down);
            ("hysteria", String::new())
        }
        Hysteria2 {
            auth: password,
            obfs,
            obfs_password,
        } => {
            q.optional("obfs", obfs);
            q.secret("obfs-password", obfs_password);
            ("hysteria2", auth(password))
        }
        Tuic {
            uuid,
            password,
            congestion_control,
            udp_relay_mode,
        } => {
            q.optional("congestion_control", congestion_control);
            q.optional("udp_relay_mode", udp_relay_mode);
            (
                "tuic",
                format!("{}:{}", escape(uuid.expose()), escape(password.expose())),
            )
        }
        AnyTls { username, password } => {
            let prefix = username
                .as_ref()
                .map(|u| format!("{}:", escape(u.expose())))
                .unwrap_or_default();
            ("anytls", format!("{prefix}{}", escape(password.expose())))
        }
        WireGuard {
            private_key,
            public_key,
            pre_shared_key,
            address,
            mtu,
            reserved,
            keepalive,
        } => {
            q.put("publickey", public_key.expose());
            q.secret("presharedkey", pre_shared_key);
            q.optional("address", address);
            q.optional("mtu", mtu);
            q.optional("reserved", reserved);
            q.optional("persistent_keepalive_interval", keepalive);
            ("wireguard", escape(private_key.expose()))
        }
        Masque {
            profile,
            private_key,
            public_key,
            ip,
            ipv6,
            uri,
            vhttp,
            mtu,
        } => {
            let profile = profile
                .as_deref()
                .filter(|p| !p.trim().is_empty())
                .ok_or((Code::InvalidField, "protocol.profile"))?;
            if profile != "standard"
                && (auth(private_key).is_empty() || auth(public_key).is_empty())
            {
                return Err((Code::InvalidField, "protocol.keys"));
            }
            if ip.as_deref().unwrap_or("").is_empty() && ipv6.as_deref().unwrap_or("").is_empty() {
                return Err((Code::InvalidField, "protocol.ip"));
            }
            q.put("profile", profile);
            q.secret("public_key", public_key);
            q.optional("ip", ip);
            q.optional("ipv6", ipv6);
            q.secret("uri", uri);
            q.optional("vhttp", vhttp);
            q.optional("mtu", mtu);
            ("masque", auth(private_key))
        }
        Vmess { .. } => return Err((Code::UnsupportedProtocol, "protocol")),
    })
}
