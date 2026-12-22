use super::{Code, Fields, Format, Names, NodeId, Result, reference};
use crate::{
    Credentials, DialOptions, Extras, NodeIr, Protocol, Secret, Security, TlsOptions, Transport,
};
use serde_json::Value;

pub(super) fn canonical_kind(kind: String, f: &mut Fields, format: Format) -> Result<String> {
    let kind = kind.to_ascii_lowercase();
    let mi = format == Format::Mihomo;
    let canonical = match kind.as_str() {
        "socks" => {
            let version = f.0.remove("version");
            let version = match version {
                Some(Value::Number(n)) => n.to_string(),
                Some(Value::String(s)) => s,
                None => "5".into(),
                _ => return Err(Code::InvalidField),
            };
            match version.as_str() {
                "4" => "socks4",
                "4a" => "socks4a",
                "5" if mi => "socks5",
                "5" => "socks",
                _ => return Err(Code::UnsupportedProtocol),
            }
        }
        "hysteria" if f.number::<u8>("version")? == Some(2) => "hysteria2",
        "hy2" => "hysteria2",
        "ss" | "shadowsocks" if mi => "ss",
        "ss" => "shadowsocks",
        "wg" => "wireguard",
        "naive+https" => "naive",
        _ => return Ok(kind),
    };
    Ok(canonical.into())
}

fn one(mut items: Vec<Value>) -> Result<Fields> {
    if items.len() != 1 {
        return Err(Code::UnsupportedParameter);
    }
    Fields::new(items.pop().ok_or(Code::InvalidField)?)
}

// Xray also accepts the older single-server/single-user envelope. Never pick one
// account or endpoint from a list of alternatives.
fn xray_settings(mut settings: Fields, kind: &str) -> Result<Fields> {
    let key = if matches!(kind, "vmess" | "vless") {
        "vnext"
    } else {
        "servers"
    };
    if settings.0.contains_key(key) {
        let server = one(settings.list(key)?)?;
        settings.done()?;
        settings = server;
    }
    if settings.0.contains_key("users") {
        for (key, value) in one(settings.list("users")?)?.0 {
            if settings.0.insert(key, value).is_some() {
                return Err(Code::InvalidField);
            }
        }
    }
    Ok(settings)
}

fn tls(mut data: Fields, format: Format, kind: &str, mode: &str) -> Result<Security> {
    let mi = format == Format::Mihomo;
    let sing = format == Format::SingBox;
    let (sni, verify) = match format {
        Format::SingBox => ("server_name", "insecure"),
        Format::Mihomo if matches!(kind, "vmess" | "vless") => ("servername", "skip-cert-verify"),
        Format::Mihomo => ("sni", "skip-cert-verify"),
        _ => ("serverName", "allowInsecure"),
    };
    let fingerprint = if sing {
        let mut u = data.object("utls")?;
        let enabled = u.flag("enabled")?.unwrap_or(false);
        let fp = if enabled {
            Some(u.required("fingerprint")?)
        } else {
            None
        };
        u.done()?;
        fp
    } else {
        data.text(if mi {
            "client-fingerprint"
        } else {
            "fingerprint"
        })?
    };
    let opts = TlsOptions {
        server_name: data.text(sni)?,
        verify_certificate: data.flag(verify)?.map(|b| !b),
        alpn: if data.0.contains_key("alpn") {
            Some(data.strings("alpn")?)
        } else {
            None
        },
        fingerprint,
        ..Default::default()
    };
    let mut reality = if sing {
        data.object("reality")?
    } else if mi {
        data.object("reality-opts")?
    } else {
        Fields::default()
    };
    let active = if sing {
        reality.flag("enabled")?.unwrap_or(false)
    } else if mi {
        !reality.0.is_empty()
    } else {
        mode == "reality"
    };
    if !active {
        reality.done()?;
        data.done()?;
        return Ok(Security::Tls(opts));
    }
    let (key, sid) = if sing {
        ("public_key", "short_id")
    } else if mi {
        ("public-key", "short-id")
    } else {
        reality = data;
        data = Fields::default();
        (
            if reality.0.contains_key("password") {
                "password"
            } else {
                "publicKey"
            },
            "shortId",
        )
    };
    let security = Security::Reality {
        tls: opts,
        public_key: Secret::new(reality.required(key)?),
        short_id: reality.text(sid)?.map(Secret::new),
        spider_x: if format == Format::Xray {
            reality.text("spiderX")?.map(Secret::new)
        } else {
            None
        },
    };
    reality.done()?;
    data.done()?;
    Ok(security)
}

