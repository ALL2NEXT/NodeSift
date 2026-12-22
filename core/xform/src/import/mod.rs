mod expand;
mod nodes;
mod policy;

use crate::parse::Scope;
use crate::{
    Action, Diagnostic, DiagnosticCode as Code, Error, Format, Group, GroupId, Limits, NodeId,
    OutboundRef, Parsed, PolicyIr, Profile, Severity, Stage,
};
use serde_json::{Map, Value};
use std::collections::BTreeMap;

type Result<T> = std::result::Result<T, Code>;
// None reserves a tag belonging to an excluded virtual outbound.
type Names = BTreeMap<String, Option<OutboundRef>>;

// Consume every interpreted field. Anything left over must be isolated or rejected.
#[derive(Default)]
struct Fields(Map<String, Value>);

impl Fields {
    fn new(value: Value) -> Result<Self> {
        if let Value::Object(map) = value {
            Ok(Self(map))
        } else {
            Err(Code::InvalidField)
        }
    }
    fn object(&mut self, key: &str) -> Result<Self> {
        self.0
            .remove(key)
            .map(Self::new)
            .transpose()
            .map(Option::unwrap_or_default)
    }
    fn text(&mut self, key: &str) -> Result<Option<String>> {
        match self.0.remove(key) {
            None => Ok(None),
            Some(Value::String(s)) => Ok(Some(s)),
            _ => Err(Code::InvalidField),
        }
    }
    fn required(&mut self, key: &str) -> Result<String> {
        self.text(key)?
            .filter(|s| !s.trim().is_empty())
            .ok_or(Code::InvalidField)
    }
    fn flag(&mut self, key: &str) -> Result<Option<bool>> {
        self.0
            .remove(key)
            .map(|v| v.as_bool().ok_or(Code::InvalidField))
            .transpose()
    }
    fn number<T: TryFrom<u64>>(&mut self, key: &str) -> Result<Option<T>> {
        self.0
            .remove(key)
            .map(|v| {
                let n = v
                    .as_u64()
                    .or_else(|| v.as_str()?.parse().ok())
                    .ok_or(Code::InvalidField)?;
                T::try_from(n).map_err(|_| Code::InvalidField)
            })
            .transpose()
    }
    fn list(&mut self, key: &str) -> Result<Vec<Value>> {
        match self.0.remove(key) {
            None => Ok(vec![]),
            Some(Value::Array(v)) => Ok(v),
            _ => Err(Code::InvalidField),
        }
    }
    fn strings(&mut self, key: &str) -> Result<Vec<String>> {
        if matches!(self.0.get(key), Some(Value::String(_))) {
            return Ok(vec![self.required(key)?]);
        }
        self.list(key)?
            .into_iter()
            .map(|v| match v {
                Value::String(s) if !s.is_empty() => Ok(s),
                _ => Err(Code::InvalidField),
            })
            .collect()
    }
    fn done(self) -> Result<()> {
        if self.0.is_empty() {
            Ok(())
        } else {
            Err(Code::UnsupportedParameter)
        }
    }
}

fn reference(names: &Names, name: &str) -> Result<OutboundRef> {
    names
        .get(name)
        .and_then(Option::as_ref)
        .cloned()
        .ok_or(Code::InvalidReference)
}

fn action(r: OutboundRef) -> Action {
    match r {
        OutboundRef::Direct => Action::Direct,
        OutboundRef::Block => Action::Block,
        other => Action::Proxy(other),
    }
}

fn register(names: &mut Names, tag: String, r: Option<OutboundRef>) -> Result<()> {
    if tag.len() > 512 || tag.trim().is_empty() {
        return Err(Code::InvalidField);
    }
    if names.insert(tag, r).is_some() {
        return Err(Code::DuplicateId);
    }
    Ok(())
}

struct Entry {
    index: usize,
    kind: String,
    name: String,
    fields: Fields,
    target: OutboundRef,
}

