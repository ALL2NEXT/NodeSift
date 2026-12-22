use super::{Code, Entry, Fields, Limits, Names, NodeId, OutboundRef, Result, Value};

// Split alternatives only during node extraction. A tag with multiple possible
// destinations must never silently resolve to the first account.
pub(super) fn accounts(
    entries: Vec<Entry>,
    names: &mut Names,
    limits: &Limits,
) -> Result<Vec<Entry>> {
    let mut result = Vec::new();
    let mut budget = limits.max_decoded_bytes;
    let mut next = entries
        .iter()
        .map(|e| e.index + 1)
        .max()
        .unwrap_or_default();
    let mut count = entries.len();
    for mut entry in entries {
        let key = if matches!(entry.kind.as_str(), "vless" | "vmess") {
            "vnext"
        } else {
            "servers"
        };
        let Some(settings) = entry.fields.0.get("settings") else {
            result.push(entry);
            continue;
        };
        let servers = settings.get(key).and_then(Value::as_array);
        let items = servers.map_or(std::slice::from_ref(settings), Vec::as_slice);
        if items.len() <= 1
            && !items.iter().any(|s| {
                s.get("users")
                    .and_then(Value::as_array)
                    .is_some_and(|a| a.len() > 1)
            })
        {
            result.push(entry);
            continue;
        }
        if let Some(target) = names
            .get_mut(&entry.name)
            .filter(|t| t.as_ref() == Some(&entry.target))
        {
            *target = None;
        }
        let mut settings = entry.fields.object("settings")?;
        let servers = if settings.0.contains_key(key) {
            let servers = settings.list(key)?;
            settings.done()?;
            servers
        } else {
            vec![Value::Object(settings.0)]
        };
        let base = serde_json::to_vec(&entry.fields.0)
            .map_err(|_| Code::Serialization)?
            .len()
            + entry.name.len()
            + entry.kind.len();
        let mut ordinal = 0;
        for value in servers {
            let mut server = Fields::new(value)?;
            let users = server.0.remove("users");
            let users = match users {
                Some(Value::Array(v)) if !v.is_empty() => v.into_iter().map(Some).collect(),
                None => vec![None],
                _ => return Err(Code::InvalidField),
            };
            let size = base
                + serde_json::to_vec(&server.0)
                    .map_err(|_| Code::Serialization)?
                    .len();
            for user in users {
                ordinal += 1;
                if ordinal > 1 {
                    next += 1;
                    count += 1;
                }
                if count > limits.max_nodes {
                    return Err(Code::ResourceLimit);
                }
                budget = budget.checked_sub(size).ok_or(Code::ResourceLimit)?;
                let mut fields = entry.fields.0.clone();
                let mut data = server.0.clone();
                if let Some(user) = user {
                    data.insert("users".into(), Value::Array(vec![user]));
                }
                fields.insert("settings".into(), Value::Object(data));
                result.push(Entry {
                    index: entry.index,
                    kind: entry.kind.clone(),
                    name: format!("{} ({ordinal})", entry.name),
                    fields: Fields(fields),
                    target: if ordinal == 1 {
                        entry.target.clone()
                    } else {
                        OutboundRef::Node(NodeId(format!("node-{next}")))
                    },
                });
            }
        }
    }
    Ok(result)
}