fn security(f: &mut Fields, format: Format, kind: &str) -> Result<Option<Security>> {
    match format {
        Format::SingBox => {
            if !f.0.contains_key("tls") {
                return Ok(None);
            }
            let mut data = f.object("tls")?;
            if !data.flag("enabled")?.unwrap_or(false) {
                data.done()?;
                return Ok(Some(Security::Plain));
            }
            tls(data, format, kind, "tls").map(Some)
        }
        Format::Xray => match f.text("security")?.as_deref() {
            None => Ok(None),
            Some("none") => Ok(Some(Security::Plain)),
            Some(mode @ ("tls" | "reality")) => {
                tls(f.object(&format!("{mode}Settings"))?, format, kind, mode).map(Some)
            }
            _ => Err(Code::SecurityConflict),
        },
        Format::Mihomo => {
            let implicit = matches!(
                kind,
                "trojan" | "hysteria2" | "tuic" | "anytls" | "naive" | "masque"
            );
            let enabled = f.flag("tls")?;
            if implicit && enabled == Some(false) {
                return Err(Code::SecurityConflict);
            }
            if !enabled.unwrap_or(implicit) {
                return Ok(enabled.map(|_| Security::Plain));
            }
            let mut data = Fields::default();
            for key in [
                "servername",
                "sni",
                "skip-cert-verify",
                "alpn",
                "client-fingerprint",
                "reality-opts",
            ] {
                if let Some(v) = f.0.remove(key) {
                    data.0.insert(key.into(), v);
                }
            }
            tls(data, format, kind, "tls").map(Some)
        }
        _ => Err(Code::InvalidInput),
    }
}

fn transport(f: &mut Fields, format: Format, kind: &str) -> Result<Option<Transport>> {
    if matches!(kind, "hysteria2" | "tuic") {
        return Ok(Some(Transport::Quic));
    }
    let (network, mut opts) = if format == Format::SingBox {
        if !f.0.contains_key("transport") {
            return Ok(None);
        }
        let mut data = f.object("transport")?;
        (data.required("type")?, data)
    } else {
        let Some(network) = f.text("network")? else {
            return Ok(None);
        };
        let key = if format == Format::Xray {
            format!("{network}Settings")
        } else {
            format!("{network}-opts")
        };
        (network, f.object(&key)?)
    };
    let transport = match network.as_str() {
        "raw" | "tcp" => Transport::Tcp,
        "httpupgrade" => Transport::HttpUpgrade {
            host: opts.text("host")?,
            path: opts.text("path")?.map(Secret::new),
        },
        "xhttp" => Transport::XHttp {
            host: opts.text("host")?,
            path: opts.text("path")?.map(Secret::new),
            mode: opts.text("mode")?,
        },
        "ws" => {
            let mut headers = opts.object("headers")?;
            let mut host = opts.text("host")?;
            for key in ["Host", "host"] {
                if headers.0.contains_key(key) {
                    let mut entries = headers.strings(key)?;
                    if entries.len() != 1 || host.is_some() {
                        return Err(Code::InvalidField);
                    }
                    host = entries.pop();
                }
            }
            headers.done()?;
            Transport::WebSocket {
                host,
                path: opts.text("path")?.map(Secret::new),
            }
        }
        "grpc" => {
            let key = match format {
                Format::SingBox => "service_name",
                Format::Mihomo => "grpc-service-name",
                _ => "serviceName",
            };
            Transport::Grpc {
                service_name: opts.text(key)?.map(Secret::new),
                authority: opts.text("authority")?,
                mode: opts
                    .flag("multiMode")?
                    .map(|b| if b { "multi".into() } else { "gun".into() }),
            }
        }
        _ => return Err(Code::UnsupportedTransport),
    };
    opts.done()?;
    Ok(Some(transport))
}

