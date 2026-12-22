use crate::{
    Diagnostic, DiagnosticCode as Code, Error, Format, Limits, NodeId, NodeIr, OutboundRef, Parsed,
    Secret, Severity, Stage,
    parse::{self, Scope},
    uri,
};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum ImportMode {
    #[default]
    Strict,
    BestEffort,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum HttpInputPolicy {
    /// Even a bare URL could be either an HTTP proxy or a subscription.
    #[default]
    RequireExplicitHint,
    Subscription,
    ProxyNode,
}

#[derive(Debug, Clone)]
pub struct BatchOptions {
    pub mode: ImportMode,
    pub http: HttpInputPolicy,
    pub limits: Limits,
    pub max_fragments: usize,
    /// Maximum nested Base64 envelopes. The hard ceiling is 16.
    pub max_base64_depth: usize,
}

impl Default for BatchOptions {
    fn default() -> Self {
        Self {
            mode: ImportMode::Strict,
            http: HttpInputPolicy::RequireExplicitHint,
            limits: Limits::default(),
            max_fragments: 10000,
            max_base64_depth: 4,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ImportedBatch {
    pub nodes: Vec<NodeIr>,
    /// Candidates for the host to review. This library never follows links.
    pub subscriptions: Vec<Secret>,
    pub diagnostics: Vec<Diagnostic>,
    pub rejected: usize,
}

fn limit() -> Error {
    Error::new(Code::ResourceLimit, Stage::Detect)
}

/// Read one native document or a list of links and encoded fragments. A fatal
/// limit or a broken dependency graph never yields a partial replacement.
pub fn import_batch(input: &str, opts: &BatchOptions) -> Result<ImportedBatch, Error> {
    if input.len() > opts.limits.max_input_bytes {
        return Err(limit());
    }
    let mut b = Reader {
        opts,
        out: ImportedBatch::default(),
        decoded: 0,
        fragments: 0,
    };
    b.read(input, 0, None)?;
    if b.out.nodes.is_empty() && b.out.subscriptions.is_empty() {
        return Err(Error::new(Code::NoNodes, Stage::Parse).prepend(b.out.diagnostics));
    }
    Ok(b.out)
}

struct Reader<'a> {
    opts: &'a BatchOptions,
    out: ImportedBatch,
    decoded: usize,
    fragments: usize,
}

impl Reader<'_> {
    fn count(&mut self) -> Result<(), Error> {
        self.fragments += 1;
        if self.fragments > self.opts.max_fragments {
            return Err(limit());
        }
        Ok(())
    }

    fn read(&mut self, input: &str, depth: usize, origin: Option<usize>) -> Result<(), Error> {
        let input = input.trim().trim_start_matches('\u{feff}').trim();
        let scope = if self.opts.mode == ImportMode::Strict {
            Scope::NodesOnly
        } else {
            Scope::Partial
        };
        let markdown =
            input.starts_with('[') && input.lines().next().is_some_and(|l| l.contains("]("));
        if input.starts_with('{')
            || input.starts_with('[') && !markdown
            || parse::yaml_document(input, scope)
        {
            self.count()?;
            let mut limits = self.opts.limits.clone();
            limits.max_nodes = limits.max_nodes.saturating_sub(self.out.nodes.len());
            match parse::read(input, None, &limits, scope) {
                Ok(parsed) => self.append(parsed, origin),
                Err(e)
                    if scope == Scope::Partial
                        && origin.is_some()
                        && matches!(
                            e.code,
                            Code::UnknownFormat
                                | Code::InvalidInput
                                | Code::InvalidField
                                | Code::NoNodes
                        ) =>
                {
                    self.reject(e.code, origin.unwrap_or(1))?;
                }
                Err(e) => return Err(e),
            }
            return Ok(());
        }
        if !input.contains("://") && base64_text(input) {
            let compact = input.split_ascii_whitespace().collect::<String>();
            if let Some(decoded) = self.decode(&compact, depth)? {
                return self.read(&decoded, depth + 1, origin);
            }
        }
        for (i, line) in input.lines().enumerate() {
            let line = line.trim();
            if line.is_empty() || line.starts_with('#') || line.starts_with("```") {
                continue;
            }
            let number = origin.unwrap_or(i + 1);
            if !line.contains("://") && base64_text(line) {
                if let Some(decoded) = self.decode(line, depth)? {
                    self.read(&decoded, depth + 1, Some(number))?;
                    continue;
                }
            }
            // Keep spaces in the display name of a standalone node.
            if let Some((head, _)) = line.split_once('#') {
                if head.split_once("://").is_some_and(|(scheme, _)| {
                    !scheme.is_empty()
                        && scheme
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'.' | b'-'))
                }) && !head.chars().any(char::is_whitespace)
                    && line.matches("://").count() == 1
                {
                    self.count()?;
                    if let Err(e) = self.link(line, number) {
                        self.reject(e.code, number)?;
                    }
                    continue;
                }
            }
            let before = self.fragments;
            for link in links(line) {
                self.count()?;
                if let Err(e) = self.link(link, number) {
                    self.reject(e.code, number)?;
                }
            }
            if self.fragments == before {
                self.count()?;
                self.reject(Code::UnknownFormat, number)?;
            }
        }
        Ok(())
    }

    fn decode(&mut self, text: &str, depth: usize) -> Result<Option<String>, Error> {
        let mut limits = self.opts.limits.clone();
        limits.max_decoded_bytes -= self.decoded;
        match uri::decode64(text, &limits) {
            Ok(decoded) => {
                if depth >= self.opts.max_base64_depth.min(16) {
                    return Err(limit());
                }
                self.decoded += decoded.len();
                Ok(Some(decoded))
            }
            Err(Code::ResourceLimit) => Err(limit()),
            Err(_) => Ok(None),
        }
    }

    fn link(&mut self, link: &str, line: usize) -> Result<(), Error> {
        let (scheme, body) = link
            .split_once("://")
            .ok_or_else(|| Error::new(Code::InvalidInput, Stage::Detect))?;
        let scheme = scheme.to_ascii_lowercase();
        if matches!(scheme.as_str(), "http" | "https") {
            match self.opts.http {
                HttpInputPolicy::RequireExplicitHint => {
                    return Err(Error::new(Code::AmbiguousHttp, Stage::Detect));
                }
                HttpInputPolicy::Subscription => {
                    let host = body.split(['/', '?', '#']).next().unwrap_or_default();
                    if body.contains('\\')
                        || body.chars().any(char::is_control)
                        || uri::endpoint(host, &scheme).is_err()
                    {
                        return Err(Error::new(Code::InvalidField, Stage::Parse));
                    }
                    self.out.subscriptions.push(Secret::new(link));
                    return Ok(());
                }
                HttpInputPolicy::ProxyNode => (),
            }
        }
        if self.out.nodes.len() >= self.opts.limits.max_nodes {
            return Err(limit());
        }
        let parsed = parse::read(link, Some(Format::Uri), &self.opts.limits, Scope::NodesOnly)?;
        self.append(parsed, Some(line));
        Ok(())
    }

    fn reject(&mut self, code: Code, line: usize) -> Result<(), Error> {
        let fail = self.opts.mode == ImportMode::Strict || code == Code::ResourceLimit;
        self.out.diagnostics.push(Diagnostic {
            path: Some(format!("lines[{line}]")),
            ..Diagnostic::new(
                code,
                if fail {
                    Severity::Fatal
                } else {
                    Severity::Error
                },
                Stage::Parse,
            )
        });
        if fail {
            return Err(Error {
                code,
                diagnostics: std::mem::take(&mut self.out.diagnostics),
            });
        }
        self.out.rejected += 1;
        Ok(())
    }

    fn append(&mut self, mut parsed: Parsed, line: Option<usize>) {
        let offset = self.out.nodes.len();
        let nodes = &mut parsed.profile.nodes;
        // Each fragment was validated in isolation. Remap its entire graph
        // before appending so a local ID can never bind to a different source.
        let ids: BTreeMap<_, _> = nodes
            .iter()
            .enumerate()
            .map(|(i, n)| (n.id.clone(), NodeId(format!("node-{}", offset + i + 1))))
            .collect();
        for node in nodes.iter_mut() {
            if let Some(new) = ids.get(&node.id) {
                node.id = new.clone();
            }
            if let Some(OutboundRef::Node(id)) = &mut node.dial.via {
                if let Some(new) = ids.get(id) {
                    *id = new.clone();
                }
            }
        }
        for mut d in parsed.diagnostics.drain(..) {
            if d.severity == Severity::Error {
                self.out.rejected += 1;
            }
            if let Some(index) = &mut d.node_index {
                *index += offset;
            }
            if let Some(n) = line {
                d.path = Some(if parsed.format == Format::Uri {
                    format!("lines[{n}]")
                } else {
                    format!("lines[{n}].{}", d.path.as_deref().unwrap_or("document"))
                });
            }
            self.out.diagnostics.push(d);
        }
        self.out.nodes.append(nodes);
    }
}

