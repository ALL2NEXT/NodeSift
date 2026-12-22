use super::{Code, Fields, Limits, ParseResult, Secret, decode, decode64};
use crate::{Credentials, Protocol, Security, TlsOptions, Transport};

pub(super) fn uuid(value: &str) -> ParseResult<Secret> {
    if !crate::ir::is_uuid(value) {
        return Err(Code::InvalidField);
    }
    Ok(Secret::new(value.to_ascii_lowercase()))
}

fn nonempty(value: String) -> ParseResult<String> {
    if value.is_empty() {
        Err(Code::InvalidField)
    } else {
        Ok(value)
    }
}

fn pair(raw: &str, limits: &Limits) -> ParseResult<(String, String)> {
    if let Some((a, b)) = raw.split_once(':') {
        return Ok((decode(a)?, decode(b)?));
    }
    let text = decode64(&decode(raw)?, limits)?;
    let (a, b) = text.split_once(':').ok_or(Code::InvalidField)?;
    Ok((a.to_owned(), b.to_owned()))
}

fn alias(fields: &mut Fields, keys: &[&str]) -> ParseResult<Option<String>> {
    let mut found = None;
    for key in keys {
        if let Some(value) = fields.remove(*key) {
            if found.replace(value).is_some() {
                return Err(Code::InvalidField);
            }
        }
    }
    Ok(found)
}

pub(super) fn shadowsocks(
    method: String,
    password: String,
    encoded: bool,
    q: &mut Fields,
) -> ParseResult<Protocol> {
    if !method
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        || (method.starts_with("2022-") && encoded)
    {
        return Err(Code::InvalidField);
    }
    Ok(Protocol::Shadowsocks {
        method: nonempty(method)?,
        password: Secret::new(nonempty(password)?),
        plugin: q.remove("plugin").map(Secret::new),
    })
}

