mod analysis;
mod commands;
mod db;
mod error;
mod export;
mod heif_macos;
mod indexer;
mod lan_server;
mod layout;
mod protocol;

use commands::AppState;
use db::Db;
use lan_server::LanServerManager;
use std::sync::{Arc, RwLock};
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let data_dir = app
                .path()
                .app_data_dir()
                .expect("failed to resolve app_data_dir");
            let libraries_dir = data_dir.join("libraries");
            let thumbs_dir = data_dir.join("thumbs");
            let previews_dir = data_dir.join("previews");
            std::fs::create_dir_all(&libraries_dir)?;
            std::fs::create_dir_all(&thumbs_dir)?;
            std::fs::create_dir_all(&previews_dir)?;

            // Migrate legacy single pho.db -> libraries/default.db seamlessly
            let legacy_db = data_dir.join("pho.db");
            let default_db = libraries_dir.join("default.db");
            if legacy_db.exists() && !default_db.exists() {
                let _ = std::fs::rename(&legacy_db, &default_db);
                for suffix in ["-wal", "-shm"] {
                    let old_side = data_dir.join(format!("pho.db{}", suffix));
                    if old_side.exists() {
                        let _ = std::fs::rename(
                            &old_side,
                            libraries_dir.join(format!("default.db{}", suffix)),
                        );
                    }
                }
            }

            let saved_active = std::fs::read_to_string(data_dir.join("active_library.txt"))
                .ok()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty() && libraries_dir.join(format!("{}.db", s)).exists())
                .unwrap_or_else(|| "default".to_string());

            let active_db_path = libraries_dir.join(format!("{}.db", saved_active));
            let db = Arc::new(
                Db::open(&active_db_path).expect("failed to initialize SQLite database"),
            );

            app.manage(AppState {
                data_dir,
                libraries_dir,
                active_library: RwLock::new(saved_active),
                db: RwLock::new(db),
                thumbs_dir,
                previews_dir,
            });
            app.manage(LanServerManager::new());
            Ok(())
        })
        .register_asynchronous_uri_scheme_protocol("phomedia", |ctx, request, responder| {
            let uri_path = request.uri().path().to_string();
            let app = ctx.app_handle().clone();
            tauri::async_runtime::spawn_blocking(move || {
                let state = app.state::<AppState>();
                let Ok(db) = state.current_db() else {
                    responder.respond(
                        tauri::http::Response::builder()
                            .status(500)
                            .body(Vec::new())
                            .unwrap(),
                    );
                    return;
                };
                let response = protocol::handle_media_request(
                    &uri_path,
                    &state.thumbs_dir,
                    &state.previews_dir,
                    &db,
                );
                responder.respond(response);
            });
        })
        .invoke_handler(tauri::generate_handler![
            commands::list_libraries,
            commands::create_library,
            commands::switch_library,
            commands::export_database,
            commands::get_library_summary,
            commands::query_photos,
            commands::add_and_scan_folder,
            commands::rescan_folder,
            commands::remove_folder,
            commands::recluster_library_events,
            commands::rename_event,
            commands::create_tag,
            commands::delete_tag,
            commands::add_tags_to_photos,
            commands::remove_tag_from_photos,
            commands::create_album,
            commands::update_album,
            commands::delete_album,
            commands::add_photos_to_album,
            commands::remove_photos_from_album,
            commands::set_photos_hidden,
            commands::set_photo_rating,
            commands::get_album_spreads,
            commands::create_spread,
            commands::update_spread,
            commands::delete_spread,
            commands::reorder_spreads,
            commands::apply_page_template,
            commands::place_photo_on_spread,
            commands::update_spread_item,
            commands::swap_spread_items,
            commands::remove_spread_item,
            commands::auto_layout_album,
            commands::rebalance_album_spreads,
            commands::move_spread_item,
            commands::restore_album_spreads,
            commands::get_photo_album_context,
            commands::export_album,
            commands::export_all_albums,
            commands::start_lan_server,
            commands::stop_lan_server,
            commands::get_lan_server_status,
            commands::notify_lan_sync,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
