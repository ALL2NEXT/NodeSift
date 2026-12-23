use serde::Serialize;
use std::fmt;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum Stage {
    Detect,
    Parse,
    Process,
    Validate,
    Capabilities,
    Lower,
    Build,
    Export,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum Severity {
    Warning,
    Error,
    Fatal,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
#[non_exhaustive]
pub enum DiagnosticCode {
    UnknownFormat,
    AmbiguousFormat,
    FormatMismatch,
    InvalidInput,
    InvalidField,
    InvalidTarget,
    UnsupportedIrVersion,
    DuplicateId,
    DuplicateNode,
    UnsupportedProtocol,
    UnsupportedTransport,
    UnsupportedParameter,
    SecurityConflict,
    VerificationDisabled,
    InvalidReference,
    ReferenceCycle,
    ResourceLimit,
    UnknownCapability,
    MissingFinalAction,
    UnsupportedPolicy,
    DeprecatedFeature,
    SkippedNode,
    Serialization,
    OpaqueExtras,
    RuntimeIgnored,
    PolicyIgnored,
    NoNodes,
    NativeUdp,
    FieldOmitted,
    AmbiguousHttp,
    UnsafeYaml,
    NotImplemented,
}

impl DiagnosticCode {
    fn message(self) -> &'static str {
        match self {
            Self::UnknownFormat => "Unrecognized input format",
            Self::AmbiguousFormat => "Conflicting format markers",
            Self::FormatMismatch => "Input does not match the format hint",
            Self::InvalidInput => "Malformed or incomplete input",
            Self::InvalidField => "Invalid or missing field",
            Self::InvalidTarget => "Invalid target tag or commit SHA",
            Self::UnsupportedIrVersion => "Unsupported IR version",
            Self::DuplicateId => "Duplicate identifier",
            Self::DuplicateNode => "Duplicate connection merged into the first occurrence",
            Self::UnsupportedProtocol => "Unsupported protocol",
            Self::UnsupportedTransport => "Unsupported transport",
            Self::UnsupportedParameter => "Unsupported parameter or combination",
            Self::SecurityConflict => "Inconsistent security settings",
            Self::VerificationDisabled => "Input explicitly disables certificate verification",
            Self::InvalidReference => "Unresolved reference",
            Self::ReferenceCycle => "Cyclic outbound dependency",
            Self::ResourceLimit => "Resource limit exceeded",
            Self::UnknownCapability => "Target compatibility has not been verified",
            Self::MissingFinalAction => "Select a default node or specify a final action",
            Self::UnsupportedPolicy => "Policy cannot be preserved by this generator",
            Self::DeprecatedFeature => "Transport is deprecated by this target",
            Self::SkippedNode => "Unreferenced incompatible node omitted",
            Self::Serialization => "Target serialization failed",
            Self::RuntimeIgnored => "Source runtime settings excluded from the profile",
            Self::PolicyIgnored => "Non-node settings excluded during node import",
            Self::NoNodes => "No inline proxy nodes found",
            Self::FieldOmitted => "Field cannot be represented in the share link",
            Self::AmbiguousHttp => "Specify whether HTTP links are subscriptions or proxy nodes",
            Self::NativeUdp => {
                "Target uses native VLESS UDP behavior, including flow-specific restrictions"
            }
            Self::UnsafeYaml => "YAML anchors, aliases, tags and merge keys are not supported",
            Self::OpaqueExtras => "Opaque fields retained without interpretation",
            Self::NotImplemented => "Codec is not implemented",
        }
    }
}

/// Only static messages and library-generated paths are used in diagnostics.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Diagnostic {
    pub code: DiagnosticCode,
    pub severity: Severity,
    pub stage: Stage,
    pub message: &'static str,
    pub path: Option<String>,
    pub node_index: Option<usize>,
}

impl Diagnostic {
    pub(crate) fn new(code: DiagnosticCode, severity: Severity, stage: Stage) -> Self {
        Self {
            code,
            severity,
            stage,
            message: code.message(),
            path: None,
            node_index: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Error {
    pub code: DiagnosticCode,
    pub diagnostics: Vec<Diagnostic>,
}

impl Error {
    pub(crate) fn new(code: DiagnosticCode, stage: Stage) -> Self {
        Self {
            code,
            diagnostics: vec![Diagnostic::new(code, Severity::Fatal, stage)],
        }
    }

    pub(crate) fn prepend(mut self, mut earlier: Vec<Diagnostic>) -> Self {
        earlier.append(&mut self.diagnostics);
        self.diagnostics = earlier;
        self
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.code.message())
    }
}

impl std::error::Error for Error {}
