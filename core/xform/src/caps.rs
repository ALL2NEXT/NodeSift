use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

use crate::{DiagnosticCode, Error, Stage};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Kernel {
    SingBox,
    Xray,
    Mihomo,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum ReleaseChannel {
    Stable,
    Alpha,
    Beta,
    ReleaseCandidate,
    Nightly,
    RollingPreview,
    /// Upstream labels the release as a prerelease without a more specific channel.
    PreRelease,
    Unknown,
}

/// Preserve upstream spelling. A date-like tag alone does not establish stability.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct KernelVersion {
    pub tag: String,
    pub channel: ReleaseChannel,
    pub commit_sha: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Target {
    pub kernel: Kernel,
    pub version: KernelVersion,
    /// None means the build flags are unknown, distinct from a known empty set.
    pub build_features: Option<BTreeSet<String>>,
}

impl Target {
    fn matches_baseline(&self) -> bool {
        self.version == Self::stable(self.kernel).version
            || self.version == Self::preview(self.kernel).version
    }

    /// Snapshot of the official releases. Evidence and capture dates are in README.
    pub fn stable(kernel: Kernel) -> Self {
        let (tag, sha) = match kernel {
            Kernel::SingBox => ("v1.14.10", "b6687472371b340a3eb800beeba34d899c5df659"),
            Kernel::Xray => ("v26.11.9", "676eaf66f8f05d4d558ee7a74b4736623d3feeb9"),
            Kernel::Mihomo => ("v1.19.35", "af0c8cd6fe314e01cad8bb6bfbe3df717262a1a0"),
        };
        Self::pinned(kernel, tag, ReleaseChannel::Stable, sha)
    }

    pub fn preview(kernel: Kernel) -> Self {
        use ReleaseChannel::*;
        let (tag, channel, sha) = match kernel {
            Kernel::SingBox => (
                "v1.15.0-beta.4",
                Beta,
                "cabe4b2386ce26fac20e9309bc1e59d45e84170d",
            ),
            Kernel::Xray => (
                "v26.9.30",
                PreRelease,
                "b26a91de4f3294e26a0ad0a970b81a386a41f789",
            ),
            Kernel::Mihomo => (
                "Prerelease-Alpha",
                RollingPreview,
                "9417623fbb0dde508c0edaacc2a982a6adde8ea0",
            ),
        };
        Self::pinned(kernel, tag, channel, sha)
    }

    fn pinned(kernel: Kernel, tag: &str, channel: ReleaseChannel, sha: &str) -> Self {
        Self {
            kernel,
            version: KernelVersion {
                tag: tag.into(),
                channel,
                commit_sha: Some(sha.into()),
            },
            build_features: None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[non_exhaustive]
pub enum Feature {
    Vless,
    Vmess,
    Shadowsocks,
    Trojan,
    Tuic,
    Hysteria,
    Hysteria2,
    AnyTls,
    WebSocket,
    HttpTransport,
    Grpc,
    HttpUpgrade,
    XHttp,
    Quic,
    Reality,
    Utls,
    Ech,
    Socks5,
    HttpProxy,
    PasswordAuth,
    Tcp,
    Tls,
    ChainedDial,
    Groups,
    Routing,
    RuleSets,
    Dns,
    ConfigGeneration,
    MixedInbound,
    TunConfig,
    UrlTest,
    Fallback,
    LoadBalance,
    LogLevel,
    FakeIp,
    DnsOverHttps,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SupportStatus {
    Supported,
    Experimental,
    Deprecated,
    Unsupported,
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Capabilities {
    pub target: Target,
    /// Matches a recorded release and commit. This says nothing about feature support.
    pub is_baseline: bool,
}

impl Capabilities {
    /// Exact release builds only. Experimental means configuration checks only.
    pub fn status(&self, feature: Feature) -> SupportStatus {
        use Feature::*;
        if !self.is_baseline
            || !self.target.matches_baseline()
            || self.target.build_features.is_some()
        {
            return SupportStatus::Unknown;
        }
        match feature {
            ConfigGeneration | Routing | Socks5 | Tcp => SupportStatus::Supported,
            WebSocket | Grpc if self.target.kernel == Kernel::Xray => SupportStatus::Deprecated,
            Hysteria2 | Tuic | AnyTls | Quic | Groups | RuleSets | UrlTest
                if self.target.kernel != Kernel::Xray =>
            {
                SupportStatus::Experimental
            }
            Fallback | LoadBalance | FakeIp if self.target.kernel == Kernel::Mihomo => {
                SupportStatus::Experimental
            }
            MixedInbound | TunConfig | LogLevel | DnsOverHttps | Reality | Utls | ChainedDial
            | Dns => SupportStatus::Experimental,
            WebSocket | Grpc | Vless | Vmess | Trojan | Shadowsocks | HttpProxy | Tls
            | PasswordAuth => SupportStatus::Experimental,
            _ => SupportStatus::Unknown,
        }
    }
}

pub fn capabilities(target: &Target) -> Result<Capabilities, Error> {
    let v = &target.version;
    let rolling = matches!(
        v.channel,
        ReleaseChannel::RollingPreview | ReleaseChannel::Nightly
    ) || (target.kernel == Kernel::Mihomo && v.tag == "Prerelease-Alpha");
    if v.tag.trim().is_empty()
        || (rolling && v.commit_sha.is_none())
        || v.commit_sha
            .as_ref()
            .is_some_and(|sha| sha.len() != 40 || !sha.bytes().all(|b| b.is_ascii_hexdigit()))
    {
        return Err(Error::new(
            DiagnosticCode::InvalidTarget,
            Stage::Capabilities,
        ));
    }
    Ok(Capabilities {
        target: target.clone(),
        is_baseline: target.matches_baseline(),
    })
}
