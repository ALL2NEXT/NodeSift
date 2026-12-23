use crate::{
    Action, BuildOptions, Capabilities, Condition, ConversionMode, Credentials, Diagnostic,
    DiagnosticCode as Code, Error, Feature, Kernel, Match, NodeId, NodeIr, OutboundRef, Profile,
    Protocol, Security, Severity, Stage, SupportStatus as Status, TlsOptions, Transport,
    ValidationReport, capabilities, validate::structure,
};
use std::collections::{BTreeMap, BTreeSet};

// Borrow secrets and data from the IR. Only checked combinations reach a renderer.
pub(crate) struct Plan<'a> {
    pub nodes: Vec<Outbound<'a>>,
    pub rules: Vec<Route>,
    pub fallback: Destination,
    pub groups: Vec<Selector<'a>>,
    pub dns: Option<&'a crate::DnsPolicy>,
    pub sets: &'a [crate::RuleSet],
    pub providers: &'a [crate::ProxyProvider],
}

pub(crate) struct Outbound<'a> {
    pub id: &'a NodeId,
    pub tag: String,
    pub via: Option<String>,
    pub reality: Option<(&'a str, Option<&'a str>, Option<&'a str>)>,
    pub host: &'a str,
    pub port: u16,
    pub udp: Option<bool>,
    pub protocol: Proxy<'a>,
    pub tls: Option<&'a TlsOptions>,
    pub stream: Stream<'a>,
}