fn protocol(f: &mut Fields, format: Format, kind: &str) -> Result<Protocol> {
    let x = format == Format::Xray;
    let mi = format == Format::Mihomo;
    let id = if x { "id" } else { "uuid" };
    Ok(match kind {
        "socks4" | "socks4a" if !x => {
            // SOCKS4 only uses a user ID. Keep unexpected passwords in
            // quarantined extras so the caller sees the export loss.
            Protocol::Socks4 {
                user_id: f.text("username")?.map(Secret::new),
                remote_dns: kind == "socks4a",
            }
        }
        "naive" if !x => Protocol::Naive(Credentials {
            username: Secret::new(f.required("username")?),
            password: Secret::new(f.required("password")?),
        }),
        "wireguard" if !x => {
            let mut addresses = f.strings(if mi { "address" } else { "local_address" })?;
            if mi && addresses.is_empty() {
                addresses.extend(f.strings("ip")?);
            }
            if mi {
                addresses.extend(f.strings("ipv6")?);
            }
            let reserved = match f.0.remove("reserved") {
                None => None,
                Some(Value::String(s)) => Some(s),
                Some(Value::Array(v)) => Some(
                    v.iter()
                        .map(|n| {
                            n.as_u64()
                                .filter(|n| *n <= 255)
                                .map(|n| n.to_string())
                                .ok_or(Code::InvalidField)
                        })
                        .collect::<Result<Vec<_>>>()?
                        .join(","),
                ),
                _ => return Err(Code::InvalidField),
            };
            Protocol::WireGuard {
                private_key: Secret::new(f.required(if mi {
                    "private-key"
                } else {
                    "private_key"
                })?),
                public_key: Secret::new(f.required(if mi {
                    "public-key"
                } else {
                    "peer_public_key"
                })?),
                pre_shared_key: f
                    .text(if mi {
                        "pre-shared-key"
                    } else {
                        "pre_shared_key"
                    })?
                    .map(Secret::new),
                address: (!addresses.is_empty()).then(|| addresses.join(",")),
                reserved,
                mtu: f.number("mtu")?,
                keepalive: f.number(if f.0.contains_key("persistent-keepalive-interval") {
                    "persistent-keepalive-interval"
                } else {
                    "persistent_keepalive_interval"
                })?,
            }
        }
        "masque" if !x => Protocol::Masque {
            profile: Some(f.text("profile")?.unwrap_or_else(|| "cloudflare".into())),
            private_key: f
                .text(if mi { "private-key" } else { "private_key" })?
                .map(Secret::new),
            public_key: f
                .text(if mi { "public-key" } else { "public_key" })?
                .map(Secret::new),
            ip: f.text("ip")?,
            ipv6: f.text("ipv6")?,
            uri: f.text("uri")?.map(Secret::new),
            vhttp: f.text("vhttp")?,
            mtu: f.number("mtu")?,
        },
        "socks" | "socks5" | "http" => {
            if kind == "socks"
                && format == Format::SingBox
                && f.text("version")?.is_some_and(|s| s != "5")
            {
                return Err(Code::UnsupportedProtocol);
            }
            let user = f.text(if x { "user" } else { "username" })?;
            let password = f.text(if x { "pass" } else { "password" })?;
            let creds = match (user, password) {
                (None, None) => None,
                (Some(u), Some(p)) => Some(Credentials {
                    username: Secret::new(u),
                    password: Secret::new(p),
                }),
                _ => return Err(Code::InvalidField),
            };
            if kind == "http" {
                Protocol::Http(creds)
            } else {
                Protocol::Socks5(creds)
            }
        }
        "vmess" => Protocol::Vmess {
            uuid: Secret::new(f.required(id)?),
            cipher: f.text(if mi { "cipher" } else { "security" })?,
            alter_id: f.number(if format == Format::SingBox {
                "alter_id"
            } else {
                "alterId"
            })?,
        },
        "vless" => Protocol::Vless {
            uuid: Secret::new(f.required(id)?),
            flow: f.text("flow")?,
            encryption: f.text("encryption")?.map(Secret::new),
        },
        "trojan" => Protocol::Trojan {
            password: Secret::new(f.required("password")?),
        },
        "shadowsocks" | "ss" => Protocol::Shadowsocks {
            method: f.required(if mi { "cipher" } else { "method" })?,
            password: Secret::new(f.required("password")?),
            plugin: f.text("plugin")?.map(Secret::new),
        },
        "hysteria2" if !x => {
            let (obfs, obfs_password) = if mi {
                (f.text("obfs")?, f.text("obfs-password")?)
            } else {
                let mut obfs = f.object("obfs")?;
                let result = (obfs.text("type")?, obfs.text("password")?);
                obfs.done()?;
                result
            };
            Protocol::Hysteria2 {
                auth: f.text("password")?.map(Secret::new),
                obfs,
                obfs_password: obfs_password.map(Secret::new),
            }
        }
        "tuic" if !x => Protocol::Tuic {
            uuid: Secret::new(f.required("uuid")?),
            password: Secret::new(f.required("password")?),
            congestion_control: f.text(if mi {
                "congestion-controller"
            } else {
                "congestion_control"
            })?,
            udp_relay_mode: f.text(if mi {
                "udp-relay-mode"
            } else {
                "udp_relay_mode"
            })?,
        },
        "anytls" if !x => Protocol::AnyTls {
            username: None,
            password: Secret::new(f.required("password")?),
        },
        _ => return Err(Code::UnsupportedProtocol),
    })
}

