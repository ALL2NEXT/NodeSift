mod mihomo;
mod singbox;
mod xray;
use crate::{
    BuildOptions, DiagnosticCode, Error, Kernel, LogLevel, Secret, Stage,
    lowering::{Destination, Plan},
};

fn tag<'a>(destination: &'a Destination, direct: &'a str, block: &'a str) -> &'a str {
    match destination {
        Destination::Node(name) => name,
        Destination::Direct => direct,
        Destination::Block => block,
    }
}

fn listeners(opts: &BuildOptions) -> impl Iterator<Item = (&'static str, u16)> {
    let mixed = if opts.target.kernel == Kernel::Xray {
        "socks"
    } else {
        "mixed"
    };
    [
        ("socks", opts.socks_port),
        ("http", opts.http_port),
        (mixed, opts.runtime.mixed_port),
    ]
    .into_iter()
    .filter_map(|(kind, port)| port.map(|port| (kind, port)))
}

pub(crate) fn render(plan: &Plan<'_>, opts: &BuildOptions) -> Result<Secret, Error> {
    let mut value = match opts.target.kernel {
        Kernel::SingBox => singbox::config(plan, opts),
        Kernel::Xray => xray::config(plan, opts)
            .ok_or_else(|| Error::new(DiagnosticCode::UnsupportedParameter, Stage::Build))?,
        // JSON flow syntax is also YAML. This keeps arbitrary credentials quoted.
        Kernel::Mihomo => mihomo::config(plan, opts),
    };
    if let Some(level) = opts.runtime.log_level {
        use serde_json::json;
        let key = match level {
            LogLevel::Off => "none",
            LogLevel::Error => "error",
            LogLevel::Warn => "warning",
            LogLevel::Info => "info",
            LogLevel::Debug => "debug",
        };
        match opts.target.kernel {
            Kernel::Xray => value["log"] = json!({"loglevel":key}),
            Kernel::Mihomo => {
                value["log-level"] = json!(if level == LogLevel::Off {
                    "silent"
                } else {
                    key
                })
            }
            Kernel::SingBox => {
                value["log"] = match level {
                    LogLevel::Off => json!({"disabled":true}),
                    LogLevel::Warn => json!({"level":"warn"}),
                    _ => json!({"level":key}),
                }
            }
        }
    }
    serde_json::to_string_pretty(&value)
        .map(Secret::new)
        .map_err(|_| Error::new(DiagnosticCode::Serialization, Stage::Build))
}

pub(crate) fn node_list(
    plan: &mut Plan<'_>,
    profile: &crate::Profile,
    kernel: Kernel,
) -> Result<Secret, Error> {
    use std::collections::{BTreeMap, BTreeSet};
    if plan.nodes.is_empty() {
        return Err(Error::new(DiagnosticCode::NoNodes, Stage::Export));
    }
    // Preserve display names where possible, mapping detours through the same
    // table. Reserve generated tags and built-in names to avoid collisions.
    let names: BTreeMap<_, _> = profile
        .nodes
        .iter()
        .map(|n| (&n.id, n.name.as_str()))
        .collect();
    let mut used: BTreeSet<_> = plan.nodes.iter().map(|n| n.tag.clone()).collect();
    used.extend(["DIRECT".to_owned(), "REJECT".to_owned()]);
    let mut tags = BTreeMap::new();
    for n in &plan.nodes {
        let name = names
            .get(n.id)
            .ok_or_else(|| Error::new(DiagnosticCode::InvalidReference, Stage::Export))?;
        let tag = if name.len() <= 512
            && !name.chars().any(char::is_control)
            && used.insert(name.to_string())
        {
            name.to_string()
        } else {
            n.tag.clone()
        };
        tags.insert(n.tag.clone(), tag);
    }
    let resolve = |tag: &String| {
        tags.get(tag)
            .cloned()
            .ok_or_else(|| Error::new(DiagnosticCode::InvalidReference, Stage::Export))
    };
    for n in &mut plan.nodes {
        n.tag = resolve(&n.tag)?;
        n.via = n.via.as_ref().map(resolve).transpose()?;
    }
    let (key, entries) = match kernel {
        Kernel::Mihomo => (
            "proxies",
            plan.nodes.iter().map(mihomo::outbound).collect::<Vec<_>>(),
        ),
        Kernel::SingBox => (
            "outbounds",
            plan.nodes.iter().map(singbox::outbound).collect(),
        ),
        Kernel::Xray => (
            "outbounds",
            plan.nodes
                .iter()
                .map(xray::outbound)
                .collect::<Option<_>>()
                .ok_or_else(|| Error::new(DiagnosticCode::UnsupportedParameter, Stage::Export))?,
        ),
    };
    serde_json::to_string_pretty(&BTreeMap::from([(key, entries)]))
        .map(Secret::new)
        .map_err(|_| Error::new(DiagnosticCode::Serialization, Stage::Export))
}
