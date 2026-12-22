use crate::{
    Diagnostic, DiagnosticCode, Error, Kernel, NodeId, NodeIr, PolicyIr, Profile, Secret, Severity,
    Stage, SupportStatus, Target, generate, lowering, parse_with_limits,
};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[non_exhaustive]
pub enum Format {
    IrJson,
    Uri,
    Base64,
    SingBox,
    Xray,
    Mihomo,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum ConversionMode {
    #[default]
    Strict,
    Compatible,
    BestEffort,
}

#[derive(Debug, Clone)]
pub struct Limits {
    pub max_input_bytes: usize,
    pub max_decoded_bytes: usize,
    pub max_json_depth: usize,
    pub max_yaml_depth: usize,
    pub max_nodes: usize,
    pub max_rules: usize,
    pub max_condition_depth: usize,
    pub max_reference_depth: usize,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            max_input_bytes: 1024 * 1024,
            max_decoded_bytes: 1024 * 1024,
            max_json_depth: 48,
            max_yaml_depth: 48,
            max_nodes: 4096,
            max_rules: 8192,
            max_condition_depth: 16,
            max_reference_depth: 32,
        }
    }
}

#[derive(Debug, Clone)]
pub struct BuildOptions {
    pub target: Target,
    pub mode: ConversionMode,
    pub limits: Limits,
    pub input_hint: Option<Format>,
    /// Used when the profile does not specify a final action.
    pub default_node: Option<NodeId>,
    /// Optional loopback-only listeners. No listener is enabled by default.
    pub socks_port: Option<u16>,
    pub http_port: Option<u16>,
    pub runtime: crate::RuntimeOptions,
}

impl BuildOptions {
    pub fn new(kernel: Kernel) -> Self {
        Self::for_target(Target::stable(kernel))
    }

    pub fn for_target(target: Target) -> Self {
        Self {
            target,
            mode: ConversionMode::Strict,
            limits: Limits::default(),
            input_hint: None,
            default_node: None,
            socks_port: None,
            http_port: None,
            runtime: Default::default(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Parsed {
    pub format: Format,
    pub profile: Profile,
    pub diagnostics: Vec<Diagnostic>,
}

/// Subscription import never inherits source policy, listeners or runtime settings.
#[derive(Debug, Clone, Default)]
pub struct ImportOptions {
    pub input_hint: Option<Format>,
    pub limits: Limits,
}

/// Resolved nodes only. IDs are local to this import.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImportedNodes {
    pub format: Format,
    pub nodes: Vec<NodeIr>,
    pub diagnostics: Vec<Diagnostic>,
}

impl ImportedNodes {
    /// Move the nodes into a build with caller-supplied policy, retaining import diagnostics.
    pub fn build(self, policy: PolicyIr, opts: &BuildOptions) -> Result<Built, Error> {
        let profile = Profile {
            nodes: self.nodes,
            policy: Some(policy),
            ..Profile::default()
        };
        build_import(profile, self.diagnostics, opts)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Built {
    pub output: Secret,
    /// Stable within this build, including when Xray moves the fallback to the front.
    pub outbound_tags: std::collections::BTreeMap<NodeId, String>,
    pub diagnostics: Vec<Diagnostic>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ValidationReport {
    pub diagnostics: Vec<Diagnostic>,
    pub compatibility: SupportStatus,
}

impl ValidationReport {
    /// Structural validity does not imply kernel compatibility.
    pub fn is_structurally_valid(&self) -> bool {
        self.diagnostics
            .iter()
            .all(|d| d.stage != Stage::Validate || d.severity == Severity::Warning)
    }
    pub fn can_build(&self) -> bool {
        matches!(
            self.compatibility,
            SupportStatus::Supported | SupportStatus::Experimental
        ) && self
            .diagnostics
            .iter()
            .all(|d| d.severity == Severity::Warning)
    }
}

pub fn build(profile: &Profile, opts: &BuildOptions) -> Result<Built, Error> {
    render(profile, opts, false)
}

/// Export only native proxy entries. Uses the target, mode and limits from opts.
/// Runtime settings, routing and the default node are intentionally excluded.
pub fn export_nodes(nodes: &[NodeIr], opts: &BuildOptions) -> Result<Built, Error> {
    if nodes.len() > opts.limits.max_nodes {
        return Err(Error::new(DiagnosticCode::ResourceLimit, Stage::Export));
    }
    let profile = Profile {
        nodes: nodes.to_vec(),
        policy: Some(PolicyIr::split(vec![], crate::Action::Direct)),
        ..Profile::default()
    };
    let mut options = BuildOptions::for_target(opts.target.clone());
    options.mode = opts.mode;
    options.limits = opts.limits.clone();
    render(&profile, &options, true)
}

fn render(profile: &Profile, opts: &BuildOptions, nodes_only: bool) -> Result<Built, Error> {
    let (report, plan) = lowering::prepare(profile, opts)?;
    let Some(plan) = plan else {
        let code = report
            .diagnostics
            .iter()
            .find(|d| d.severity != Severity::Warning)
            .map_or(DiagnosticCode::UnknownCapability, |d| d.code);
        return Err(Error {
            code,
            diagnostics: report.diagnostics,
        });
    };
    let mut plan = plan;
    let result = if nodes_only {
        generate::node_list(&mut plan, profile, opts.target.kernel)
    } else {
        generate::render(&plan, opts)
    };
    match result {
        Ok(output) => Ok(Built {
            output,
            outbound_tags: plan
                .nodes
                .into_iter()
                .map(|n| (n.id.clone(), n.tag))
                .collect(),
            diagnostics: report.diagnostics,
        }),
        Err(error) => Err(error.prepend(report.diagnostics)),
    }
}

pub fn convert(input: &str, opts: &BuildOptions) -> Result<Built, Error> {
    let parsed = parse_with_limits(input, opts.input_hint, &opts.limits)?;
    build_import(parsed.profile, parsed.diagnostics, opts)
}

fn build_import(
    profile: Profile,
    mut diagnostics: Vec<Diagnostic>,
    opts: &BuildOptions,
) -> Result<Built, Error> {
    match build(&profile, opts) {
        Ok(mut built) => {
            diagnostics.append(&mut built.diagnostics);
            built.diagnostics = diagnostics;
            Ok(built)
        }
        Err(error) => Err(error.prepend(diagnostics)),
    }
}
