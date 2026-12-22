use crate::{DiagnosticCode as Code, Error, Stage};
use saphyr_parser::{Event, Parser, ScalarStyle};
use serde_json::{Map, Value};

enum Frame {
    List(Vec<Value>),
    Map(Map<String, Value>, Option<String>),
}

fn push(stack: &mut [Frame], root: &mut Option<Value>, value: Value) -> Result<(), Code> {
    match stack.last_mut() {
        Some(Frame::List(list)) => list.push(value),
        Some(Frame::Map(map, pending)) => {
            if let Some(key) = pending.take() {
                if map.insert(key, value).is_some() {
                    return Err(Code::InvalidInput);
                }
            } else if let Value::String(key) = value {
                if key == "<<" {
                    return Err(Code::UnsafeYaml);
                }
                *pending = Some(key);
            } else {
                return Err(Code::InvalidInput);
            }
        }
        None if root.is_none() => *root = Some(value),
        None => return Err(Code::InvalidInput),
    }
    Ok(())
}

// Consume parser events directly. Never compose or expand an alias graph.
fn document(input: &str, limit: usize) -> Result<Value, Code> {
    let mut stack = Vec::new();
    let mut root = None;
    for event in Parser::new_from_str(input) {
        let (event, _) = event.map_err(|e| match e.info() {
            "recursion limit exceeded" => Code::ResourceLimit,
            _ => Code::InvalidInput,
        })?;
        let value = match event {
            Event::StreamStart | Event::StreamEnd | Event::DocumentEnd => continue,
            Event::DocumentStart(_) if root.is_none() => continue,
            Event::SequenceStart(0, None) | Event::MappingStart(0, None) => {
                if stack.len() >= limit.min(64) {
                    return Err(Code::ResourceLimit);
                }
                stack.push(if matches!(event, Event::SequenceStart(..)) {
                    Frame::List(Vec::new())
                } else {
                    Frame::Map(Map::new(), None)
                });
                continue;
            }
            Event::SequenceEnd => match stack.pop() {
                Some(Frame::List(v)) => Value::Array(v),
                _ => return Err(Code::InvalidInput),
            },
            Event::MappingEnd => match stack.pop() {
                Some(Frame::Map(v, None)) => Value::Object(v),
                _ => return Err(Code::InvalidInput),
            },
            Event::Scalar(s, style, 0, None) => match (style, s.as_ref()) {
                (ScalarStyle::Plain, "true" | "True" | "TRUE") => Value::Bool(true),
                (ScalarStyle::Plain, "false" | "False" | "FALSE") => Value::Bool(false),
                (ScalarStyle::Plain, "" | "null" | "~") => Value::Null,
                _ => Value::String(s.into_owned()),
            },
            Event::DocumentStart(_) | Event::Nothing => return Err(Code::InvalidInput),
            _ => return Err(Code::UnsafeYaml),
        };
        push(&mut stack, &mut root, value)?;
    }
    if !stack.is_empty() {
        return Err(Code::InvalidInput);
    }
    root.ok_or(Code::InvalidInput)
}

pub(crate) fn load(input: &str, limit: usize) -> Result<Value, Error> {
    document(input, limit).map_err(|code| Error::new(code, Stage::Parse))
}
