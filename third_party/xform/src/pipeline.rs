use crate::{
    Action, Diagnostic, DiagnosticCode as Code, Error, Limits, NodeId, NodeIr, OutboundRef,
    Profile, Protocol, Secret, Security, Severity, Stage, Transport, validate::structure,
};
use std::{
    collections::{BTreeMap, BTreeSet},
    fmt,
    net::IpAddr,
};

/// Ephemeral connection identity. Do not use as a persistent ID or log as a credential proxy.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Fingerprint([u8; 32]);

impl fmt::Debug for Fingerprint {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Fingerprint([REDACTED])")
    }
}

fn canonical_host(host: &str) -> String {
    host.parse::<IpAddr>()
        .map_or_else(|_| host.to_ascii_lowercase(), |ip| ip.to_string())
}

/// Normalize connection identifiers without filling in absent optional fields.
pub fn normalize(node: &mut NodeIr) {
    node.server = canonical_host(&node.server);
    if let Some(Security::Tls(tls) | Security::Reality { tls, .. }) = &mut node.security {
        if let Some(sni) = &mut tls.server_name {
            *sni = canonical_host(sni);
        }
    }
    if let Protocol::Vless { uuid, .. }
    | Protocol::Vmess { uuid, .. }
    | Protocol::Tuic { uuid, .. } = &mut node.protocol
    {
        if crate::ir::is_uuid(uuid.expose()) {
            *uuid = Secret::new(uuid.expose().to_ascii_lowercase());
        }
    }
}

/// Hash the connection fields only. Normalize known sharing defaults on a private copy.
pub fn fingerprint(node: &NodeIr) -> Result<Fingerprint, Error> {
    let mut n = node.clone();
    normalize(&mut n);
    // Xray emits explicit RAW even when other formats omit the default transport.
    n.transport.get_or_insert(match n.protocol {
        Protocol::Hysteria { .. } | Protocol::Hysteria2 { .. } | Protocol::Tuic { .. } => {
            Transport::Quic
        }
        _ => Transport::Tcp,
    });
    if let Some(Transport::WebSocket { path, .. } | Transport::HttpUpgrade { path, .. }) =
        &mut n.transport
    {
        path.get_or_insert_with(|| Secret::new("/"));
    }
    match &mut n.protocol {
        Protocol::Vless {
            encryption, flow, ..
        } => {
            encryption.get_or_insert_with(|| Secret::new("none"));
            if flow.as_deref() == Some("") {
                *flow = None;
            }
            n.security.get_or_insert(Security::Plain);
        }
        Protocol::Vmess {
            cipher, alter_id, ..
        } => {
            cipher.get_or_insert_with(|| "auto".into());
            alter_id.get_or_insert(0);
            n.security.get_or_insert(Security::Plain);
        }
        _ => {}
    }
    let bytes = serde_json::to_vec(&(
        &n.server,
        n.port,
        n.udp,
        &n.protocol,
        &n.transport,
        &n.security,
        &n.dial,
        &n.extras,
    ))
    .map_err(|_| Error::new(Code::InvalidInput, Stage::Process))?;
    Ok(Fingerprint(*blake3::hash(&bytes).as_bytes()))
}

fn checked(profile: &Profile) -> Result<(), Error> {
    let diagnostics = structure(profile, &Limits::default())?;
    if let Some(first) = diagnostics.first() {
        return Err(Error {
            code: first.code,
            diagnostics,
        });
    }
    Ok(())
}

fn rewrite(reference: &mut OutboundRef, ids: &BTreeMap<NodeId, NodeId>) {
    if let OutboundRef::Node(id) = reference {
        if let Some(replacement) = ids.get(id) {
            *id = replacement.clone();
        }
    }
}

fn redirect(profile: &mut Profile, ids: &BTreeMap<NodeId, NodeId>) {
    for node in &mut profile.nodes {
        if let Some(reference) = &mut node.dial.via {
            rewrite(reference, ids);
        }
    }
    if let Some(policy) = &mut profile.policy {
        let affected: BTreeSet<_> = ids.values().collect();
        for group in &mut policy.groups {
            // Only collapse members whose IDs were merged. Other duplicates can be intentional.
            let mut seen = BTreeSet::new();
            group.members.retain_mut(|member| {
                rewrite(member, ids);
                match member {
                    OutboundRef::Node(id) if affected.contains(id) => seen.insert(id.clone()),
                    _ => true,
                }
            });
        }
        for action in policy
            .rules
            .iter_mut()
            .map(|rule| &mut rule.then)
            .chain(&mut policy.final_action)
        {
            if let Action::Proxy(reference) = action {
                rewrite(reference, ids);
            }
        }
    }
}

