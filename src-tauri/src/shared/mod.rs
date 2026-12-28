pub(crate) mod cancellation;
mod command_error;

pub(crate) use command_error::CommandError;

#[cfg(test)]
pub(crate) fn wire_fixture(key: &str) -> serde_json::Value {
    let mut fixtures: serde_json::Value = serde_json::from_str(include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../tests/fixtures/native-contract.json"
    )))
    .unwrap();
    fixtures[key].take()
}
