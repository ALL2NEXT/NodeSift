#![forbid(unsafe_code)]
#![doc = include_str!("../README.md")]

mod api;
mod batch;
mod caps;
mod diagnostic;
mod generate;
mod import;
mod ir;
mod lowering;
mod parse;
mod pipeline;
mod runtime;
mod subscription;
mod uri;
mod validate;
mod yaml;

pub use api::{
    BuildOptions, Built, ConversionMode, Format, ImportOptions, ImportedNodes, Limits, Parsed,
    ValidationReport, build, convert, export_nodes,
};
pub use batch::{BatchOptions, HttpInputPolicy, ImportMode, ImportedBatch, import_batch};
pub use caps::{
    Capabilities, Feature, Kernel, KernelVersion, ReleaseChannel, SupportStatus, Target,
    capabilities,
};
pub use diagnostic::{Diagnostic, DiagnosticCode, Error, Severity, Stage};
pub use ir::{
    Action, Condition, Credentials, DialOptions, DnsPolicy, Extras, Group, GroupId, GroupStrategy,
    IR_VERSION, Match, NodeId, NodeIr, OutboundRef, PolicyIr, Profile, Protocol, ProviderId,
    ProxyProvider, Rule, RulePriority, RuleSet, RuleSetFormat, RuleSetId, Secret, Security,
    SourceId, TlsOptions, Transport,
};
pub use parse::{extract_nodes, parse, parse_with_limits};
pub use pipeline::{
    Fingerprint, deduplicate, filter_nodes, fingerprint, merge_nodes, normalize, rename_nodes,
    select_group,
};
pub use runtime::{AppTemplate, DnsTransport, LogLevel, Resolver, RuntimeOptions, TunOptions};
pub use subscription::SubscriptionInfo;
pub use uri::export::{
    ExportStatus, SubscriptionEncoding, SubscriptionExport, UriExport, export_subscription,
    export_uri,
};
pub use validate::validate;