fn collect(
    root: &mut Fields,
    format: Format,
    limits: &Limits,
    scope: Scope,
    diagnostics: &mut Vec<Diagnostic>,
) -> Result<(Names, Vec<Entry>)> {
    let mi = format == Format::Mihomo;
    let mut names = Names::new();
    let mut entries = Vec::new();
    if mi {
        register(&mut names, "DIRECT".into(), Some(OutboundRef::Direct))?;
        register(&mut names, "REJECT".into(), Some(OutboundRef::Block))?;
    }
    let outbounds = root.list(if mi { "proxies" } else { "outbounds" })?;
    let groups = if mi {
        root.list("proxy-groups")?
    } else {
        vec![]
    };
    let count = outbounds.len();
    if scope == Scope::Partial && count > limits.max_nodes {
        return Err(Code::ResourceLimit);
    }
    let mut nodes = 0;
    let mut group_count = 0;
    for (i, value) in outbounds.into_iter().chain(groups).enumerate() {
        let item = (|| -> Result<()> {
            let mut fields = Fields::new(value)?;
            let kind = fields.required(if format == Format::Xray {
                "protocol"
            } else {
                "type"
            })?;
            let kind = if scope != Scope::FullProfile && format != Format::Xray {
                nodes::canonical_kind(kind, &mut fields, format)?
            } else {
                kind
            };
            // Reserve virtual tags so a duplicate node cannot capture a detour
            // through a group. No virtual outbound is included in the node graph.
            if scope != Scope::FullProfile
                && matches!(
                    (format, kind.as_str()),
                    (
                        Format::SingBox,
                        "selector" | "urltest" | "direct" | "block" | "dns"
                    ) | (Format::Xray, "freedom" | "blackhole" | "dns" | "loopback")
                )
            {
                if let Some(tag) = fields.text("tag")? {
                    register(&mut names, tag, None)?;
                }
                return Ok(());
            }
            let tag = fields.text(if mi { "name" } else { "tag" })?;
            if mi && tag.is_none() && scope == Scope::FullProfile {
                return Err(Code::InvalidField);
            }
            let name = tag.clone().unwrap_or_else(|| format!("outbound-{}", i + 1));
            let target = match (format, kind.as_str()) {
                (Format::SingBox, "direct") | (Format::Xray, "freedom") => OutboundRef::Direct,
                (Format::Xray, "blackhole") => OutboundRef::Block,
                (Format::SingBox, "selector" | "urltest")
                | (Format::Mihomo, "select" | "url-test" | "fallback" | "load-balance") => {
                    if mi && i < count {
                        return Err(Code::InvalidField);
                    }
                    group_count += 1;
                    if group_count > limits.max_nodes {
                        return Err(Code::ResourceLimit);
                    }
                    OutboundRef::Group(GroupId(name.clone()))
                }
                _ if i >= count => return Err(Code::UnsupportedPolicy),
                _ => {
                    nodes += 1;
                    if nodes > limits.max_nodes {
                        return Err(Code::ResourceLimit);
                    }
                    OutboundRef::Node(NodeId(format!("node-{nodes}")))
                }
            };
            if let Some(tag) = tag {
                register(&mut names, tag, Some(target.clone()))?;
            }
            entries.push(Entry {
                index: i,
                kind,
                name,
                fields,
                target,
            });
            Ok(())
        })();
        if let Err(code) = item {
            if scope != Scope::Partial || matches!(code, Code::ResourceLimit | Code::DuplicateId) {
                return Err(code);
            }
            let section = if mi { "proxies" } else { "outbounds" };
            diagnostics.push(Diagnostic {
                path: Some(format!("{section}[{i}]")),
                ..Diagnostic::new(code, Severity::Error, Stage::Parse)
            });
        }
    }
    if scope != Scope::FullProfile && format == Format::Xray {
        entries = expand::accounts(entries, &mut names, limits)?;
    }
    Ok((names, entries))
}