pub(crate) enum Proxy<'a> {
    Socks(Option<&'a Credentials>),
    Http(Option<&'a Credentials>),
    Vless(&'a str, Option<&'a str>),
    Vmess(&'a str, &'a str),
    Trojan(&'a str),
    Shadowsocks(&'a str, &'a str),
    Hysteria2(&'a str, Option<&'a str>),
    Tuic(&'a str, &'a str, Option<&'a str>, Option<&'a str>),
    AnyTls(&'a str),
}

pub(crate) enum Stream<'a> {
    Tcp,
    Quic,
    Ws(Option<&'a str>, &'a str),
    Grpc(&'a str),
}

pub(crate) struct Route {
    pub predicate: Predicate,
    pub destination: Destination,
}

pub(crate) enum Destination {
    Node(String),
    Direct,
    Block,
}

fn domain(s: &str) -> bool {
    s.len() <= 253
        && s.split('.').all(|part| {
            !part.is_empty()
                && part.len() <= 63
                && !part.starts_with('-')
                && !part.ends_with('-')
                && part.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
}

type Tags = BTreeMap<OutboundRef, String>;

fn destination(r: &OutboundRef, tags: &Tags) -> Result<Destination, Code> {
    match r {
        OutboundRef::Direct => Ok(Destination::Direct),
        OutboundRef::Block => Ok(Destination::Block),
        _ => tags
            .get(r)
            .cloned()
            .map(Destination::Node)
            .ok_or(Code::InvalidReference),
    }
}

fn route(action: &Action, tags: &Tags) -> Result<Destination, Code> {
    match action {
        Action::Direct => Ok(Destination::Direct),
        Action::Block => Ok(Destination::Block),
        Action::Proxy(r) => destination(r, tags),
    }
}

pub(crate) struct Selector<'a> {
    pub strategy: &'a crate::GroupStrategy,
    pub tag: String,
    pub members: Vec<Destination>,
    pub providers: Vec<crate::ProviderId>,
}

pub(crate) enum Predicate {
    Exact(String),
    Suffix(String),
    Keyword(String),
    IpCidr(String),
    Set(String),
}

fn check_native_policy(policy: &crate::PolicyIr, kernel: Kernel) -> Result<(), Code> {
    use crate::{Format, RuleSetFormat::*};
    if let Some(dns) = &policy.dns {
        let accepted = matches!(
            (kernel, dns.source),
            (Kernel::SingBox, Some(Format::SingBox))
                | (Kernel::Xray, Some(Format::Xray))
                | (Kernel::Mihomo, Some(Format::Mihomo))
        );
        if !accepted
            || (kernel == Kernel::SingBox && dns.servers.len() != 1)
            || dns
                .servers
                .iter()
                .any(|s| s.expose().parse::<std::net::IpAddr>().is_err())
        {
            return Err(Code::UnsupportedPolicy);
        }
    }
    for provider in &policy.providers {
        if kernel != Kernel::Mihomo || !crate::validate::https_endpoint(provider.location.expose())
        {
            return Err(Code::UnsupportedPolicy);
        }
    }
    for set in &policy.rule_sets {
        if !matches!(
            (kernel, &set.format),
            (Kernel::SingBox, Some(SingBoxBinary | SingBoxSource))
                | (Kernel::Mihomo, Some(MihomoDomainYaml { .. }))
        ) || !crate::validate::https_endpoint(set.location.expose())
            || !set
                .id
                .0
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
        {
            return Err(Code::UnsupportedPolicy);
        }
    }
    Ok(())
}

fn policy(
    profile: &Profile,
    opts: &BuildOptions,
    tags: &Tags,
) -> Result<(Vec<Route>, Destination), Code> {
    if opts.socks_port == Some(0)
        || opts.http_port == Some(0)
        || (opts.socks_port.is_some() && opts.socks_port == opts.http_port)
    {
        return Err(Code::InvalidField);
    }
    let mut routes = Vec::new();
    if let Some(policy) = &profile.policy {
        check_native_policy(policy, opts.target.kernel)?;
        for rule in &policy.rules {
            let predicate = match &rule.when {
                Condition::Is(Match::Domain(s) | Match::DomainSuffix(s)) => {
                    if !domain(s) || s.parse::<std::net::IpAddr>().is_ok() {
                        return Err(Code::InvalidField);
                    }
                    if matches!(rule.when, Condition::Is(Match::Domain(_))) {
                        Predicate::Exact(s.to_ascii_lowercase())
                    } else {
                        Predicate::Suffix(s.to_ascii_lowercase())
                    }
                }
                Condition::Is(Match::DomainKeyword(s)) => {
                    Predicate::Keyword(s.to_ascii_lowercase())
                }
                Condition::Is(Match::IpCidr(s)) => Predicate::IpCidr(s.clone()),
                Condition::Is(Match::RuleSet(id)) => Predicate::Set(id.0.clone()),
                _ => return Err(Code::UnsupportedPolicy),
            };
            routes.push(Route {
                predicate,
                destination: route(&rule.then, tags)?,
            });
        }
        if let Some(final_action) = &policy.final_action {
            if opts.default_node.is_some() {
                return Err(Code::UnsupportedPolicy);
            }
            return Ok((routes, route(final_action, tags)?));
        }
    }
    let id = match (&opts.default_node, profile.nodes.as_slice()) {
        (Some(id), _) => id,
        (None, [n]) if tags.len() == 1 => &n.id,
        _ => return Err(Code::MissingFinalAction),
    };
    Ok((routes, destination(&OutboundRef::Node(id.clone()), tags)?))
}

fn stream(node: &NodeIr) -> Result<Stream<'_>, Code> {
    match &node.transport {
        Some(Transport::Quic)
            if matches!(
                node.protocol,
                Protocol::Tuic { .. } | Protocol::Hysteria2 { .. }
            ) =>
        {
            Ok(Stream::Quic)
        }
        None | Some(Transport::Tcp) => Ok(Stream::Tcp),
        Some(Transport::WebSocket { host, path }) => {
            let path = path.as_ref().map_or("/", |v| v.expose());
            if !path.starts_with('/')
                || path.contains(['?', '#'])
                || path.chars().any(char::is_control)
                || host.as_ref().is_some_and(|s| !domain(s))
            {
                return Err(Code::UnsupportedParameter);
            }
            Ok(Stream::Ws(host.as_deref(), path))
        }
        Some(Transport::Grpc {
            service_name: Some(service),
            authority: None,
            mode,
        }) if matches!(mode.as_deref(), None | Some("gun"))
            && !service.expose().is_empty()
            && service
                .expose()
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-')) =>
        {
            Ok(Stream::Grpc(service.expose()))
        }
        _ => Err(Code::UnsupportedTransport),
    }
}

fn outbound<'a>(n: &'a NodeIr, tag: String, kernel: Kernel) -> Result<Outbound<'a>, Code> {
    if let Some(udp) = n.udp {
        let supported = match kernel {
            Kernel::Xray => udp && matches!(n.protocol, Protocol::Vless { .. }),
            Kernel::Mihomo | Kernel::SingBox => matches!(
                n.protocol,
                Protocol::Vless { .. }
                    | Protocol::Vmess { .. }
                    | Protocol::Trojan { .. }
                    | Protocol::Shadowsocks { .. }
                    | Protocol::Socks5(_)
            ),
        };
        if !supported {
            return Err(Code::UnsupportedParameter);
        }
    }
    if !n.extras.is_empty() {
        return Err(Code::UnsupportedParameter);
    }
    if !domain(&n.server) && n.server.parse::<std::net::IpAddr>().is_err() {
        return Err(Code::InvalidField);
    }
    let mut reality = None;
    let tls = match &n.security {
        Some(Security::Reality {
            tls,
            public_key,
            short_id,
            spider_x,
        }) => {
            use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
            if !matches!(n.protocol, Protocol::Vless { .. })
                || !matches!(n.transport, None | Some(Transport::Tcp))
                || public_key.expose().len() != 43
                || !URL_SAFE_NO_PAD
                    .decode(public_key.expose())
                    .is_ok_and(|key| key.len() == 32)
                || short_id.as_ref().is_some_and(|s| {
                    s.expose().len() > 16
                        || s.expose().len() % 2 != 0
                        || !s.expose().bytes().all(|c| c.is_ascii_hexdigit())
                })
                || (spider_x.is_some() && kernel != Kernel::Xray)
                || tls.server_name.as_ref().is_none_or(|s| !domain(s))
                || !matches!(
                    tls.fingerprint.as_deref(),
                    Some("chrome" | "firefox" | "safari")
                )
                || tls.pin_sha256.is_some()
                || tls.alpn.is_some()
                || tls.ech.is_some()
                || tls.disable_sni.is_some()
                || tls.verify_certificate.is_some()
            {
                return Err(Code::UnsupportedParameter);
            }
            reality = Some((
                public_key.expose(),
                short_id.as_ref().map(|s| s.expose()),
                spider_x.as_ref().map(|s| s.expose()),
            ));
            Some(tls)
        }
        Some(Security::Tls(t)) => {
            if t.verify_certificate == Some(false) {
                return Err(Code::SecurityConflict);
            }
            if t.pin_sha256.is_some()
                || t.fingerprint.as_ref().is_some_and(|f| {
                    !matches!(f.as_str(), "chrome" | "firefox" | "safari")
                        || !matches!(
                            n.protocol,
                            Protocol::Vless { .. }
                                | Protocol::Vmess { .. }
                                | Protocol::Trojan { .. }
                        )
                })
                || t.ech.is_some()
                || t.disable_sni.is_some()
                || t.server_name.as_ref().is_some_and(|s| !domain(s))
                || t.alpn.as_ref().is_some_and(|v| {
                    v.is_empty()
                        || v.iter().any(|s| {
                            !matches!(s.as_str(), "h2" | "http/1.1")
                                && !(s == "h3"
                                    && matches!(
                                        n.protocol,
                                        Protocol::Tuic { .. } | Protocol::Hysteria2 { .. }
                                    ))
                        })
                })
            {
                return Err(Code::UnsupportedParameter);
            }
            Some(t)
        }
        _ => None,
    };
    let stream = stream(n)?;
    let tcp = matches!(stream, Stream::Tcp);
    if !tcp
        && !matches!(stream, Stream::Quic)
        && !matches!(
            n.protocol,
            Protocol::Vless { .. } | Protocol::Vmess { .. } | Protocol::Trojan { .. }
        )
    {
        return Err(Code::UnsupportedTransport);
    }
    if let Protocol::Socks5(Some(c)) | Protocol::Http(Some(c)) = &n.protocol {
        if [c.username.expose(), c.password.expose()]
            .iter()
            .any(|s| s.is_empty() || s.len() > 255 || s.chars().any(char::is_control))
            || c.username.expose().contains(':')
        {
            return Err(Code::InvalidField);
        }
    }
    let extended = kernel != Kernel::Xray && tls.is_some() && n.dial.via.is_none();
    let protocol = match &n.protocol {
        Protocol::Hysteria2 {
            auth: Some(auth),
            obfs,
            obfs_password,
        } if extended
            && matches!(stream, Stream::Quic)
            && !auth.expose().is_empty()
            && matches!(obfs.as_deref(), None | Some("salamander")) =>
        {
            Proxy::Hysteria2(auth.expose(), obfs_password.as_ref().map(|s| s.expose()))
        }
        Protocol::Tuic {
            uuid,
            password,
            congestion_control,
            udp_relay_mode,
        } if extended
            && matches!(stream, Stream::Quic)
            && matches!(congestion_control.as_deref(), None | Some("bbr" | "cubic"))
            && matches!(udp_relay_mode.as_deref(), None | Some("native" | "quic")) =>
        {
            Proxy::Tuic(
                uuid.expose(),
                password.expose(),
                congestion_control.as_deref(),
                udp_relay_mode.as_deref(),
            )
        }
        Protocol::AnyTls {
            username: None,
            password,
        } if extended && tcp => Proxy::AnyTls(password.expose()),
        Protocol::Socks5(c) if tls.is_none() => Proxy::Socks(c.as_ref()),
        Protocol::Http(c)
            if !(kernel == Kernel::Mihomo && tls.is_some_and(|t| t.alpn.is_some())) =>
        {
            Proxy::Http(c.as_ref())
        }
        Protocol::Vless {
            uuid,
            flow,
            encryption,
        } => {
            let flow = flow.as_deref().filter(|f| !f.is_empty());
            if encryption.as_ref().is_some_and(|v| v.expose() != "none")
                || flow.is_some_and(|v| v != "xtls-rprx-vision" || !tcp || tls.is_none())
            {
                return Err(Code::UnsupportedParameter);
            }
            Proxy::Vless(uuid.expose(), flow)
        }
        Protocol::Vmess {
            uuid,
            cipher,
            alter_id,
        } => {
            let cipher = cipher.as_deref().unwrap_or("auto");
            if alter_id.unwrap_or_default() != 0
                || !matches!(
                    cipher,
                    "auto" | "aes-128-gcm" | "chacha20-poly1305" | "none"
                )
            {
                return Err(Code::UnsupportedParameter);
            }
            Proxy::Vmess(uuid.expose(), cipher)
        }
        Protocol::Trojan { password } if tls.is_some() => Proxy::Trojan(password.expose()),
        Protocol::Shadowsocks {
            method,
            password,
            plugin: None,
        } if tls.is_none()
            && matches!(
                method.as_str(),
                "aes-128-gcm" | "aes-256-gcm" | "chacha20-ietf-poly1305"
            ) =>
        {
            Proxy::Shadowsocks(method, password.expose())
        }
        Protocol::Socks4 { .. }
        | Protocol::Naive(_)
        | Protocol::WireGuard { .. }
        | Protocol::Masque { .. }
        | Protocol::Tuic { .. }
        | Protocol::Hysteria { .. }
        | Protocol::Hysteria2 { .. }
        | Protocol::AnyTls { .. } => return Err(Code::UnsupportedProtocol),
        _ => return Err(Code::UnsupportedParameter),
    };
    Ok(Outbound {
        id: &n.id,
        via: None,
        reality,
        tag,
        host: &n.server,
        port: n.port,
        udp: n.udp,
        protocol,
        tls,
        stream,
    })
}

fn issue(code: Code, severity: Severity, index: usize) -> Diagnostic {
    Diagnostic {
        node_index: Some(index),
        path: Some(format!("nodes[{index}]")),
        ..Diagnostic::new(code, severity, Stage::Lower)
    }
}

fn lower<'a>(
    profile: &'a Profile,
    opts: &BuildOptions,
    caps: &Capabilities,
    diagnostics: &mut Vec<Diagnostic>,
) -> Result<Plan<'a>, Code> {
    crate::runtime::validate(opts, profile.policy.as_ref())?;
    let mut tags: Tags = profile
        .nodes
        .iter()
        .enumerate()
        .map(|(i, n)| (OutboundRef::Node(n.id.clone()), format!("proxy-{}", i + 1)))
        .collect();
    let mut groups = Vec::new();
    if let Some(p) = &profile.policy {
        if !p.groups.is_empty() && opts.target.kernel == Kernel::Xray {
            return Err(Code::UnsupportedPolicy);
        }
        for (i, g) in p.groups.iter().enumerate() {
            tags.insert(
                OutboundRef::Group(g.id.clone()),
                format!("selector-{}", i + 1),
            );
        }
        for g in &p.groups {
            use crate::GroupStrategy;
            match &g.strategy {
                GroupStrategy::Select => (),
                GroupStrategy::UrlTest {
                    tolerance_ms,
                    interval_seconds,
                    ..
                } => {
                    if opts.target.kernel == Kernel::SingBox
                        && (*tolerance_ms == 0 || *interval_seconds > 600)
                    {
                        return Err(Code::UnsupportedPolicy);
                    }
                }
                GroupStrategy::Fallback { .. } | GroupStrategy::LoadBalance { .. }
                    if opts.target.kernel != Kernel::Mihomo =>
                {
                    return Err(Code::UnsupportedPolicy);
                }
                _ => (),
            }
            let tag = tags
                .get(&OutboundRef::Group(g.id.clone()))
                .ok_or(Code::InvalidReference)?
                .clone();
            let members = g
                .members
                .iter()
                .map(|r| destination(r, &tags))
                .collect::<Result<Vec<_>, _>>()?;
            if opts.target.kernel == Kernel::SingBox
                && members.iter().any(|m| matches!(m, Destination::Block))
            {
                return Err(Code::UnsupportedPolicy);
            }
            groups.push(Selector {
                strategy: &g.strategy,
                tag,
                members,
                providers: g.providers.clone(),
            });
        }
    }
    let (rules, fallback) = policy(profile, opts, &tags)?;
    let mut used = BTreeSet::new();
    for dest in rules
        .iter()
        .map(|r| &r.destination)
        .chain([&fallback])
        .chain(groups.iter().flat_map(|g| g.members.iter()))
    {
        if let Destination::Node(tag) = dest {
            used.insert(tag.as_str());
        }
    }
    for node in &profile.nodes {
        if let Some(via) = &node.dial.via {
            used.insert(tags.get(via).ok_or(Code::InvalidReference)?.as_str());
        }
    }
    let mut nodes = Vec::new();
    for (index, n) in profile.nodes.iter().enumerate() {
        let tag = tags
            .get(&OutboundRef::Node(n.id.clone()))
            .ok_or(Code::InvalidReference)?;
        match outbound(n, tag.clone(), opts.target.kernel) {
            Ok(mut out) => {
                if opts.target.kernel == Kernel::Xray && out.udp == Some(true) {
                    diagnostics.push(issue(Code::NativeUdp, Severity::Warning, index));
                }
                out.via = n
                    .dial
                    .via
                    .as_ref()
                    .map(|r| tags.get(r).cloned().ok_or(Code::InvalidReference))
                    .transpose()?;
                let transport = match out.stream {
                    Stream::Tcp => Feature::Tcp,
                    Stream::Quic => Feature::Quic,
                    Stream::Ws(..) => Feature::WebSocket,
                    Stream::Grpc(_) => Feature::Grpc,
                };
                if caps.status(transport) == Status::Deprecated {
                    diagnostics.push(issue(Code::DeprecatedFeature, Severity::Warning, index));
                }
                nodes.push(out);
            }
            Err(code) => {
                let skip = opts.mode == ConversionMode::BestEffort && !used.contains(tag.as_str());
                diagnostics.push(issue(
                    code,
                    if skip {
                        Severity::Warning
                    } else {
                        Severity::Error
                    },
                    index,
                ));
                if skip {
                    diagnostics.push(issue(Code::SkippedNode, Severity::Warning, index));
                }
            }
        }
    }
    Ok(Plan {
        nodes,
        rules,
        fallback,
        groups,
        providers: profile
            .policy
            .as_ref()
            .map_or(&[], |p| p.providers.as_slice()),
        dns: profile.policy.as_ref().and_then(|p| p.dns.as_ref()),
        sets: profile
            .policy
            .as_ref()
            .map_or(&[], |p| p.rule_sets.as_slice()),
    })
}