fn base64_text(input: &str) -> bool {
    !input.is_empty()
        && input
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b.is_ascii_whitespace() || b"+/=_-".contains(&b))
}

// Split only at token boundaries. A URL embedded in a query value must not
// become a separate subscription, and commas inside ALPN must stay intact.
fn links(line: &str) -> impl Iterator<Item = &str> {
    line.split(|c: char| c.is_whitespace() || matches!(c, '<' | '>' | '"' | '\x60'))
        .flat_map(|word| {
            let mut rest = word;
            std::iter::from_fn(move || {
                let pos = rest.find("://")?;
                let start = rest[..pos]
                    .rfind(|c: char| !c.is_ascii_alphanumeric() && !matches!(c, '+' | '.' | '-'))
                    .map_or(0, |i| {
                        i + rest[i..].chars().next().map_or(0, char::len_utf8)
                    });
                let prefix = &rest[..start];
                if !prefix.is_empty() && !prefix.ends_with(['(', ',', ';', '，', '；', '[']) {
                    return None;
                }
                let mut end = rest.len();
                for (i, c) in rest[pos + 3..].char_indices() {
                    if c == '?' {
                        break;
                    }
                    if matches!(c, ',' | ';' | '，' | '；') {
                        let split = pos + 3 + i;
                        let next = &rest[split + c.len_utf8()..];
                        let scheme = next.trim_start_matches(|c: char| {
                            c.is_ascii_alphanumeric() || matches!(c, '+' | '.' | '-')
                        });
                        if scheme.len() < next.len() && scheme.starts_with("://") {
                            end = split;
                            break;
                        }
                    }
                }
                let mut token = &rest[start..end];
                if prefix.ends_with('(') {
                    token = token.strip_suffix(')').unwrap_or(token);
                }
                rest = &rest[end..];
                Some(token)
            })
        })
}
