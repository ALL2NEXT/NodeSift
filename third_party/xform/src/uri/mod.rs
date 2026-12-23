pub(crate) mod export;
mod options;
mod vmess;

use crate::{
    Diagnostic, DiagnosticCode as Code, Error, Extras, Format, Limits, NodeId, NodeIr, Parsed,
    Profile, Secret, Security, Severity, Stage,
};
use base64::{
    Engine as _,
    engine::general_purpose::{STANDARD, STANDARD_NO_PAD, URL_SAFE, URL_SAFE_NO_PAD},
};
use percent_encoding::percent_decode_str;
use std::{
    collections::BTreeMap,
    net::{IpAddr, Ipv6Addr},
};

type Fields = BTreeMap<String, String>;
type ParseResult<T> = Result<T, Code>;

pub(crate) fn decode64(input: &str, limits: &Limits) -> ParseResult<String> {
    let len = input.trim_end_matches('=').len();
    if len == 0 || input.len() - len > 2 || len % 4 == 1 {
        return Err(Code::InvalidInput);
    }
    // Check the exact decoded size before the decoder allocates a buffer.
    if len / 4 * 3 + (len % 4 * 3 / 4) > limits.max_decoded_bytes {
        return Err(Code::ResourceLimit);
    }
    let engine = match (input.contains(['-', '_']), input.ends_with('=')) {
        (false, false) => STANDARD_NO_PAD,
        (false, true) => STANDARD,
        (true, false) => URL_SAFE_NO_PAD,
        (true, true) => URL_SAFE,
    };
    let bytes = engine.decode(input).map_err(|_| Code::InvalidInput)?;
    String::from_utf8(bytes).map_err(|_| Code::InvalidInput)
}

fn looks_like_uri(input: &str) -> bool {
    input.lines().any(|line| {
        line.trim().split_once("://").is_some_and(|(scheme, _)| {
            !scheme.is_empty()
                && scheme
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'-' | b'.'))
        })
    })
}

pub(crate) fn parse_list(
    input: &str,
    hint: Option<Format>,
    limits: &Limits,
) -> Result<Parsed, Error> {
    let decoded;
    let (format, list) = if looks_like_uri(input) {
        (Format::Uri, input)
    } else {
        let compact: String = input.chars().filter(|c| !c.is_ascii_whitespace()).collect();
        decoded = match decode64(&compact, limits) {
            Ok(s) if looks_like_uri(s.trim_start_matches('\u{feff}')) => s,
            Err(Code::ResourceLimit) => return Err(Error::new(Code::ResourceLimit, Stage::Detect)),
            _ if matches!(hint, Some(Format::Uri | Format::Base64)) => {
                return Err(Error::new(Code::InvalidInput, Stage::Parse));
            }
            _ => return Err(Error::new(Code::UnknownFormat, Stage::Detect)),
        };
        (Format::Base64, decoded.trim_start_matches('\u{feff}'))
    };
    if hint.is_some_and(|expected| expected != format) {
        return Err(Error::new(Code::FormatMismatch, Stage::Detect));
    }
    let mut profile = Profile::default();
    let mut diagnostics = Vec::new();
    for (line_no, line) in list.lines().enumerate() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let index = profile.nodes.len();
        let at_line = |code, severity| Diagnostic {
            path: Some(format!("lines[{}]", line_no + 1)),
            node_index: Some(index),
            ..Diagnostic::new(code, severity, Stage::Parse)
        };
        let result = if index >= limits.max_nodes {
            Err(Code::ResourceLimit)
        } else {
            parse_node(line, limits)
        };
        let mut node = match result {
            Ok(node) => node,
            Err(code) => {
                diagnostics.push(at_line(code, Severity::Fatal));
                return Err(Error { code, diagnostics });
            }
        };
        node.id = NodeId(format!("node-{}", index + 1));
        if !node.extras.is_empty() {
            diagnostics.push(at_line(Code::OpaqueExtras, Severity::Warning));
        }
        if matches!(&node.security, Some(Security::Tls(tls)) if tls.verify_certificate == Some(false))
        {
            diagnostics.push(at_line(Code::VerificationDisabled, Severity::Warning));
        }
        profile.nodes.push(node);
    }
    Ok(Parsed {
        format,
        profile,
        diagnostics,
    })
}

fn decode(s: &str) -> ParseResult<String> {
    let mut bytes = s.bytes();
    while let Some(b) = bytes.next() {
        if b == b'%' && !(0..2).all(|_| bytes.next().is_some_and(|c| c.is_ascii_hexdigit())) {
            return Err(Code::InvalidField);
        }
    }
    let value = percent_decode_str(s)
        .decode_utf8()
        .map_err(|_| Code::InvalidField)?;
    if value.chars().any(char::is_control) {
        return Err(Code::InvalidField);
    }
    Ok(value.into_owned())
}

