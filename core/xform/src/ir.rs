use serde::{Deserialize, Serialize};
use std::fmt;

use crate::{Format, KernelVersion};

pub const IR_VERSION: u32 = 1;

pub(crate) fn is_uuid(value: &str) -> bool {
    value.len() == 36
        && value.bytes().enumerate().all(|(i, b)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                b == b'-'
            } else {
                b.is_ascii_hexdigit()
            }
        })
}

/// Serialization intentionally exposes the actual value. This is not encrypted storage.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct Secret(String);

impl Secret {
    pub fn new(value: impl Into<String>) -> Self {
        Self(value.into())
    }

    pub fn expose(&self) -> &str {
        &self.0
    }
}

impl fmt::Display for Secret {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("[REDACTED]")
    }
}

impl fmt::Debug for Secret {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        fmt::Display::fmt(self, f)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Profile {
    pub ir_version: u32,
    pub nodes: Vec<NodeIr>,
    pub policy: Option<PolicyIr>,
}

impl Default for Profile {
    fn default() -> Self {
        Self {
            ir_version: IR_VERSION,
            nodes: Vec::new(),
            policy: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct NodeId(pub String);

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct SourceId(pub String);

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct GroupId(pub String);

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct RuleSetId(pub String);

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub enum OutboundRef {
    Node(NodeId),
    Group(GroupId),
    Direct,
    Block,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NodeIr {
    pub id: NodeId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_id: Option<SourceId>,
    pub name: String,
    pub server: String,
    pub port: u16,
    /// Explicit permission to relay UDP. None leaves the protocol default unspecified.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub udp: Option<bool>,
    pub protocol: Protocol,
    pub transport: Option<Transport>,
    pub security: Option<Security>,
    #[serde(default)]
    pub dial: DialOptions,
    #[serde(default)]
    pub extras: Vec<Extras>,
}

/// Opaque source fields are quarantined. They are never merged into target output.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Extras {
    pub source: Format,
    pub version: Option<KernelVersion>,
    pub raw: Secret,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Credentials {
    pub username: Secret,
    pub password: Secret,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[non_exhaustive]
#[serde(deny_unknown_fields)]
pub enum Protocol {
    Socks4 {
        user_id: Option<Secret>,
        remote_dns: bool,
    },
    Naive(Credentials),
    WireGuard {
        private_key: Secret,
        public_key: Secret,
        pre_shared_key: Option<Secret>,
        address: Option<String>,
        mtu: Option<u16>,
        reserved: Option<String>,
        keepalive: Option<u16>,
    },
    Masque {
        profile: Option<String>,
        private_key: Option<Secret>,
        public_key: Option<Secret>,
        ip: Option<String>,
        ipv6: Option<String>,
        uri: Option<Secret>,
        vhttp: Option<String>,
        mtu: Option<u16>,
    },
    Socks5(Option<Credentials>),
    Http(Option<Credentials>),
    Vless {
        uuid: Secret,
        flow: Option<String>,
        encryption: Option<Secret>,
    },
    Vmess {
        uuid: Secret,
        cipher: Option<String>,
        alter_id: Option<u16>,
    },
    Trojan {
        password: Secret,
    },
    Shadowsocks {
        method: String,
        password: Secret,
        plugin: Option<Secret>,
    },
    Hysteria {
        auth: Option<Secret>,
        obfs: Option<Secret>,
        up: Option<String>,
        down: Option<String>,
    },
    Hysteria2 {
        auth: Option<Secret>,
        obfs: Option<String>,
        obfs_password: Option<Secret>,
    },
    Tuic {
        uuid: Secret,
        password: Secret,
        congestion_control: Option<String>,
        udp_relay_mode: Option<String>,
    },
    AnyTls {
        username: Option<Secret>,
        password: Secret,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[non_exhaustive]
#[serde(deny_unknown_fields)]
pub enum Transport {
    Tcp,
    Quic,
    WebSocket {
        host: Option<String>,
        path: Option<Secret>,
    },
    Http {
        host: Option<String>,
        path: Option<Secret>,
    },
    HttpUpgrade {
        host: Option<String>,
        path: Option<Secret>,
    },
    XHttp {
        host: Option<String>,
        path: Option<Secret>,
        mode: Option<String>,
    },
    Grpc {
        service_name: Option<Secret>,
        authority: Option<String>,
        mode: Option<String>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[non_exhaustive]
#[serde(deny_unknown_fields)]
pub enum Security {
    Plain,
    Tls(TlsOptions),
    Reality {
        tls: TlsOptions,
        public_key: Secret,
        short_id: Option<Secret>,
        spider_x: Option<Secret>,
    },
}

#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TlsOptions {
    pub server_name: Option<String>,
    pub verify_certificate: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub alpn: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fingerprint: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ech: Option<Secret>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pin_sha256: Option<Secret>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub disable_sni: Option<bool>,
}

#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DialOptions {
    pub via: Option<OutboundRef>,
}

#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct PolicyIr {
    pub groups: Vec<Group>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub providers: Vec<ProxyProvider>,
    pub rules: Vec<Rule>,
    pub rule_sets: Vec<RuleSet>,
    pub dns: Option<DnsPolicy>,
    pub final_action: Option<Action>,
}

impl PolicyIr {
    /// First matching rule wins. Preserve order within each batch and keep the final action.
    pub fn merge_rules(&mut self, mut incoming: Vec<Rule>, priority: RulePriority) {
        match priority {
            RulePriority::ExistingFirst => self.rules.append(&mut incoming),
            RulePriority::IncomingFirst => {
                incoming.append(&mut self.rules);
                self.rules = incoming;
            }
        }
    }

    pub fn global(node: NodeId) -> Self {
        Self::split(Vec::new(), Action::Proxy(OutboundRef::Node(node)))
    }

    /// Apply rules in input order, then use the explicit fallback.
    pub fn split(rules: Vec<Rule>, final_action: Action) -> Self {
        Self {
            rules,
            final_action: Some(final_action),
            ..Self::default()
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RulePriority {
    ExistingFirst,
    IncomingFirst,
}

/// Only the target kernel performs health checks. URLs can contain private tokens.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub enum GroupStrategy {
    #[default]
    Select,
    UrlTest {
        url: Secret,
        interval_seconds: u32,
        tolerance_ms: u16,
    },
    Fallback {
        url: Secret,
        interval_seconds: u32,
    },
    LoadBalance {
        url: Secret,
        interval_seconds: u32,
    },
}

/// An ordered list of outbound choices.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Group {
    pub id: GroupId,
    #[serde(default)]
    pub strategy: GroupStrategy,
    pub members: Vec<OutboundRef>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub providers: Vec<ProviderId>,
}

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct ProviderId(pub String);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ProxyProvider {
    pub id: ProviderId,
    pub location: Secret,
    pub interval_seconds: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RuleSet {
    pub id: RuleSetId,
    /// The reference can contain an access token. Core never fetches it.
    pub location: Secret,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub format: Option<RuleSetFormat>,
}

/// Remote file formats are not interchangeable across engines.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum RuleSetFormat {
    SingBoxSource,
    SingBoxBinary,
    MihomoDomainYaml { interval_seconds: Option<u32> },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DnsPolicy {
    pub servers: Vec<Secret>,
    /// Native resolver semantics must not be changed implicitly.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<Format>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Rule {
    pub when: Condition,
    pub then: Action,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum Condition {
    Is(Match),
    All(Vec<Condition>),
    Any(Vec<Condition>),
    Not(Box<Condition>),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[non_exhaustive]
pub enum Match {
    Domain(String),
    DomainSuffix(String),
    DomainKeyword(String),
    /// A destination IPv4 or IPv6 network. Does not request DNS resolution.
    IpCidr(String),
    RuleSet(RuleSetId),
}

/// Require a network address and an explicit, bounded decimal prefix length.
pub(crate) fn cidr_address(cidr: &str) -> Option<std::net::IpAddr> {
    use std::net::IpAddr;
    let (address, prefix) = cidr.split_once('/')?;
    let ip: IpAddr = address.parse().ok()?;
    let bits: u32 = prefix.parse().ok()?;
    if bits.to_string() != prefix {
        return None;
    }
    let aligned = match ip {
        IpAddr::V4(addr) if bits <= 32 => u32::from(addr).trailing_zeros() >= 32 - bits,
        IpAddr::V6(addr) if bits <= 128 => u128::from(addr).trailing_zeros() >= 128 - bits,
        _ => false,
    };
    aligned.then_some(ip)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum Action {
    Proxy(OutboundRef),
    Direct,
    Block,
}
