use crate::{
    infrastructure::engine::EmbeddedEngine,
    modules::{capture, file, location, subscription, testing},
    shared::cancellation::TaskCancellationRegistry,
};
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // Subscription fetches and node tests share one cancellation registry.
        .manage(TaskCancellationRegistry::default())
        .manage(subscription::SubscriptionMemoryBudget::new(
            subscription::MAX_REMOTE_RESPONSE_BYTES,
        ))
        .manage(location::RegionLookupCache::default())
        .manage(EmbeddedEngine::default())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_dialog::init())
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
            testing::commands::run_node_test_group,
            testing::commands::cancel_node_tests
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                app.state::<EmbeddedEngine>().clear();
            }
        });
}