pub(super) fn protocol(
    scheme: &str,
    user: Option<&str>,
    q: &mut Fields,
    limits: &Limits,
) -> ParseResult<Protocol> {
    let required = || user.ok_or(Code::InvalidField);
    let auth = || user.map(decode).transpose().map(|v| v.map(Secret::new));
    Ok(match scheme {
        "socks4" | "socks4a" => {
            if user.is_some_and(|u| u.strip_suffix(':').unwrap_or(u).contains(':')) {
                return Err(Code::UnsupportedParameter);
            }
            Protocol::Socks4 {
                remote_dns: scheme == "socks4a",
                user_id: user
                    .map(|u| decode(u.strip_suffix(':').unwrap_or(u)).map(Secret::new))
                    .transpose()?,
            }
        }
        "wireguard" | "wg" => Protocol::WireGuard {
            private_key: auth()?.ok_or(Code::InvalidField)?,
            public_key: Secret::new(nonempty(
                alias(q, &["publickey", "public_key", "public-key"])?.ok_or(Code::InvalidField)?,
            )?),
            pre_shared_key: alias(q, &["presharedkey", "pre_shared_key", "pre-shared-key"])?
                .map(Secret::new),
            address: q.remove("address"),
            mtu: number(q, "mtu")?,
            reserved: q.remove("reserved"),
            keepalive: number(q, "persistent_keepalive_interval")?,
        },
        "masque" => Protocol::Masque {
            profile: q.remove("profile"),
            private_key: auth()?,
            public_key: alias(q, &["public_key", "publickey", "public-key"])?.map(Secret::new),
            ip: q.remove("ip"),
            ipv6: q.remove("ipv6"),
            uri: q.remove("uri").map(Secret::new),
            vhttp: q.remove("vhttp"),
            mtu: number(q, "mtu")?,
        },
        "socks" | "socks5" | "http" | "https" | "naive" | "naive+https" => {
            let credentials = if let Some(raw) = user {
                let (username, password) = pair(raw, limits)?;
                Some(Credentials {
                    username: Secret::new(nonempty(username)?),
                    password: Secret::new(password),
                })
            } else {
                None
            };
            if scheme.starts_with("naive") {
                Protocol::Naive(credentials.ok_or(Code::InvalidField)?)
            } else if scheme.starts_with("http") {
                Protocol::Http(credentials)
            } else {
                Protocol::Socks5(credentials)
            }
        }
        "vless" => Protocol::Vless {
            uuid: uuid(&decode(required()?)?)?,
            flow: q.remove("flow"),
            encryption: q
                .remove("encryption")
                .map(nonempty)
                .transpose()?
                .map(Secret::new),
        },
        "vmess" => Protocol::Vmess {
            uuid: uuid(&decode(required()?)?)?,
            cipher: q.remove("encryption").map(nonempty).transpose()?,
            alter_id: None,
        },
        "trojan" => Protocol::Trojan {
            password: Secret::new(decode(required()?)?),
        },
        "ss" => {
            let raw = required()?;
            let (method, password) = pair(raw, limits)?;
            shadowsocks(method, password, !raw.contains(':'), q)?
        }
        "hysteria" => {
            if user.is_some() || q.remove("protocol").is_some_and(|p| p != "udp") {
                return Err(Code::UnsupportedParameter);
            }
            Protocol::Hysteria {
                auth: q.remove("auth").map(Secret::new),
                obfs: q.remove("obfs").map(Secret::new),
                up: alias(q, &["up", "upmbps"])?,
                down: alias(q, &["down", "downmbps"])?,
            }
        }
        "hy2" | "hysteria2" => {
            let obfs = q.remove("obfs");
            let obfs_password = q
                .remove("obfs-password")
                .map(nonempty)
                .transpose()?
                .map(Secret::new);
            if obfs.is_some() != obfs_password.is_some() {
                return Err(Code::InvalidField);
            }
            Protocol::Hysteria2 {
                auth: auth()?,
                obfs,
                obfs_password,
            }
        }
        "tuic" => {
            let (id, password) = required()?
                .split_once(':')
                .ok_or(Code::UnsupportedParameter)?;
            Protocol::Tuic {
                uuid: uuid(&decode(id)?)?,
                password: Secret::new(nonempty(decode(password)?)?),
                congestion_control: q.remove("congestion_control"),
                udp_relay_mode: q.remove("udp_relay_mode"),
            }
        }
        "anytls" => {
            let raw = required()?;
            let (username, password) = match raw.split_once(':') {
                Some((u, p)) => (Some(Secret::new(decode(u)?)), p),
                None => (None, raw),
            };
            Protocol::AnyTls {
                username,
                password: Secret::new(nonempty(decode(password)?)?),
            }
        }
        _ => return Err(Code::UnsupportedProtocol),
    })
}

fn number(q: &mut Fields, key: &str) -> ParseResult<Option<u16>> {
    q.remove(key)
        .map(|v| v.parse().map_err(|_| Code::InvalidField))
        .transpose()
}

fn quic(p: &Protocol) -> bool {
    matches!(
        p,
        Protocol::Tuic { .. } | Protocol::Hysteria { .. } | Protocol::Hysteria2 { .. }
    )
}

