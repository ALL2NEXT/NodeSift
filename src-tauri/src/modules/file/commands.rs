use crate::shared::CommandError;
use base64::Engine;
use std::path::PathBuf;

const MAX_FILE_BYTES: usize = 64 * 1024 * 1024;

fn save_target(path: &str, extension: &str, message: &str) -> Result<PathBuf, CommandError> {
    let target = PathBuf::from(path.trim());
    if !target.is_absolute() {
        return Err(CommandError::new(
            "invalid_path",
            "保存路径必须是绝对路径。",
        ));
    }
    if !target
        .extension()
        .and_then(|value| value.to_str())
        .is_some_and(|value| value.eq_ignore_ascii_case(extension))
    {
        return Err(CommandError::new("invalid_path", message));
    }
    Ok(target)
}

fn write_file(
    target: PathBuf,
    bytes: impl AsRef<[u8]>,
    message: &str,
) -> Result<String, CommandError> {
    std::fs::write(&target, bytes).map_err(|_| CommandError::new("write_failed", message))?;
    Ok(target.to_string_lossy().into_owned())
}

#[tauri::command]
pub(crate) fn save_text_file(path: String, content: String) -> Result<String, CommandError> {
    if content.len() > MAX_FILE_BYTES {
        return Err(CommandError::new(
            "output_too_large",
            "输出内容超过 64 MiB，无法保存。",
        ));
    }
    let target = save_target(&path, "txt", "仅支持保存为 .txt 文件。")?;
    write_file(target, content, "写入文件失败，请检查保存位置。")
}

#[tauri::command]
pub(crate) fn save_diagnostics_file(path: String, content: String) -> Result<String, CommandError> {
    if content.len() > MAX_FILE_BYTES {
        return Err(CommandError::new(
            "output_too_large",
            "有损转换日志超过 64 MiB，无法保存。",
        ));
    }
    let target = save_target(&path, "json", "仅支持保存为 .json 文件。")?;
    write_file(target, content, "写入文件失败，请检查保存位置。")
}

struct ImageOrWorkbook {
    extension: &'static str,
    extension_message: &'static str,
    limit_message: &'static str,
    invalid_code: &'static str,
    invalid_message: &'static str,
    write_message: &'static str,
}

fn save_base64_file(
    path: &str,
    content_base64: &str,
    format: ImageOrWorkbook,
) -> Result<String, CommandError> {
    if content_base64.len() > MAX_FILE_BYTES * 4 / 3 + 4 {
        return Err(CommandError::new("output_too_large", format.limit_message));
    }
    let target = save_target(path, format.extension, format.extension_message)?;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(content_base64)
        .map_err(|_| CommandError::new(format.invalid_code, format.invalid_message))?;
    if bytes.len() > MAX_FILE_BYTES {
        return Err(CommandError::new("output_too_large", format.limit_message));
    }
    write_file(target, bytes, format.write_message)
}

#[tauri::command]
pub(crate) fn save_xlsx_file(path: String, content_base64: String) -> Result<String, CommandError> {
    save_base64_file(
        &path,
        &content_base64,
        ImageOrWorkbook {
            extension: "xlsx",
            extension_message: "仅支持保存为 .xlsx 文件。",
            limit_message: "Excel 文件超过 64 MiB，无法保存。",
            invalid_code: "invalid_workbook",
            invalid_message: "Excel 文件数据无效。",
            write_message: "写入 Excel 文件失败，请检查保存位置。",
        },
    )
}