/// Explicitly materialize an application selection for kernels without native groups.
/// Resolve one group at a time. Failed selections leave the profile unchanged.
pub fn select_group(
    profile: &mut Profile,
    id: &crate::GroupId,
    selected: &OutboundRef,
) -> Result<(), Error> {
    checked(profile)?;
    let mut result = profile.clone();
    let missing = || Error::new(Code::InvalidReference, Stage::Process);
    let policy = result.policy.as_mut().ok_or_else(missing)?;
    let index = policy
        .groups
        .iter()
        .position(|g| &g.id == id && g.members.contains(selected))
        .ok_or_else(missing)?;
    policy.groups.remove(index);
    let key = OutboundRef::Group(id.clone());
    for reference in result
        .nodes
        .iter_mut()
        .filter_map(|n| n.dial.via.as_mut())
        .chain(policy.groups.iter_mut().flat_map(|g| g.members.iter_mut()))
    {
        if *reference == key {
            *reference = selected.clone();
        }
    }
    for action in policy
        .rules
        .iter_mut()
        .map(|r| &mut r.then)
        .chain(&mut policy.final_action)
    {
        if matches!(action, Action::Proxy(r) if *r == key) {
            *action = match selected {
                OutboundRef::Block => Action::Block,
                OutboundRef::Direct => Action::Direct,
                r => Action::Proxy(r.clone()),
            };
        }
    }
    checked(&result)?;
    *profile = result;
    Ok(())
}

/// First occurrence wins. Recheck chained nodes after their upstream references collapse.
pub fn deduplicate(profile: &mut Profile) -> Result<Vec<Diagnostic>, Error> {
    checked(profile)?;
    let mut result = profile.clone();
    let positions: BTreeMap<_, _> = profile
        .nodes
        .iter()
        .enumerate()
        .map(|(i, n)| (&n.id, i))
        .collect();
    let mut diagnostics = Vec::new();
    loop {
        let mut first = BTreeMap::new();
        let mut ids = BTreeMap::new();
        for node in &result.nodes {
            let retained = first
                .entry(fingerprint(node)?)
                .or_insert_with(|| node.id.clone());
            if *retained != node.id {
                ids.insert(node.id.clone(), retained.clone());
                diagnostics.push(Diagnostic {
                    node_index: positions.get(&node.id).copied(),
                    ..Diagnostic::new(Code::DuplicateNode, Severity::Warning, Stage::Process)
                });
            }
        }
        if ids.is_empty() {
            break;
        }
        result.nodes.retain(|n| !ids.contains_key(&n.id));
        redirect(&mut result, &ids);
    }
    checked(&result)?;
    *profile = result;
    Ok(diagnostics)
}

/// Refuse dangling references. The original profile is unchanged on failure.
pub fn filter_nodes(
    profile: &mut Profile,
    mut keep: impl FnMut(&NodeIr) -> bool,
) -> Result<(), Error> {
    checked(profile)?;
    let mut result = profile.clone();
    result.nodes.retain(|node| keep(node));
    checked(&result)?;
    *profile = result;
    Ok(())
}

/// Only display names change. Collect and check all replacements before applying them.
pub fn rename_nodes(
    profile: &mut Profile,
    rename: impl FnMut(&NodeIr) -> String,
) -> Result<(), Error> {
    let names: Vec<_> = profile.nodes.iter().map(rename).collect();
    if names.iter().any(|s| s.trim().is_empty()) {
        return Err(Error::new(Code::InvalidField, Stage::Process));
    }
    for (node, name) in profile.nodes.iter_mut().zip(names) {
        node.name = name;
    }
    Ok(())
}

/// Append a node batch. References within the batch follow renamed IDs.
/// External references are resolved against the destination policy and nodes.
pub fn merge_nodes(
    profile: &mut Profile,
    incoming: &[NodeIr],
) -> Result<BTreeMap<NodeId, NodeId>, Error> {
    let limits = Limits::default();
    if profile.nodes.len().saturating_add(incoming.len()) > limits.max_nodes {
        return Err(Error::new(Code::ResourceLimit, Stage::Process));
    }
    if !profile.nodes.is_empty() || profile.policy.is_some() {
        checked(profile)?;
    }
    let mut used: BTreeSet<_> = profile.nodes.iter().map(|n| n.id.clone()).collect();
    let reserved: BTreeSet<_> = incoming.iter().map(|n| n.id.clone()).collect();
    if reserved.len() != incoming.len() {
        return Err(Error::new(Code::DuplicateId, Stage::Process));
    }
    for node in incoming {
        if let Some(OutboundRef::Node(id)) = &node.dial.via {
            if !reserved.contains(id) && !used.contains(id) {
                return Err(Error::new(Code::InvalidReference, Stage::Process));
            }
        }
    }
    let mut ids = BTreeMap::new();
    let mut next = 1;
    let mut nodes = incoming.to_vec();
    for node in &mut nodes {
        let original = node.id.clone();
        if used.contains(&original) {
            loop {
                let candidate = NodeId(format!("node-{next}"));
                next += 1;
                if !reserved.contains(&candidate) && !used.contains(&candidate) {
                    node.id = candidate;
                    break;
                }
            }
        }
        used.insert(node.id.clone());
        ids.insert(original, node.id.clone());
    }
    for node in &mut nodes {
        if let Some(reference) = &mut node.dial.via {
            rewrite(reference, &ids);
        }
    }
    let mut result = profile.clone();
    result.nodes.extend(nodes);
    checked(&result)?;
    *profile = result;
    Ok(ids)
}