pub(super) fn transport(p: &Protocol, q: &mut Fields) -> ParseResult<Option<Transport>> {
    let kind = q.remove("type");
    let t = if quic(p) {
        if kind.is_some() {
            return Err(Code::UnsupportedTransport);
        }
        Some(Transport::Quic)
    } else {
        if !matches!(
            p,
            Protocol::Vless { .. } | Protocol::Vmess { .. } | Protocol::Trojan { .. }
        ) && kind.is_some()
        {
            return Err(Code::UnsupportedTransport);
        }
        match kind.as_deref() {
            None => None,
            Some("tcp" | "raw") => Some(Transport::Tcp),
            Some("ws" | "httpupgrade" | "xhttp" | "http") => {
                let host = q.remove("host");
                let path = q.remove("path").map(nonempty).transpose()?.map(Secret::new);
                Some(match kind.as_deref() {
                    Some("ws") => Transport::WebSocket { host, path },
                    Some("http") => Transport::Http { host, path },
                    Some("httpupgrade") => Transport::HttpUpgrade { host, path },
                    _ => Transport::XHttp {
                        host,
                        path,
                        mode: q.remove("mode"),
                    },
                })
            }
            Some("grpc") => Some(Transport::Grpc {
                service_name: q
                    .remove("serviceName")
                    .map(nonempty)
                    .transpose()?
                    .map(Secret::new),
                authority: q.remove("authority"),
                mode: q.remove("mode"),
            }),
            _ => return Err(Code::UnsupportedTransport),
        }
    };
    if q.remove("headerType").is_some_and(|h| h != "none")
        || ["path", "host", "mode", "serviceName", "authority"]
            .iter()
            .any(|k| q.contains_key(*k))
    {
        return Err(Code::UnsupportedParameter);
    }
    Ok(t)
}

fn flag(s: String) -> ParseResult<bool> {
    match s.as_str() {
        "true" | "1" => Ok(true),
        "false" | "0" => Ok(false),
        _ => Err(Code::InvalidField),
    }
}

pub(super) fn security(p: &Protocol, q: &mut Fields) -> ParseResult<Option<Security>> {
    let mode = q.remove("security");
    let required = quic(p)
        || matches!(
            p,
            Protocol::Trojan { .. }
                | Protocol::AnyTls { .. }
                | Protocol::Naive(_)
                | Protocol::Masque { .. }
        );
    let insecure = alias(q, &["insecure", "allowInsecure", "allow_insecure"])?
        .map(flag)
        .transpose()?;
    let tls = TlsOptions {
        server_name: alias(q, &["sni", "peer"])?.map(nonempty).transpose()?,
        verify_certificate: insecure.map(|x| !x),
        fingerprint: q.remove("fp").map(nonempty).transpose()?,
        alpn: q
            .remove("alpn")
            .map(|s| {
                s.split(',')
                    .map(|v| nonempty(v.trim().to_owned()))
                    .collect::<ParseResult<_>>()
            })
            .transpose()?,
        ech: q.remove("ech").map(Secret::new),
        pin_sha256: q.remove("pinSHA256").map(Secret::new),
        disable_sni: q.remove("disable_sni").map(flag).transpose()?,
    };
    if mode.as_deref() == Some("reality") {
        if !matches!(
            p,
            Protocol::Vless { .. } | Protocol::Vmess { .. } | Protocol::Trojan { .. }
        ) || insecure.is_some()
            || tls.fingerprint.is_none()
        {
            return Err(Code::SecurityConflict);
        }
        let key = nonempty(q.remove("pbk").ok_or(Code::InvalidField)?)?;
        let short_id = q.remove("sid");
        if short_id.as_ref().is_some_and(|id| {
            id.len() > 16 || id.len() % 2 != 0 || !id.bytes().all(|c| c.is_ascii_hexdigit())
        }) {
            return Err(Code::InvalidField);
        }
        return Ok(Some(Security::Reality {
            tls,
            public_key: Secret::new(key),
            short_id: short_id.map(Secret::new),
            spider_x: q.remove("spx").map(Secret::new),
        }));
    }
    if ["pbk", "sid", "spx", "tls"]
        .iter()
        .any(|k| q.contains_key(*k))
    {
        return Err(Code::SecurityConflict);
    }
    match mode.as_deref() {
        Some("tls") => Ok(Some(Security::Tls(tls))),
        None if required => Ok(Some(Security::Tls(tls))),
        None | Some("none") if !required && tls == TlsOptions::default() => {
            Ok(mode.map(|_| Security::Plain))
        }
        _ => Err(Code::SecurityConflict),
    }
}