#[tauri::command]
pub(crate) fn save_png_file(path: String, content_base64: String) -> Result<String, CommandError> {
    save_base64_file(
        &path,
        &content_base64,
        ImageOrWorkbook {
            extension: "png",
            extension_message: "仅支持保存为 .png 图片。",
            limit_message: "PNG 图片超过 64 MiB，无法保存。",
            invalid_code: "invalid_image",
            invalid_message: "PNG 图片数据无效。",
            write_message: "写入 PNG 图片失败，请检查保存位置。",
        },
    )
}
/// 读取用户主动选择的 UTF-8 文本文件，限制大小并去除 BOM。
#[tauri::command]
pub(crate) fn read_text_file(path: String) -> Result<String, CommandError> {
    let target = PathBuf::from(path.trim());
    if !target.is_absolute() {
        return Err(CommandError::new(
            "invalid_path",
            "文件路径必须是绝对路径。",
        ));
    }
    let metadata = std::fs::metadata(&target)
        .map_err(|_| CommandError::new("read_failed", "无法读取文件，请检查路径和权限。"))?;
    if !metadata.is_file() {
        return Err(CommandError::new("invalid_path", "选择的路径不是文件。"));
    }
    if metadata.len() > MAX_FILE_BYTES as u64 {
        return Err(CommandError::new(
            "input_too_large",
            "输入文件超过 64 MiB，无法读取。",
        ));
    }
    let bytes = std::fs::read(&target)
        .map_err(|_| CommandError::new("read_failed", "无法读取文件，请检查路径和权限。"))?;
    let content = String::from_utf8(bytes)
        .map_err(|_| CommandError::new("invalid_encoding", "文件不是有效的 UTF-8 文本。"))?;
    Ok(content.trim_start_matches('\u{feff}').to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saves_diagnostics_as_json_without_expanding_text_command_extensions() {
        let target = std::env::temp_dir().join(format!(
            "NodeSift-diagnostics-test-{}.json",
            std::process::id()
        ));
        let path = target.to_string_lossy().into_owned();
        let content = r#"{"schemaVersion":3,"nodes":[]}"#;
        assert_eq!(
            save_text_file(path.clone(), content.to_owned())
                .unwrap_err()
                .code(),
            "invalid_path"
        );
        save_diagnostics_file(path, content.to_owned()).unwrap();
        let saved = std::fs::read_to_string(&target).unwrap();
        std::fs::remove_file(target).unwrap();
        assert_eq!(saved, content);
    }

    #[test]
    fn binary_saves_preserve_bytes_and_report_format_specific_errors() {
        let target =
            std::env::temp_dir().join(format!("NodeSift-image-test-{}.png", std::process::id()));
        let path = target.to_string_lossy().into_owned();
        assert_eq!(
            save_png_file(path.clone(), "invalid".to_string())
                .unwrap_err()
                .code(),
            "invalid_image"
        );
        let bytes = b"\x89PNG\r\n\x1a\n";
        let base64 = base64::engine::general_purpose::STANDARD.encode(bytes);
        save_png_file(path, base64).unwrap();
        let saved = std::fs::read(&target).unwrap();
        std::fs::remove_file(target).unwrap();
        assert_eq!(saved, bytes);
    }

    #[test]
    fn only_saves_txt_files() {
        let target = std::env::temp_dir().join(format!(
            "chimera-subscription-test-{}.bin",
            std::process::id()
        ));
        let failure =
            save_text_file(target.to_string_lossy().into_owned(), "test".to_string()).unwrap_err();
        assert_eq!(failure.code(), "invalid_path");
    }

    #[test]
    fn saves_utf8_txt_file() {
        let target = std::env::temp_dir().join(format!(
            "chimera-subscription-test-{}.txt",
            std::process::id()
        ));
        let path = target.to_string_lossy().into_owned();
        save_text_file(path.clone(), "vless://测试节点".to_string()).unwrap();
        assert_eq!(
            std::fs::read_to_string(std::path::Path::new(&path)).unwrap(),
            "vless://测试节点"
        );
        let _ = std::fs::remove_file(target);
    }

    #[test]
    fn reads_utf8_text_file_and_strips_bom() {
        let target = std::env::temp_dir().join(format!(
            "chimera-subscription-read-test-{}.yaml",
            std::process::id()
        ));
        std::fs::write(&target, "\u{feff}vless://node@example.com:443").unwrap();
        let content = read_text_file(target.to_string_lossy().into_owned()).unwrap();
        assert_eq!(content, "vless://node@example.com:443");
        let _ = std::fs::remove_file(target);
    }
}