pub(crate) fn prepare<'a>(
    profile: &'a Profile,
    opts: &BuildOptions,
) -> Result<(ValidationReport, Option<Plan<'a>>), Error> {
    let mut diagnostics = structure(profile, &opts.limits)?;
    let caps =
        capabilities(&opts.target).map_err(|e| e.prepend(std::mem::take(&mut diagnostics)))?;
    let mut compatibility = caps.status(Feature::ConfigGeneration);
    let mut plan = None;
    if compatibility == Status::Unknown {
        diagnostics.push(Diagnostic::new(
            Code::UnknownCapability,
            Severity::Error,
            Stage::Capabilities,
        ));
    } else if diagnostics.is_empty() {
        match lower(profile, opts, &caps, &mut diagnostics) {
            Ok(p) if diagnostics.iter().all(|d| d.severity == Severity::Warning) => {
                if p.nodes
                    .iter()
                    .any(|n| !matches!(n.protocol, Proxy::Socks(_)) || n.tls.is_some())
                    || opts.http_port.is_some()
                    || opts.runtime != crate::RuntimeOptions::default()
                    || !p.groups.is_empty()
                    || p.dns.is_some()
                    || !p.sets.is_empty()
                    || p.nodes.iter().any(|n| n.via.is_some() || n.udp.is_some())
                {
                    compatibility = Status::Experimental;
                }
                plan = Some(p);
            }
            Ok(_) => (),
            Err(code) => diagnostics.push(Diagnostic::new(code, Severity::Error, Stage::Lower)),
        }
    }
    if plan.is_none() && compatibility != Status::Unknown {
        compatibility = Status::Unsupported;
    }
    Ok((
        ValidationReport {
            diagnostics,
            compatibility,
        },
        plan,
    ))
}
