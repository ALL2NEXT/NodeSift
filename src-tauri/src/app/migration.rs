use std::fs;
use std::io;
use std::path::Path;

const OLD_IDENTIFIER: &str = "com.all2uri.app";
const NEW_IDENTIFIER: &str = "com.nodesift.app";

/// Copy legacy app data into the new identifier directory without overwriting
/// existing files or deleting the old directory.
pub(super) fn migrate_legacy_data() {
    for variable in ["APPDATA", "LOCALAPPDATA"] {
        let Some(base) = std::env::var_os(variable) else {
            continue;
        };
        let base = Path::new(&base);
        if let Err(error) = migrate_from(base) {
            eprintln!(
                "NodeSift: could not migrate data under {}: {error}",
                base.display()
            );
        }
    }
}

fn migrate_from(base: &Path) -> io::Result<()> {
    copy_missing(&base.join(OLD_IDENTIFIER), &base.join(NEW_IDENTIFIER))
}

fn copy_missing(source: &Path, destination: &Path) -> io::Result<()> {
    if !source.is_dir() {
        return Ok(());
    }
    fs::create_dir_all(destination)?;
    for entry in fs::read_dir(source)? {
        let entry = entry?;
        let file_type = entry.file_type()?;
        if file_type.is_symlink() {
            continue;
        }
        let from = entry.path();
        let to = destination.join(entry.file_name());
        if file_type.is_dir() {
            if !to.exists() || to.is_dir() {
                copy_missing(&from, &to)?;
            }
        } else if file_type.is_file() && !to.exists() {
            fs::copy(from, to)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{NEW_IDENTIFIER, OLD_IDENTIFIER, migrate_from};
    use std::fs;

    #[test]
    fn copies_legacy_files_without_overwriting_or_deleting_source() {
        let root = std::env::temp_dir().join(format!("nodesift-migration-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let source = root.join(OLD_IDENTIFIER);
        let destination = root.join(NEW_IDENTIFIER);
        fs::create_dir_all(source.join("nested")).unwrap();
        fs::create_dir_all(&destination).unwrap();
        fs::write(source.join("settings.dat"), "legacy").unwrap();
        fs::write(source.join("nested/cache.dat"), "cache").unwrap();
        fs::write(destination.join("settings.dat"), "current").unwrap();

        migrate_from(&root).unwrap();

        assert_eq!(
            fs::read_to_string(destination.join("settings.dat")).unwrap(),
            "current"
        );
        assert_eq!(
            fs::read_to_string(destination.join("nested/cache.dat")).unwrap(),
            "cache"
        );
        assert_eq!(
            fs::read_to_string(source.join("settings.dat")).unwrap(),
            "legacy"
        );
        fs::remove_dir_all(root).unwrap();
    }
}
