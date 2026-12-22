use serde_json::json;
use wasm_bindgen::prelude::*;
use xform_rust_core::{
    BatchOptions, ExportStatus, Format, HttpInputPolicy, ImportMode, ImportOptions, Limits, NodeIr,
    export_uri, extract_nodes, import_batch,
};

fn limits(max_nodes: u32, bytes: u32) -> Limits {
    Limits {
        max_input_bytes: bytes as usize,
        max_decoded_bytes: bytes as usize,
        max_nodes: max_nodes as usize,
        ..Limits::default()
    }
}

#[wasm_bindgen]
pub fn parse_fragment(text: &str, max_nodes: u32, bytes: u32) -> String {
    let options = ImportOptions {
        limits: limits(max_nodes, bytes),
        input_hint: None,
    };
    match extract_nodes(text, &options) {
        Ok(batch) => {
            let format = match batch.format {
                Format::Mihomo => "clash",
                Format::SingBox => "sing-box",
                Format::Xray => "xray",
                Format::IrJson => "xform",
                _ => "uri",
            };
            json!({"format":format,"nodes":batch.nodes,"diagnostics":batch.diagnostics}).to_string()
        }
        Err(error) => json!({"error":error.code,"diagnostics":error.diagnostics}).to_string(),
    }
}

#[wasm_bindgen]
pub fn subscriptions(text: &str, max_nodes: u32, bytes: u32) -> String {
    let options = BatchOptions {
        limits: limits(max_nodes, bytes),
        mode: ImportMode::BestEffort,
        http: HttpInputPolicy::Subscription,
        max_fragments: max_nodes as usize,
        max_base64_depth: 16,
    };
    match import_batch(text, &options) {
        Ok(batch) => {
            json!({"urls":batch.subscriptions,"nodes":batch.nodes.len(),"rejected":batch.rejected})
                .to_string()
        }
        Err(error) => json!({"error":error.code}).to_string(),
    }
}

#[wasm_bindgen]
pub fn share_node(ir: &str, name: &str) -> String {
    let Ok(mut node) = serde_json::from_str::<NodeIr>(ir) else {
        return json!({"status":"invalid","uri":null,"diagnostics":[]}).to_string();
    };
    node.name = name.into();
    let result = export_uri(&node);
    let status = match result.status {
        ExportStatus::Complete => "complete",
        ExportStatus::Lossy => "lossy",
        ExportStatus::Invalid => "invalid",
        ExportStatus::Unsupported => "unsupported",
    };
    json!({"uri":result.uri,"status":status,"diagnostics":result.diagnostics}).to_string()
}
