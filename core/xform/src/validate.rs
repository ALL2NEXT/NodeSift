use crate::{
    Action, BuildOptions, Condition, Diagnostic, DiagnosticCode as Code, Error, IR_VERSION, Limits,
    Match, OutboundRef, PolicyIr, Profile, Protocol, RuleSetId, Security, Severity, Stage,
    Transport, ValidationReport,
};
use std::collections::{BTreeMap, BTreeSet, VecDeque};

pub(crate) fn check_limits(profile: &Profile, limits: &Limits, stage: Stage) -> Result<(), Error> {
    if profile.nodes.len() > limits.max_nodes {
        return Err(Error::new(Code::ResourceLimit, stage));
    }
    if let Some(policy) = &profile.policy {
        policy_limits(policy, limits, stage)?;
    }
    Ok(())
}

pub(crate) fn policy_limits(p: &PolicyIr, limits: &Limits, stage: Stage) -> Result<(), Error> {
    let rules = &p.rules;
    if rules.len() > limits.max_rules
        || p.groups.len() > limits.max_nodes
        || p.providers.len() > limits.max_nodes
        || p.rule_sets.len() > limits.max_rules
    {
        return Err(Error::new(Code::ResourceLimit, stage));
    }
    for rule in rules {
        let mut pending = vec![(&rule.when, 1usize)];
        while let Some((condition, depth)) = pending.pop() {
            if depth > limits.max_condition_depth {
                return Err(Error::new(Code::ResourceLimit, stage));
            }
            match condition {
                Condition::All(children) | Condition::Any(children) => {
                    pending.extend(children.iter().map(|c| (c, depth + 1)));
                }
                Condition::Not(child) => pending.push((child, depth + 1)),
                Condition::Is(_) => {}
            }
        }
    }
    Ok(())
}

fn issue(code: Code, path: impl Into<String>, node_index: Option<usize>) -> Diagnostic {
    Diagnostic {
        path: Some(path.into()),
        node_index,
        ..Diagnostic::new(code, Severity::Error, Stage::Validate)
    }
}

type Graph<'a> = BTreeMap<OutboundRef, &'a [OutboundRef]>;

/// Validate the combined graph because group members can dial through other groups.
fn check_graph(graph: &Graph<'_>, limit: usize) -> Result<(), Code> {
    // Topological traversal tracks the longest path even for shared subgraphs.
    let mut counts: BTreeMap<_, _> = graph.keys().map(|id| (id, (0usize, 0usize))).collect();
    for &edges in graph.values() {
        for edge in edges {
            if let Some((incoming, _)) = counts.get_mut(edge) {
                *incoming += 1;
            }
        }
    }
    let mut queue: VecDeque<_> = counts
        .iter()
        .filter_map(|(&id, &(incoming, depth))| (incoming == 0).then_some((id, depth)))
        .collect();
    let mut visited = 0;
    while let Some((id, depth)) = queue.pop_front() {
        if depth > limit {
            return Err(Code::ResourceLimit);
        }
        visited += 1;
        if let Some(&edges) = graph.get(id) {
            for edge in edges {
                if let Some((incoming, longest)) = counts.get_mut(edge) {
                    *longest = (*longest).max(depth + 1);
                    *incoming -= 1;
                    if *incoming == 0 {
                        queue.push_back((edge, *longest));
                    }
                }
            }
        }
    }
    if visited != graph.len() {
        return Err(Code::ReferenceCycle);
    }
    Ok(())
}

fn check_condition(condition: &Condition, sets: &BTreeSet<&RuleSetId>) -> Result<(), Code> {
    let mut pending = vec![condition];
    while let Some(c) = pending.pop() {
        match c {
            Condition::Is(Match::RuleSet(id)) if !sets.contains(id) => {
                return Err(Code::InvalidReference);
            }
            Condition::Is(Match::Domain(s) | Match::DomainSuffix(s)) if s.trim().is_empty() => {
                return Err(Code::InvalidField);
            }
            Condition::Is(Match::DomainKeyword(s))
                if s.is_empty()
                    || s.len() > 253
                    || !s
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'.' | b'_')) =>
            {
                return Err(Code::InvalidField);
            }
            Condition::Is(Match::IpCidr(s)) if crate::ir::cidr_address(s).is_none() => {
                return Err(Code::InvalidField);
            }
            Condition::Is(_) => {}
            Condition::Not(child) => pending.push(child),
            Condition::Any(children) | Condition::All(children) => {
                if children.is_empty() {
                    return Err(Code::InvalidField);
                }
                pending.extend(children.iter().rev());
            }
        }
    }
    Ok(())
}

