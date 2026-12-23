use crate::{
    Diagnostic, DiagnosticCode as Code, Error, Format, IR_VERSION, ImportOptions, ImportedNodes,
    Limits, Parsed, Profile, Severity, Stage,
};
use serde_json::Value;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Scope {
    NodesOnly,
    Partial,
    FullProfile,
}

/// Extract inline proxy nodes without interpreting external routing, DNS or runtime settings.
/// Node references must resolve within the returned nodes. No provider is fetched.
pub fn extract_nodes(input: &str, opts: &ImportOptions) -> Result<ImportedNodes, Error> {
    let parsed = read(input, opts.input_hint, &opts.limits, Scope::NodesOnly)?;
    Ok(ImportedNodes {
        format: parsed.format,
        nodes: parsed.profile.nodes,
        diagnostics: parsed.diagnostics,
    })
}

pub fn parse(input: &str, hint: Option<Format>) -> Result<Parsed, Error> {
    parse_with_limits(input, hint, &Limits::default())
}

pub fn parse_with_limits(
    input: &str,
    hint: Option<Format>,
    limits: &Limits,
) -> Result<Parsed, Error> {
    read(input, hint, limits, Scope::FullProfile)
}

pub(crate) fn read(
    input: &str,
    hint: Option<Format>,
    limits: &Limits,
    scope: Scope,
) -> Result<Parsed, Error> {
    if input.len() > limits.max_input_bytes {
        return Err(Error::new(Code::ResourceLimit, Stage::Detect));
    }
    let input = input.trim().trim_start_matches('\u{feff}').trim();
    if input.is_empty() {
        return Err(Error::new(Code::InvalidInput, Stage::Detect));
    }
    let json = input.starts_with(['{', '[']);
    let mut value = if json {
        json_document(input, limits)?
    } else if yaml_document(input, scope) {
        crate::yaml::load(input, limits.max_yaml_depth)?
    } else {
        let parsed = crate::uri::parse_list(input, hint, limits)?;
        if scope != Scope::FullProfile {
            return crate::import::checked(
                parsed.profile,
                parsed.format,
                limits,
                parsed.diagnostics,
            );
        }
        return Ok(parsed);
    };
    if scope != Scope::FullProfile
        && value.get("outbounds").is_none()
        && value.get("proxies").is_none()
        && value.get("ir_version").is_none()
    {
        let sample = value.as_array().and_then(|v| v.first()).unwrap_or(&value);
        let mi = sample.get("type").is_some()
            && sample.get("port").is_some()
            && sample.get("server").is_some();
        if mi
            || sample.get("protocol").is_some()
            || (sample.get("type").is_some() && sample.get("server_port").is_some())
        {
            let items = if value.is_array() {
                value
            } else {
                Value::Array(vec![value])
            };
            let key = if mi { "proxies" } else { "outbounds" };
            value = Value::Object([(key.to_owned(), items)].into_iter().collect());
        }
    }
    let format = detect(&value, limits, hint, scope)?;
    if !json
        && format != Format::Mihomo
        && (scope == Scope::FullProfile || format == Format::IrJson)
    {
        return Err(Error::new(Code::UnknownFormat, Stage::Detect));
    }
    if hint.is_some_and(|expected| expected != format) {
        return Err(Error::new(Code::FormatMismatch, Stage::Detect));
    }
    if format != Format::IrJson {
        return crate::import::parse(value, format, limits, scope);
    }

    let mut diagnostics = Vec::new();
    if scope != Scope::FullProfile
        && value
            .as_object_mut()
            .and_then(|obj| obj.remove("policy"))
            .is_some_and(|v| !v.is_null())
    {
        diagnostics.push(Diagnostic::new(
            Code::PolicyIgnored,
            Severity::Warning,
            Stage::Parse,
        ));
    }
    let profile: Profile =
        serde_json::from_value(value).map_err(|_| Error::new(Code::InvalidInput, Stage::Parse))?;
    crate::validate::check_limits(&profile, limits, Stage::Parse)?;
    if profile.nodes.iter().any(|n| !n.extras.is_empty()) {
        diagnostics.push(Diagnostic::new(
            Code::OpaqueExtras,
            Severity::Warning,
            Stage::Parse,
        ));
    }
    if scope != Scope::FullProfile {
        return crate::import::checked(profile, format, limits, diagnostics);
    }
    Ok(Parsed {
        format,
        profile,
        diagnostics,
    })
}

pub(crate) fn yaml_document(input: &str, scope: Scope) -> bool {
    input.lines().any(|line| {
        line.trim_start().split_once(':').is_some_and(|(k, _)| {
            let key = k.trim_matches(['"', '\'']);
            matches!(
                key,
                "proxies" | "proxy-groups" | "proxy-providers" | "rules" | "rule-providers"
            ) || scope != Scope::FullProfile
                && matches!(key, "outbounds" | "server_port" | "protocol")
        })
    })
}

