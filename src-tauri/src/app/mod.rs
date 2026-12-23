mod migration;

use crate::modules::{capture, file, location, subscription, testing};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(subscription::FetchCancellationRegistry::default())
        .manage(location::RegionLookupCache::default())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|_| {
            migration::migrate_legacy_data();
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            subscription::commands::fetch_subscription,
            subscription::commands::cancel_subscription,
            file::commands::read_text_file,
            capture::commands::capture_full_screens,
            file::commands::save_text_file,
            file::commands::save_xlsx_file,
            file::commands::save_png_file,
            file::commands::save_diagnostics_file,
            location::commands::lookup_node_regions,
            testing::commands::run_node_test,
            testing::commands::run_node_test_group
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