pub(super) fn read(
    mut fields: Fields,
    format: Format,
    kind: &str,
    id: NodeId,
    name: String,
    names: &Names,
) -> Result<NodeIr> {
    let x = format == Format::Xray;
    if matches!(
        (format, kind),
        (Format::Mihomo, "shadowsocks" | "socks")
            | (Format::Xray | Format::SingBox, "ss" | "socks5")
    ) {
        return Err(Code::UnsupportedProtocol);
    }
    let mut stream = if x {
        fields.object("streamSettings")?
    } else {
        Fields::default()
    };
    let via = match format {
        Format::Xray => {
            let mut sock = stream.object("sockopt")?;
            let via = sock.text("dialerProxy")?;
            sock.done()?;
            via
        }
        Format::SingBox => fields.text("detour")?,
        _ => fields.text("dialer-proxy")?,
    }
    .map(|tag| reference(names, &tag))
    .transpose()?;
    let udp = match format {
        Format::Mihomo => fields.flag("udp")?,
        Format::SingBox if fields.0.contains_key("network") => {
            let mut networks = fields.strings("network")?;
            networks.sort();
            if networks == ["tcp"] {
                Some(false)
            } else if networks == ["tcp", "udp"] {
                Some(true)
            } else {
                // An outbound restricted to UDP cannot become a TCP-capable node.
                return Err(Code::UnsupportedParameter);
            }
        }
        _ => None,
    };
    let mut settings = if x {
        xray_settings(fields.object("settings")?, kind)?
    } else {
        std::mem::take(&mut fields)
    };
    // Decode the protocol before its dependent options, so an unknown node
    // type cannot be misreported as a TLS or transport error.
    let protocol = protocol(&mut settings, format, kind)?;
    let f = if x { &mut stream } else { &mut settings };
    let security = security(f, format, kind)?;
    let transport = transport(f, format, kind)?;
    stream.done()?;
    let server = settings.required(if x { "address" } else { "server" })?;
    let port = settings
        .number(if format == Format::SingBox {
            "server_port"
        } else {
            "port"
        })?
        .ok_or(Code::InvalidField)?;
    let mut extras = Vec::new();
    for (prefix, rest) in [("outbound", fields), ("settings", settings)] {
        if !rest.0.is_empty() {
            let raw = serde_json::to_string(&(prefix, rest.0)).map_err(|_| Code::InvalidInput)?;
            extras.push(Extras {
                source: format,
                version: None,
                raw: Secret::new(raw),
            });
        }
    }
    Ok(NodeIr {
        id,
        name,
        source_id: None,
        server,
        port,
        udp,
        protocol,
        transport,
        security,
        dial: DialOptions { via },
        extras,
    })
}