fn group(
    mut fields: Fields,
    id: GroupId,
    format: Format,
    names: &Names,
    kind: &str,
) -> Result<Group> {
    use crate::GroupStrategy;
    let strategy = if matches!(kind, "select" | "selector") {
        GroupStrategy::Select
    } else {
        let url = crate::Secret::new(fields.required("url")?);
        let interval_seconds = if format == Format::SingBox {
            fields
                .required("interval")?
                .strip_suffix('s')
                .and_then(|v| v.parse().ok())
                .ok_or(Code::UnsupportedParameter)?
        } else {
            fields.number("interval")?.ok_or(Code::InvalidField)?
        };
        match kind {
            "urltest" | "url-test" => GroupStrategy::UrlTest {
                url,
                interval_seconds,
                tolerance_ms: fields
                    .number("tolerance")?
                    .unwrap_or(if format == Format::SingBox { 50 } else { 0 }),
            },
            "fallback" => GroupStrategy::Fallback {
                url,
                interval_seconds,
            },
            "load-balance" if fields.text("strategy")?.as_deref() == Some("round-robin") => {
                GroupStrategy::LoadBalance {
                    url,
                    interval_seconds,
                }
            }
            _ => return Err(Code::UnsupportedPolicy),
        }
    };
    let members = fields
        .strings(if format == Format::SingBox {
            "outbounds"
        } else {
            "proxies"
        })?
        .iter()
        .map(|s| reference(names, s))
        .collect::<Result<Vec<_>>>()?;
    let providers = if format == Format::Mihomo {
        fields
            .strings("use")?
            .into_iter()
            .map(crate::ProviderId)
            .collect()
    } else {
        vec![]
    };
    if members.is_empty() && providers.is_empty() {
        return Err(Code::InvalidField);
    }
    if format == Format::SingBox && strategy == GroupStrategy::Select {
        if let Some(default) = fields.text("default")? {
            if members.first() != Some(&reference(names, &default)?) {
                return Err(Code::UnsupportedPolicy);
            }
        }
    }
    fields.done()?;
    Ok(Group {
        id,
        strategy,
        members,
        providers,
    })
}

fn read(
    value: Value,
    format: Format,
    limits: &Limits,
    scope: Scope,
    diagnostics: &mut Vec<Diagnostic>,
    path: &mut Option<String>,
) -> Result<Profile> {
    let mut root = Fields::new(value)?;
    if scope != Scope::FullProfile {
        // Retain only inline nodes before interpreting any external policy.
        let key = if format == Format::Mihomo {
            "proxies"
        } else {
            "outbounds"
        };
        let count = root
            .0
            .get(key)
            .and_then(Value::as_array)
            .map_or(0, Vec::len);
        let omitted = root.0.len() > 1;
        root.0.retain(|k, _| k == key);
        let (names, entries) = collect(&mut root, format, limits, scope, diagnostics)?;
        if omitted || entries.len() < count {
            diagnostics.push(Diagnostic::new(
                Code::PolicyIgnored,
                Severity::Warning,
                Stage::Parse,
            ));
        }
        let mut profile = Profile::default();
        for entry in entries {
            let result = read_entries(
                std::iter::once(entry),
                &names,
                format,
                &mut profile,
                &mut PolicyIr::default(),
                diagnostics,
                path,
            );
            if let Err(code) = result {
                if scope != Scope::Partial
                    || matches!(
                        code,
                        Code::ResourceLimit | Code::InvalidReference | Code::ReferenceCycle
                    )
                {
                    return Err(code);
                }
                diagnostics.push(Diagnostic {
                    path: path.take(),
                    ..Diagnostic::new(code, Severity::Error, Stage::Parse)
                });
            }
        }
        return Ok(profile);
    }
    let runtime: &[&str] = match format {
        Format::Mihomo => &[
            "port",
            "socks-port",
            "mixed-port",
            "allow-lan",
            "bind-address",
            "log-level",
            "external-controller",
            "secret",
            "authentication",
        ],
        _ => &["inbounds", "log"],
    };
    for key in runtime {
        if root.0.remove(*key).is_some() {
            diagnostics.push(Diagnostic {
                path: Some((*key).into()),
                ..Diagnostic::new(Code::RuntimeIgnored, Severity::Warning, Stage::Parse)
            });
        }
    }
    let (names, entries) = collect(&mut root, format, limits, scope, diagnostics)?;
    let first = entries.first().map(|e| action(e.target.clone()));
    let mut profile = Profile::default();
    let mut policy = PolicyIr::default();
    if format == Format::Mihomo {
        for (id, value) in root.object("proxy-providers")?.0 {
            let mut provider = Fields::new(value)?;
            if provider.required("type")? != "http" {
                return Err(Code::UnsupportedPolicy);
            }
            policy.providers.push(crate::ProxyProvider {
                id: crate::ProviderId(id),
                location: crate::Secret::new(provider.required("url")?),
                interval_seconds: provider.number("interval")?,
            });
            if provider.text("path")?.is_some() {
                diagnostics.push(Diagnostic::new(
                    Code::RuntimeIgnored,
                    Severity::Warning,
                    Stage::Parse,
                ));
            }
            provider.done()?;
        }
    }
    read_entries(
        entries,
        &names,
        format,
        &mut profile,
        &mut policy,
        diagnostics,
        path,
    )?;
    *path = Some("dns".into());
    policy.dns = policy::dns(&mut root, format)?;
    *path = Some("rules".into());
    policy::read(&mut root, format, &names, first, &mut policy, limits, path)?;
    *path = None;
    root.done()?;
    if policy != PolicyIr::default() {
        profile.policy = Some(policy);
    }
    if profile.nodes.is_empty() && profile.policy.is_none() {
        return Err(Code::InvalidInput);
    }
    Ok(profile)
}