fn unresolved(action: &Action, graph: &Graph<'_>) -> bool {
    matches!(action, Action::Proxy(id) if !graph.contains_key(id))
}

pub(crate) fn check_connection(node: &crate::NodeIr) -> Result<(), Code> {
    use Protocol::*;
    match &node.protocol {
        Naive(c) if c.username.expose().is_empty() || c.password.expose().is_empty() => {
            return Err(Code::InvalidField);
        }
        WireGuard {
            private_key,
            public_key,
            ..
        } if private_key.expose().is_empty() || public_key.expose().is_empty() => {
            return Err(Code::InvalidField);
        }
        Socks4 { .. } | WireGuard { .. }
            if matches!(
                node.security,
                Some(Security::Tls(_) | Security::Reality { .. })
            ) =>
        {
            return Err(Code::SecurityConflict);
        }
        Vless { uuid, .. } | Vmess { uuid, .. } | Tuic { uuid, .. }
            if !crate::ir::is_uuid(uuid.expose()) =>
        {
            return Err(Code::InvalidField);
        }
        Trojan { password }
        | AnyTls { password, .. }
        | Tuic { password, .. }
        | Shadowsocks { password, .. }
            if password.expose().is_empty() =>
        {
            return Err(Code::InvalidField);
        }
        Shadowsocks { method, .. } if method.trim().is_empty() => return Err(Code::InvalidField),
        Hysteria2 {
            obfs,
            obfs_password,
            ..
        } if obfs.is_some() != obfs_password.is_some() => return Err(Code::InvalidField),
        _ => {}
    }
    let quic = matches!(
        node.protocol,
        Tuic { .. } | Hysteria { .. } | Hysteria2 { .. }
    );
    if quic
        && node
            .transport
            .as_ref()
            .is_some_and(|t| *t != Transport::Quic)
    {
        return Err(Code::UnsupportedTransport);
    }
    if (quic
        || matches!(
            node.protocol,
            Trojan { .. } | AnyTls { .. } | Naive(_) | Masque { .. }
        ))
        && node.security == Some(Security::Plain)
    {
        return Err(Code::SecurityConflict);
    }
    if let Some(Security::Reality {
        tls, public_key, ..
    }) = &node.security
    {
        if public_key.expose().is_empty() || tls.verify_certificate == Some(false) {
            return Err(Code::SecurityConflict);
        }
    }
    Ok(())
}

fn index_outbounds<'a>(profile: &'a Profile, diagnostics: &mut Vec<Diagnostic>) -> Graph<'a> {
    let mut graph = Graph::new();
    for (i, node) in profile.nodes.iter().enumerate() {
        if let Err(code) = check_connection(node) {
            diagnostics.push(issue(code, format!("nodes[{i}].protocol"), Some(i)));
        }
        for (field, invalid) in [
            ("id", node.id.0.trim().is_empty()),
            ("name", node.name.trim().is_empty()),
            ("server", node.server.trim().is_empty()),
            ("port", node.port == 0),
        ] {
            if invalid {
                diagnostics.push(issue(
                    Code::InvalidField,
                    format!("nodes[{i}].{field}"),
                    Some(i),
                ));
            }
        }
        if graph
            .insert(OutboundRef::Node(node.id.clone()), node.dial.via.as_slice())
            .is_some()
        {
            diagnostics.push(issue(Code::DuplicateId, format!("nodes[{i}].id"), Some(i)));
        }
    }
    if let Some(policy) = &profile.policy {
        for (i, group) in policy.groups.iter().enumerate() {
            if group.id.0.trim().is_empty()
                || (group.members.is_empty() && group.providers.is_empty())
            {
                diagnostics.push(issue(
                    Code::InvalidField,
                    format!("policy.groups[{i}]"),
                    None,
                ));
            }
            if graph
                .insert(OutboundRef::Group(group.id.clone()), &group.members)
                .is_some()
            {
                diagnostics.push(issue(
                    Code::DuplicateId,
                    format!("policy.groups[{i}].id"),
                    None,
                ));
            }
        }
    }
    graph
}