fn fields(query: &str) -> ParseResult<Fields> {
    let mut result = Fields::new();
    for pair in query.split('&').filter(|s| !s.is_empty()) {
        let (key, value) = pair.split_once('=').ok_or(Code::InvalidField)?;
        let key = decode(key)?;
        if key.is_empty() || result.insert(key, decode(value)?).is_some() {
            return Err(Code::InvalidField);
        }
    }
    Ok(result)
}

fn server_name(host: &str) -> ParseResult<String> {
    if let Ok(ip) = host.parse::<IpAddr>() {
        return Ok(ip.to_string());
    }
    let name = host.strip_suffix('.').unwrap_or(host);
    if name.len() > 253
        || name.bytes().all(|b| b == b'.' || b.is_ascii_digit())
        || name.split('.').any(|label| {
            label.is_empty()
                || label.len() > 63
                || label.starts_with('-')
                || label.ends_with('-')
                || !label
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
    {
        return Err(Code::InvalidField);
    }
    Ok(host.to_ascii_lowercase())
}

fn parse_port(value: &str) -> ParseResult<u16> {
    if !value.bytes().all(|b| b.is_ascii_digit()) {
        return Err(Code::InvalidField);
    }
    value
        .parse::<u16>()
        .ok()
        .filter(|n| *n != 0)
        .ok_or(Code::InvalidField)
}

pub(crate) fn endpoint(address: &str, scheme: &str) -> ParseResult<(String, u16)> {
    let (host, port) = if let Some(rest) = address.strip_prefix('[') {
        let (ip, tail) = rest.split_once(']').ok_or(Code::InvalidField)?;
        let host = ip
            .parse::<Ipv6Addr>()
            .map_err(|_| Code::InvalidField)?
            .to_string();
        let port = if tail.is_empty() {
            None
        } else {
            Some(tail.strip_prefix(':').ok_or(Code::InvalidField)?)
        };
        (host, port)
    } else {
        let (host, port) = address
            .split_once(':')
            .map_or((address, None), |(h, p)| (h, Some(p)));
        (server_name(host)?, port)
    };
    let port = match (port, scheme) {
        (Some(s), _) => parse_port(s)?,
        (None, "https" | "hysteria2" | "hy2" | "naive" | "naive+https" | "masque") => 443,
        (None, "http") => 80,
        _ => return Err(Code::InvalidField),
    };
    Ok((host, port))
}

fn parse_node(line: &str, limits: &Limits) -> ParseResult<NodeIr> {
    let (scheme, body) = line.split_once("://").ok_or(Code::InvalidInput)?;
    let scheme = scheme.to_ascii_lowercase();
    let scheme = scheme.as_str();
    let (body, name) = body.split_once('#').unwrap_or((body, ""));
    let name = decode(name)?;
    let (authority, query) = body.split_once('?').unwrap_or((body, ""));
    let mut params = fields(query)?;
    if scheme == "vmess" && !authority.contains('@') {
        if !params.is_empty() {
            return Err(Code::UnsupportedParameter);
        }
        return vmess::legacy(authority, name, limits);
    }
    if scheme == "ss" && !authority.contains('@') {
        // The legacy envelope contains a literal password. Never percent-decode it.
        let legacy = decode64(authority, limits)?;
        let (user, address) = legacy.rsplit_once('@').ok_or(Code::InvalidField)?;
        let (server, port) = endpoint(address, scheme)?;
        let (method, password) = user.split_once(':').ok_or(Code::InvalidField)?;
        let protocol = options::shadowsocks(method.into(), password.into(), true, &mut params)?;
        return finish(server, port, name, protocol, params);
    }
    let authority = authority.strip_suffix('/').unwrap_or(authority);
    let (raw, address) = match authority.rsplit_once('@') {
        Some((user, _)) if user.is_empty() || user.contains('@') => {
            return Err(Code::InvalidField);
        }
        Some((user, address)) => (Some(user), address),
        None => (None, authority),
    };
    let (server, port) = endpoint(address, scheme)?;
    if scheme == "https" {
        if params.get("security").is_some_and(|s| s != "tls") {
            return Err(Code::SecurityConflict);
        }
        params.insert("security".into(), "tls".into());
    }
    let protocol = options::protocol(scheme, raw, &mut params, limits)?;
    finish(server, port, name, protocol, params)
}

fn finish(
    server: String,
    port: u16,
    name: String,
    protocol: crate::Protocol,
    mut params: Fields,
) -> ParseResult<NodeIr> {
    let transport = options::transport(&protocol, &mut params)?;
    let security = options::security(&protocol, &mut params)?;
    let mut extras = Vec::new();
    if !params.is_empty() {
        extras.push(Extras {
            source: Format::Uri,
            version: None,
            raw: Secret::new(serde_json::to_string(&params).map_err(|_| Code::InvalidInput)?),
        });
    }
    let name = if name.trim().is_empty() {
        if server.contains(':') {
            format!("[{server}]:{port}")
        } else {
            format!("{server}:{port}")
        }
    } else {
        name
    };
    Ok(NodeIr {
        id: NodeId(String::new()),
        source_id: None,
        name,
        server,
        port,
        udp: None,
        protocol,
        transport,
        security,
        dial: Default::default(),
        extras,
    })
}
