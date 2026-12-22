//! Settings explicitly supplied by the host. Never populated from subscription data.
use crate::{BuildOptions, DiagnosticCode as Code, Error, Kernel, Limits, PolicyIr, Stage};
use serde::{Deserialize, Serialize};
use std::net::SocketAddr;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LogLevel {
    Off,
    Error,
    Warn,
    Info,
    Debug,
}

/// One explicit resolver. HTTPS uses /dns-query and certificate verification.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DnsTransport {
    Udp,
    Https,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Resolver {
    pub server: SocketAddr,
    pub transport: DnsTransport,
    /// Mihomo only. The host must route synthetic addresses back to this kernel.
    #[serde(default)]
    pub fake_ip: bool,
}

/// The host is responsible for the device, system routes and loop prevention.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TunOptions {
    pub name: String,
    pub mtu: u16,
}

#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct RuntimeOptions {
    pub log_level: Option<LogLevel>,
    /// HTTP CONNECT and SOCKS5 on the same IPv4 loopback port.
    pub mixed_port: Option<u16>,
    pub dns: Option<Resolver>,
    pub tun: Option<TunOptions>,
}

/// An app-owned template, independent from the node source and target version.
#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct AppTemplate {
    pub policy: PolicyIr,
    pub runtime: RuntimeOptions,
}

impl AppTemplate {
    /// Parse with the same byte, nesting and duplicate-key constraints as JSON imports.
    /// Node references and target support are checked once the node batch is attached.
    pub fn parse_json(input: &str, limits: &Limits) -> Result<Self, Error> {
        if input.len() > limits.max_input_bytes {
            return Err(Error::new(Code::ResourceLimit, Stage::Parse));
        }
        let value = crate::parse::json_document(input, limits)?;
        let template: Self = serde_json::from_value(value)
            .map_err(|_| Error::new(Code::InvalidInput, Stage::Parse))?;
        crate::validate::policy_limits(&template.policy, limits, Stage::Parse)?;
        Ok(template)
    }

    /// Compile for the selected baseline, using the caller's resource limits.
    pub fn build(
        self,
        nodes: crate::ImportedNodes,
        target: crate::Target,
        limits: Limits,
    ) -> Result<crate::Built, Error> {
        let opts = BuildOptions {
            runtime: self.runtime,
            limits,
            ..BuildOptions::for_target(target)
        };
        nodes.build(self.policy, &opts)
    }
}

pub(crate) fn validate(opts: &BuildOptions, policy: Option<&PolicyIr>) -> Result<(), Code> {
    let settings = &opts.runtime;
    if let Some(port) = settings.mixed_port {
        if port == 0 || opts.socks_port.is_some() || opts.http_port.is_some() {
            return Err(Code::InvalidField);
        }
    }
    if let Some(dns) = &settings.dns {
        let ip = dns.server.ip();
        if dns.server.port() == 0
            || ip.is_unspecified()
            || ip.is_multicast()
            || matches!(dns.server,SocketAddr::V6(a) if a.scope_id() != 0)
        {
            return Err(Code::InvalidField);
        }
        if policy.is_some_and(|p| p.dns.is_some())
            || (dns.fake_ip && opts.target.kernel != Kernel::Mihomo)
        {
            return Err(Code::UnsupportedPolicy);
        }
    }
    if let Some(tun) = &settings.tun {
        if !(1280..=9000).contains(&tun.mtu)
            || tun.name.is_empty()
            || tun.name.len() > 15
            || !tun
                .name
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
        {
            return Err(Code::InvalidField);
        }
    }
    Ok(())
}
