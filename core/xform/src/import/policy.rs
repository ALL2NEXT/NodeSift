use super::{Code, Fields, Format, Names, PolicyIr, Result, action, reference};
use crate::{
    Action, Condition, DnsPolicy, Limits, Match, Rule, RuleSet, RuleSetFormat, RuleSetId, Secret,
};
use serde_json::Value;

pub(super) fn dns(root: &mut Fields, format: Format) -> Result<Option<DnsPolicy>> {
    if !root.0.contains_key("dns") {
        return Ok(None);
    }
    let mut data = root.object("dns")?;
    let servers = match format {
        Format::SingBox => {
            let mut list = data.list("servers")?;
            if list.len() != 1 {
                return Err(Code::UnsupportedPolicy);
            }
            let mut server = Fields::new(list.pop().ok_or(Code::InvalidField)?)?;
            let tag = server.text("tag")?;
            if server.required("type")? != "udp"
                || server
                    .number::<u16>("server_port")?
                    .is_some_and(|v| v != 53)
                || data.text("final")?.is_some_and(|v| Some(v) != tag)
            {
                return Err(Code::UnsupportedPolicy);
            }
            let ip = server.required("server")?;
            server.done()?;
            vec![ip]
        }
        Format::Xray => data.strings("servers")?,
        Format::Mihomo => {
            if data.flag("enable")? != Some(true) {
                return Err(Code::UnsupportedPolicy);
            }
            data.strings("nameserver")?
        }
        _ => return Err(Code::InvalidInput),
    };
    data.done()?;
    if servers.is_empty()
        || servers
            .iter()
            .any(|s| s.parse::<std::net::IpAddr>().is_err())
    {
        return Err(Code::UnsupportedPolicy);
    }
    Ok(Some(DnsPolicy {
        source: Some(format),
        servers: servers.into_iter().map(Secret::new).collect(),
    }))
}

fn sets(data: &mut Fields, format: Format) -> Result<Vec<RuleSet>> {
    let mut sets = Vec::new();
    if format == Format::SingBox {
        for value in data.list("rule_set")? {
            let mut entry = Fields::new(value)?;
            if entry.required("type")? != "remote" {
                return Err(Code::UnsupportedPolicy);
            }
            let kind = match entry.required("format")?.as_str() {
                "binary" => RuleSetFormat::SingBoxBinary,
                "source" => RuleSetFormat::SingBoxSource,
                _ => return Err(Code::UnsupportedPolicy),
            };
            sets.push(RuleSet {
                id: RuleSetId(entry.required("tag")?),
                location: Secret::new(entry.required("url")?),
                format: Some(kind),
            });
            entry.done()?;
        }
    } else if format == Format::Mihomo {
        for (name, v) in data.object("rule-providers")?.0 {
            let mut entry = Fields::new(v)?;
            if entry.required("type")? != "http"
                || entry.required("behavior")? != "domain"
                || entry.text("format")?.is_some_and(|s| s != "yaml")
            {
                return Err(Code::UnsupportedPolicy);
            }
            let interval_seconds = entry.number("interval")?;
            sets.push(RuleSet {
                id: RuleSetId(name),
                location: Secret::new(entry.required("url")?),
                format: Some(RuleSetFormat::MihomoDomainYaml { interval_seconds }),
            });
            entry.done()?;
        }
    }
    Ok(sets)
}

fn sing_rule(mut rule: Fields, names: &Names, last: bool) -> Result<(Vec<Match>, Action)> {
    let dest = match rule.text("action")?.as_deref() {
        Some("reject") => Action::Block,
        None | Some("route") => action(reference(names, &rule.required("outbound")?)?),
        _ => return Err(Code::UnsupportedPolicy),
    };
    if rule.0.contains_key("network") && last && dest == Action::Block {
        let mut net = rule.strings("network")?;
        net.sort();
        if net != ["tcp", "udp"] {
            return Err(Code::UnsupportedPolicy);
        }
        rule.done()?;
        return Ok((Vec::new(), dest));
    }
    let mut terms = Vec::new();
    for key in [
        "domain",
        "domain_suffix",
        "domain_keyword",
        "ip_cidr",
        "rule_set",
    ] {
        if !rule.0.contains_key(key) {
            continue;
        }
        if !terms.is_empty() {
            return Err(Code::UnsupportedPolicy);
        }
        for text in rule.strings(key)? {
            terms.push(match key {
                "domain" => Match::Domain(text),
                "domain_suffix" => Match::DomainSuffix(text),
                "domain_keyword" => Match::DomainKeyword(text),
                "ip_cidr" => Match::IpCidr(text),
                _ => Match::RuleSet(RuleSetId(text)),
            });
        }
        if terms.is_empty() {
            return Err(Code::InvalidField);
        }
    }
    rule.done()?;
    if terms.is_empty() {
        return Err(Code::UnsupportedPolicy);
    }
    Ok((terms, dest))
}