pub(crate) fn json_document(input: &str, limits: &Limits) -> Result<Value, Error> {
    let keys = check_json_depth(input, limits.max_json_depth)?;
    let value: Value =
        serde_json::from_str(input).map_err(|_| Error::new(Code::InvalidInput, Stage::Parse))?;
    // Every colon outside a string in valid JSON introduces exactly one key.
    // The Value decoder replaces duplicate keys, so reject any discrepancy.
    if keys != key_count(&value) {
        return Err(Error::new(Code::InvalidInput, Stage::Parse));
    }
    Ok(value)
}

fn key_count(value: &Value) -> usize {
    match value {
        Value::Object(map) => map.len() + map.values().map(key_count).sum::<usize>(),
        Value::Array(items) => items.iter().map(key_count).sum(),
        _ => 0,
    }
}

fn detect(
    root: &Value,
    limits: &Limits,
    hint: Option<Format>,
    scope: Scope,
) -> Result<Format, Error> {
    let ir = root.get("ir_version").is_some() && root.get("nodes").is_some();
    let mut sing = false;
    let mut xray = false;
    if let Some(entries) = root.get("outbounds").and_then(Value::as_array) {
        for entry in entries {
            sing |= entry.get("type").is_some_and(Value::is_string);
            xray |= entry.get("protocol").is_some_and(Value::is_string);
        }
    }
    let mihomo = root
        .get("proxies")
        .and_then(Value::as_array)
        .is_some_and(|items| {
            items
                .iter()
                .any(|item| item.get("name").is_some() && item.get("type").is_some())
        });
    let mihomo = mihomo
        || (root.get("proxies").is_some()
            && (root.get("rules").is_some()
                || root.get("proxy-groups").is_some()
                || hint == Some(Format::Mihomo)))
        || (root.get("proxy-providers").is_some()
            && (scope != Scope::FullProfile || root.get("proxy-groups").is_some()))
        || (scope != Scope::FullProfile && root.get("proxies").is_some_and(Value::is_array));
    match (ir, sing, xray, mihomo) {
        (true, false, false, false) => {
            if root.get("ir_version").and_then(Value::as_u64) != Some(u64::from(IR_VERSION)) {
                return Err(Error::new(Code::UnsupportedIrVersion, Stage::Parse));
            }
            if root
                .get("nodes")
                .and_then(Value::as_array)
                .is_some_and(|n| n.len() > limits.max_nodes)
                || scope == Scope::FullProfile
                    && root
                        .pointer("/policy/rules")
                        .and_then(Value::as_array)
                        .is_some_and(|r| r.len() > limits.max_rules)
            {
                return Err(Error::new(Code::ResourceLimit, Stage::Parse));
            }
            Ok(Format::IrJson)
        }
        (false, true, false, false) => Ok(Format::SingBox),
        (false, false, true, false) => Ok(Format::Xray),
        (false, false, false, true) => Ok(Format::Mihomo),
        (false, false, false, false) => Err(Error::new(Code::UnknownFormat, Stage::Detect)),
        _ => Err(Error::new(Code::AmbiguousFormat, Stage::Detect)),
    }
}

// Check the envelope before either deserializer. Serde still checks all JSON syntax.
pub(crate) fn check_json_depth(input: &str, limit: usize) -> Result<usize, Error> {
    let mut keys = 0;
    let mut depth = 0usize;
    let mut quoted = false;
    let mut escaped = false;
    for b in input.bytes() {
        if escaped {
            escaped = false;
        } else if quoted && b == b'\\' {
            escaped = true;
        } else if b == b'"' {
            quoted = !quoted;
        } else if !quoted {
            match b {
                b'{' | b'[' => {
                    depth += 1;
                    if depth > limit.min(64) {
                        return Err(Error::new(Code::ResourceLimit, Stage::Parse));
                    }
                }
                b':' => keys += 1,
                b'}' | b']' => depth = depth.saturating_sub(1),
                _ => {}
            }
        }
    }
    Ok(keys)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn braces_and_escaped_quotes_in_strings_do_not_count() {
        let json = r#"{"value":"\"{{[\\","empty":[]}"#;
        assert!(check_json_depth(json, 2).is_ok());
        assert_eq!(
            check_json_depth(json, 1).unwrap_err().code,
            Code::ResourceLimit
        );
    }

    #[test]
    fn hostile_nesting_is_bounded_even_with_relaxed_limits() {
        let limits = Limits {
            max_json_depth: usize::MAX,
            ..Limits::default()
        };
        for depth in [65, 128, 100_000] {
            let json = format!("{}{}", "[".repeat(depth), "]".repeat(depth));
            assert_eq!(
                parse_with_limits(&json, None, &limits).unwrap_err().code,
                Code::ResourceLimit
            );
        }
    }
}