fn read_entries(
    entries: impl IntoIterator<Item = Entry>,
    names: &Names,
    format: Format,
    profile: &mut Profile,
    policy: &mut PolicyIr,
    diagnostics: &mut Vec<Diagnostic>,
    path: &mut Option<String>,
) -> Result<()> {
    for entry in entries {
        let Entry {
            index: i,
            kind,
            name,
            mut fields,
            target,
        } = entry;
        let section = if format != Format::Mihomo {
            "outbounds"
        } else if matches!(target, OutboundRef::Group(_)) {
            "proxy-groups"
        } else {
            "proxies"
        };
        let position = if section == "proxy-groups" {
            policy.groups.len()
        } else {
            i
        };
        *path = Some(format!("{section}[{position}]"));
        match target {
            OutboundRef::Direct | OutboundRef::Block => {
                if format == Format::Xray {
                    fields.object("settings")?.done()?;
                }
                fields.done()?;
            }
            OutboundRef::Group(id) => policy.groups.push(group(fields, id, format, names, &kind)?),
            OutboundRef::Node(id) => {
                let node = nodes::read(fields, format, &kind, id, name, names)?;
                crate::validate::check_connection(&node)?;
                if node.port == 0 {
                    return Err(Code::InvalidField);
                }
                if !node.extras.is_empty() {
                    diagnostics.push(Diagnostic {
                        path: path.clone(),
                        node_index: Some(profile.nodes.len()),
                        ..Diagnostic::new(Code::OpaqueExtras, Severity::Warning, Stage::Parse)
                    });
                }
                if matches!(&node.security, Some(crate::Security::Tls(t)) if t.verify_certificate==Some(false))
                {
                    diagnostics.push(Diagnostic {
                        path: path.clone(),
                        node_index: Some(profile.nodes.len()),
                        ..Diagnostic::new(
                            Code::VerificationDisabled,
                            Severity::Warning,
                            Stage::Parse,
                        )
                    });
                }
                profile.nodes.push(node);
            }
        }
    }
    Ok(())
}

pub(crate) fn parse(
    value: Value,
    format: Format,
    limits: &Limits,
    scope: Scope,
) -> std::result::Result<Parsed, Error> {
    let mut diagnostics = Vec::new();
    let mut path = None;
    let profile = match read(value, format, limits, scope, &mut diagnostics, &mut path) {
        Ok(p) => p,
        Err(code) => {
            diagnostics.push(Diagnostic {
                path,
                ..Diagnostic::new(code, Severity::Fatal, Stage::Parse)
            });
            return Err(Error { code, diagnostics });
        }
    };
    checked(profile, format, limits, diagnostics)
}

pub(crate) fn checked(
    profile: Profile,
    format: Format,
    limits: &Limits,
    mut diagnostics: Vec<Diagnostic>,
) -> std::result::Result<Parsed, Error> {
    if profile.nodes.is_empty() && profile.policy.is_none() {
        return Err(Error::new(Code::NoNodes, Stage::Parse).prepend(diagnostics));
    }
    let issues = crate::validate::structure(&profile, limits)
        .map_err(|e| e.prepend(std::mem::take(&mut diagnostics)))?;
    if let Some(issue) = issues.first() {
        let code = issue.code;
        diagnostics.extend(issues);
        return Err(Error { code, diagnostics });
    }
    Ok(Parsed {
        format,
        profile,
        diagnostics,
    })
}