fn xray_rule(mut rule: Fields, names: &Names) -> Result<(Vec<Match>, Action)> {
    if rule.text("type")?.is_some_and(|v| v != "field") {
        return Err(Code::UnsupportedPolicy);
    }
    let dest = action(reference(names, &rule.required("outboundTag")?)?);
    if rule.0.contains_key("ip") {
        let ips = rule.strings("ip")?;
        rule.done()?;
        if ips.is_empty() || ips.iter().any(|s| crate::ir::cidr_address(s).is_none()) {
            return Err(Code::UnsupportedPolicy);
        }
        return Ok((ips.into_iter().map(Match::IpCidr).collect(), dest));
    }
    let terms = rule
        .strings("domain")?
        .into_iter()
        .map(|s| match s.split_once(':') {
            Some(("full", domain)) => Ok(Match::Domain(domain.into())),
            Some(("domain", domain)) => Ok(Match::DomainSuffix(domain.into())),
            Some(("keyword", keyword)) => Ok(Match::DomainKeyword(keyword.into())),
            _ => Err(Code::UnsupportedPolicy),
        })
        .collect::<Result<Vec<_>>>()?;
    rule.done()?;
    if terms.is_empty() {
        return Err(Code::UnsupportedPolicy);
    }
    Ok((terms, dest))
}

fn mihomo_rule(value: Value, names: &Names, last: bool) -> Result<(Vec<Match>, Action)> {
    let parts: Vec<_> = value
        .as_str()
        .ok_or(Code::InvalidField)?
        .split(',')
        .map(str::trim)
        .collect();
    let (terms, target) = match parts.as_slice() {
        ["MATCH", dest] if last => (vec![], dest),
        ["DOMAIN", s, dest] => (vec![Match::Domain((*s).into())], dest),
        ["DOMAIN-SUFFIX", s, dest] => (vec![Match::DomainSuffix((*s).into())], dest),
        ["DOMAIN-KEYWORD", s, dest] => (vec![Match::DomainKeyword((*s).into())], dest),
        [kind @ ("IP-CIDR" | "IP-CIDR6"), s, dest, "no-resolve"] => {
            let address = crate::ir::cidr_address(s).ok_or(Code::InvalidField)?;
            if address.is_ipv6() != (*kind == "IP-CIDR6") {
                return Err(Code::InvalidField);
            }
            (vec![Match::IpCidr((*s).into())], dest)
        }
        ["RULE-SET", s, dest] => (vec![Match::RuleSet(RuleSetId((*s).into()))], dest),
        _ => return Err(Code::UnsupportedPolicy),
    };
    Ok((terms, action(reference(names, target)?)))
}

pub(super) fn read(
    root: &mut Fields,
    format: Format,
    names: &Names,
    first: Option<Action>,
    p: &mut PolicyIr,
    limits: &Limits,
    path: &mut Option<String>,
) -> Result<()> {
    let mut data = match format {
        Format::Mihomo => std::mem::take(root),
        Format::SingBox => root.object("route")?,
        Format::Xray => root.object("routing")?,
        _ => return Err(Code::InvalidInput),
    };
    p.rule_sets = sets(&mut data, format)?;
    let explicit = if format == Format::SingBox {
        data.text("final")?
    } else {
        None
    };
    p.final_action = match format {
        Format::Mihomo => {
            let mode = data.text("mode")?;
            if mode
                .as_ref()
                .is_some_and(|m| !m.eq_ignore_ascii_case("rule"))
            {
                return Err(Code::UnsupportedPolicy);
            }
            (mode.is_some() || data.0.contains_key("rules")).then_some(Action::Direct)
        }
        Format::SingBox => {
            if let Some(tag) = &explicit {
                Some(action(reference(names, tag)?))
            } else {
                first
            }
        }
        Format::Xray => {
            if data.text("domainStrategy")?.is_some_and(|s| s != "AsIs") {
                return Err(Code::UnsupportedPolicy);
            }
            first
        }
        _ => return Err(Code::InvalidInput),
    };
    let rules = data.list("rules")?;
    let count = rules.len();
    if count > limits.max_rules.saturating_add(1) {
        return Err(Code::ResourceLimit);
    }
    for (i, value) in rules.into_iter().enumerate() {
        *path = Some(format!("rules[{i}]"));
        let last = i + 1 == count;
        let (terms, dest) = match format {
            Format::Mihomo => mihomo_rule(value, names, last)?,
            Format::Xray => xray_rule(Fields::new(value)?, names)?,
            _ => sing_rule(Fields::new(value)?, names, last)?,
        };
        if terms.is_empty() {
            if explicit.is_some() {
                return Err(Code::UnsupportedPolicy);
            }
            p.final_action = Some(dest);
        } else {
            if terms.len() > limits.max_rules.saturating_sub(p.rules.len()) {
                return Err(Code::ResourceLimit);
            }
            p.rules.extend(terms.into_iter().map(|t| Rule {
                when: Condition::Is(t),
                then: dest.clone(),
            }));
        }
    }
    *path = None;
    data.done()
}
