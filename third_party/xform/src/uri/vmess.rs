use super::{
    Code, Fields, Limits, NodeIr, ParseResult, decode64, finish, options::uuid, parse_port,
    server_name,
};
use crate::Protocol;
use serde::Deserialize;
use serde_json::Value;
use std::collections::BTreeMap;

// v2rayN encodes port and alter ID as either decimal strings or JSON numbers.
#[derive(Deserialize)]
#[serde(untagged)]
enum Number {
    Numeric(u16),
    Text(String),
}

impl Number {
    fn value(self) -> ParseResult<u16> {
        match self {
            Self::Numeric(n) => Ok(n),
            Self::Text(s) => s.parse().map_err(|_| Code::InvalidField),
        }
    }
}

#[derive(Deserialize)]
struct Legacy {
    v: Option<Number>,
    ps: Option<String>,
    add: String,
    port: Number,
    id: String,
    aid: Option<Number>,
    scy: Option<String>,
    net: Option<String>,
    #[serde(rename = "type")]
    header: Option<String>,
    host: Option<String>,
    path: Option<String>,
    tls: Option<String>,
    sni: Option<String>,
    alpn: Option<String>,
    fp: Option<String>,
    #[serde(flatten)]
    extra: BTreeMap<String, Value>,
}

pub(super) fn legacy(body: &str, name: String, limits: &Limits) -> ParseResult<NodeIr> {
    let json = decode64(body, limits)?;
    crate::parse::check_json_depth(&json, limits.max_json_depth).map_err(|e| e.code)?;
    let data: Legacy = serde_json::from_str(&json).map_err(|_| Code::InvalidInput)?;
    if data
        .v
        .map(Number::value)
        .transpose()?
        .is_some_and(|v| v != 2)
    {
        return Err(Code::UnsupportedParameter);
    }
    let host = data
        .add
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or(&data.add);
    let server = server_name(host)?;
    let port = parse_port(&data.port.value()?.to_string())?;
    let name = if name.is_empty() {
        data.ps.unwrap_or_default()
    } else {
        name
    };
    let protocol = Protocol::Vmess {
        uuid: uuid(&data.id)?,
        cipher: data.scy.filter(|s| !s.is_empty()),
        alter_id: data.aid.map(Number::value).transpose()?,
    };
    let mut q = Fields::new();
    let network = data
        .net
        .filter(|s| !s.is_empty())
        .map(|s| match s.as_str() {
            "h2" => "http".to_owned(),
            _ => s,
        });
    let grpc = network.as_deref() == Some("grpc");
    let raw = matches!(network.as_deref(), None | Some("tcp" | "raw"));
    let header = if grpc { "mode" } else { "headerType" };
    let (path, host) = if grpc {
        ("serviceName", "authority")
    } else if raw {
        // Some exporters include web fields even on a raw TCP stream.
        ("vmess-json:path", "vmess-json:host")
    } else {
        ("path", "host")
    };
    let header_value = data.header.filter(|s| s != "none");
    for (key, value) in [
        ("type", network),
        (header, header_value),
        (host, data.host),
        (path, data.path),
        ("security", data.tls),
        ("sni", data.sni),
        ("alpn", data.alpn),
        ("fp", data.fp),
    ] {
        if let Some(v) = value.filter(|v| !v.is_empty()) {
            q.insert(key.into(), v);
        }
    }
    for (key, value) in data.extra {
        match key.as_str() {
            "allowInsecure" | "insecure" => {
                let value = match value {
                    Value::String(s) => s,
                    other => other.to_string(),
                };
                q.insert(key, value);
            }
            "security" | "pbk" | "sid" => return Err(Code::SecurityConflict),
            _ => {
                q.insert(format!("vmess-json:{key}"), value.to_string());
            }
        }
    }
    finish(server, port, name, protocol, q)
}