fn check_policy(policy: &PolicyIr, graph: &Graph<'_>, diagnostics: &mut Vec<Diagnostic>) {
    let mut providers = BTreeSet::new();
    for (i, p) in policy.providers.iter().enumerate() {
        if p.id.0.trim().is_empty() || p.location.expose().trim().is_empty() {
            diagnostics.push(issue(
                Code::InvalidField,
                format!("policy.providers[{i}]"),
                None,
            ));
        }
        if !providers.insert(&p.id) {
            diagnostics.push(issue(
                Code::DuplicateId,
                format!("policy.providers[{i}].id"),
                None,
            ));
        }
    }
    for (i, group) in policy.groups.iter().enumerate() {
        use crate::GroupStrategy;
        if let GroupStrategy::UrlTest {
            url,
            interval_seconds,
            ..
        }
        | GroupStrategy::Fallback {
            url,
            interval_seconds,
        }
        | GroupStrategy::LoadBalance {
            url,
            interval_seconds,
        } = &group.strategy
        {
            if *interval_seconds == 0
                || !https_endpoint(url.expose())
                || group
                    .members
                    .iter()
                    .any(|m| matches!(m, OutboundRef::Block))
            {
                diagnostics.push(issue(
                    Code::InvalidField,
                    format!("policy.groups[{i}].strategy"),
                    None,
                ));
            }
        }
        if group.providers.iter().any(|id| !providers.contains(id)) {
            diagnostics.push(issue(
                Code::InvalidReference,
                format!("policy.groups[{i}].providers"),
                None,
            ));
        }
        if group.members.iter().any(|id| {
            !matches!(id, OutboundRef::Direct | OutboundRef::Block) && !graph.contains_key(id)
        }) {
            diagnostics.push(issue(
                Code::InvalidReference,
                format!("policy.groups[{i}].members"),
                None,
            ));
        }
    }
    let mut sets = BTreeSet::new();
    for (i, set) in policy.rule_sets.iter().enumerate() {
        if set.id.0.trim().is_empty() || set.location.expose().trim().is_empty() {
            diagnostics.push(issue(
                Code::InvalidField,
                format!("policy.rule_sets[{i}]"),
                None,
            ));
        }
        if !sets.insert(&set.id) {
            diagnostics.push(issue(
                Code::DuplicateId,
                format!("policy.rule_sets[{i}].id"),
                None,
            ));
        }
    }
    for (i, rule) in policy.rules.iter().enumerate() {
        if let Err(code) = check_condition(&rule.when, &sets) {
            diagnostics.push(issue(code, format!("policy.rules[{i}].when"), None));
        }
        if unresolved(&rule.then, graph) {
            diagnostics.push(issue(
                Code::InvalidReference,
                format!("policy.rules[{i}].then"),
                None,
            ));
        }
    }
    if policy
        .final_action
        .as_ref()
        .is_some_and(|a| unresolved(a, graph))
    {
        diagnostics.push(issue(Code::InvalidReference, "policy.final_action", None));
    }
    if policy.dns.as_ref().is_some_and(|d| {
        d.servers.is_empty() || d.servers.iter().any(|s| s.expose().trim().is_empty())
    }) {
        diagnostics.push(issue(Code::InvalidField, "policy.dns.servers", None));
    }
}

pub(crate) fn https_endpoint(url: &str) -> bool {
    let Some(value) = url.strip_prefix("https://") else {
        return false;
    };
    let authority = value.split(['/', '?', '#']).next().unwrap_or_default();
    !authority.is_empty()
        && !authority.contains('@')
        && !url.contains(['\\', '#'])
        && !url.chars().any(|c| c.is_control() || c.is_whitespace())
}

/// Collect structural issues without treating an unknown target capability as verified.
pub(crate) fn structure(profile: &Profile, limits: &Limits) -> Result<Vec<Diagnostic>, Error> {
    if profile.ir_version != IR_VERSION {
        return Err(Error::new(Code::UnsupportedIrVersion, Stage::Validate));
    }
    check_limits(profile, limits, Stage::Validate)?;
    let mut diagnostics = Vec::new();
    if profile.nodes.is_empty()
        && profile
            .policy
            .as_ref()
            .is_none_or(|p| *p == PolicyIr::default())
    {
        diagnostics.push(issue(Code::InvalidField, "nodes", None));
    }
    let graph = index_outbounds(profile, &mut diagnostics);
    if let Some(policy) = &profile.policy {
        check_policy(policy, &graph, &mut diagnostics);
    }
    for (i, node) in profile.nodes.iter().enumerate() {
        if node
            .dial
            .via
            .as_ref()
            .is_some_and(|id| !graph.contains_key(id))
        {
            diagnostics.push(issue(
                Code::InvalidReference,
                format!("nodes[{i}].dial.via"),
                Some(i),
            ));
        }
    }
    if let Err(code) = check_graph(&graph, limits.max_reference_depth) {
        diagnostics.push(issue(code, "outbounds", None));
    }
    Ok(diagnostics)
}

/// Collect structural issues without treating an unknown target capability as verified.
pub fn validate(profile: &Profile, opts: &BuildOptions) -> Result<ValidationReport, Error> {
    crate::lowering::prepare(profile, opts).map(|(report, _)| report)
}
