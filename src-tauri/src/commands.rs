use crate::db::{AlbumRecord, Db, LibrarySummary, PhotoFilter, PhotoRecord, TagRecord};
use crate::error::{AppError, AppResult};
use crate::export::{
    export_album as run_export_album, export_all_albums as run_export_all_albums,
    BatchExportOptions, BatchExportResult, ExportOptions, ExportResult,
};
use crate::indexer::{now_unix, recluster_events, scan_folder, ScanProgress};
use crate::layout::{
    apply_page_template_tx, auto_insert_photos_into_album, auto_layout_album as layout_auto_album,
    compute_print_dims_mm, fit_photo_in_slot, get_photo_album_contexts, load_album,
    load_album_spreads, move_spread_item as layout_move_spread_item, page_template_slots,
    rebalance_album_spreads as layout_rebalance_album_spreads, remove_photos_from_album_spreads,
    PhotoAlbumSpreadContext, SpreadRecord,
};
use rusqlite::params;
use serde::Deserialize;
use std::path::PathBuf;
use std::sync::{Arc, RwLock};
use serde::Serialize;
use tauri::{AppHandle, State};

pub struct AppState {
    pub data_dir: PathBuf,
    pub libraries_dir: PathBuf,
    pub active_library: RwLock<String>,
    pub db: RwLock<Arc<Db>>,
    pub thumbs_dir: PathBuf,
    pub previews_dir: PathBuf,
}

impl AppState {
    pub fn current_db(&self) -> AppResult<Arc<Db>> {
        self.db
            .read()
            .map(|g| g.clone())
            .map_err(|e| AppError::Message(e.to_string()))
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct LibraryInfo {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct LibraryList {
    pub active: String,
    pub libraries: Vec<LibraryInfo>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DatabaseExportResult {
    pub path: String,
    pub size_bytes: u64,
    pub library_id: String,
}

fn sanitize_library_id(name: &str) -> String {
    let slug: String = name
        .trim()
        .to_lowercase()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '-'
            }
        })
        .collect();
    let trimmed = slug.trim_matches('-').to_string();
    if trimmed.is_empty() {
        "library".to_string()
    } else {
        trimmed
    }
}

pub fn read_library_list(state: &AppState) -> AppResult<LibraryList> {
    let active = state
        .active_library
        .read()
        .map_err(|e| AppError::Message(e.to_string()))?
        .clone();

    let mut libraries = Vec::new();
    if let Ok(entries) = std::fs::read_dir(&state.libraries_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) == Some("db") {
                if let Some(stem) = path.file_stem().and_then(|s| s.to_str()) {
                    let display = if stem == "default" {
                        "Default Library".to_string()
                    } else {
                        stem.replace('-', " ")
                    };
                    libraries.push(LibraryInfo {
                        id: stem.to_string(),
                        name: display,
                    });
                }
            }
        }
    }
    libraries.sort_by(|a, b| a.id.cmp(&b.id));
    Ok(LibraryList { active, libraries })
}

#[tauri::command]
pub fn list_libraries(state: State<'_, AppState>) -> AppResult<LibraryList> {
    read_library_list(&state)
}

#[tauri::command]
pub fn create_library(state: State<'_, AppState>, name: String) -> AppResult<LibraryList> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err(AppError::Message("Library name cannot be empty".into()));
    }
    let id = sanitize_library_id(trimmed);
    let db_path = state.libraries_dir.join(format!("{}.db", id));
    let new_db = Arc::new(Db::open(&db_path)?);

    {
        let mut db_guard = state
            .db
            .write()
            .map_err(|e| AppError::Message(e.to_string()))?;
        *db_guard = new_db;
    }
    {
        let mut active_guard = state
            .active_library
            .write()
            .map_err(|e| AppError::Message(e.to_string()))?;
        *active_guard = id.clone();
    }
    let _ = std::fs::write(state.data_dir.join("active_library.txt"), &id);

    read_library_list(&state)
}

#[tauri::command]
pub fn switch_library(state: State<'_, AppState>, id: String) -> AppResult<LibraryList> {
    let safe_id = sanitize_library_id(&id);
    let db_path = state.libraries_dir.join(format!("{}.db", safe_id));
    if !db_path.exists() {
        return Err(AppError::Message(format!("Library '{}' not found", safe_id)));
    }
    let new_db = Arc::new(Db::open(&db_path)?);

    {
        let mut db_guard = state
            .db
            .write()
            .map_err(|e| AppError::Message(e.to_string()))?;
        *db_guard = new_db;
    }
    {
        let mut active_guard = state
            .active_library
            .write()
            .map_err(|e| AppError::Message(e.to_string()))?;
        *active_guard = safe_id.clone();
    }
    let _ = std::fs::write(state.data_dir.join("active_library.txt"), &safe_id);

    read_library_list(&state)
}

#[tauri::command]
pub fn export_database(
    state: State<'_, AppState>,
    dest_path: String,
) -> AppResult<DatabaseExportResult> {
    let trimmed = dest_path.trim();
    if trimmed.is_empty() {
        return Err(AppError::Message(
            "Export destination path cannot be empty".into(),
        ));
    }
    let active_id = state
        .active_library
        .read()
        .map_err(|e| AppError::Message(e.to_string()))?
        .clone();
    let active_path = state.libraries_dir.join(format!("{}.db", active_id));
    let dest = PathBuf::from(trimmed);

    // Guard against overwriting the currently open active database file in-place
    let same_file = match (std::fs::canonicalize(&active_path), std::fs::canonicalize(&dest)) {
        (Ok(a), Ok(b)) => a == b,
        _ => active_path == dest,
    };
    if same_file {
        return Err(AppError::Message(
            "Cannot overwrite the active library database in-place. Choose a different file path."
                .into(),
        ));
    }

    let db = state.current_db()?;
    let size_bytes = db.export_to(&dest)?;
    Ok(DatabaseExportResult {
        path: dest.to_string_lossy().to_string(),
        size_bytes,
        library_id: active_id,
    })
}

#[tauri::command]
pub fn get_library_summary(state: State<'_, AppState>) -> AppResult<LibrarySummary> {
    state.current_db()?.get_summary()
}

#[tauri::command]
pub fn query_photos(
    state: State<'_, AppState>,
    filter: PhotoFilter,
) -> AppResult<Vec<PhotoRecord>> {
    state.current_db()?.query_photos(&filter)
}

#[tauri::command]
pub async fn add_and_scan_folder(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> AppResult<ScanProgress> {
    let folder_path = PathBuf::from(&path);
    if !folder_path.is_dir() {
        return Err(AppError::Message(format!(
            "Selected path is not a directory: {}",
            path
        )));
    }

    let db = state.current_db()?;
    let thumbs_dir = state.thumbs_dir.clone();

    let folder_id: i64 = {
        let conn = db.conn.lock().map_err(|e| AppError::Message(e.to_string()))?;
        let now = now_unix();
        conn.execute(
            "INSERT OR IGNORE INTO library_folders (path, added_at) VALUES (?1, ?2)",
            params![path, now],
        )?;
        conn.query_row(
            "SELECT id FROM library_folders WHERE path = ?1",
            params![path],
            |r| r.get(0),
        )?
    };

    tauri::async_runtime::spawn_blocking(move || {
        scan_folder(&app, &db, &thumbs_dir, folder_id, &folder_path)
    })
    .await
    .map_err(|e| AppError::Message(e.to_string()))?
}

#[tauri::command]
pub async fn rescan_folder(
    app: AppHandle,
    state: State<'_, AppState>,
    folder_id: i64,
) -> AppResult<ScanProgress> {
    let db = state.current_db()?;
    let thumbs_dir = state.thumbs_dir.clone();

    let path: String = {
        let conn = db.conn.lock().map_err(|e| AppError::Message(e.to_string()))?;
        conn.query_row(
            "SELECT path FROM library_folders WHERE id = ?1",
            params![folder_id],
            |r| r.get(0),
        )?
    };

    let folder_path = PathBuf::from(&path);
    if !folder_path.is_dir() {
        return Err(AppError::Message(format!(
            "Folder is no longer accessible on disk: {}",
            path
        )));
    }

    tauri::async_runtime::spawn_blocking(move || {
        scan_folder(&app, &db, &thumbs_dir, folder_id, &folder_path)
    })
    .await
    .map_err(|e| AppError::Message(e.to_string()))?
}

#[tauri::command]
pub fn remove_folder(state: State<'_, AppState>, folder_id: i64) -> AppResult<()> {
    let db = state.current_db()?;
    {
        let conn = db
            .conn
            .lock()
            .map_err(|e| AppError::Message(e.to_string()))?;
        conn.execute("DELETE FROM library_folders WHERE id = ?1", params![folder_id])?;
    }
    recluster_events(&db, 6.0)?;
    Ok(())
}

#[tauri::command]
pub fn recluster_library_events(state: State<'_, AppState>, gap_hours: f64) -> AppResult<()> {
    let db = state.current_db()?;
    recluster_events(&db, gap_hours)
}

#[tauri::command]
pub fn rename_event(
    state: State<'_, AppState>,
    event_id: i64,
    title: String,
) -> AppResult<()> {
    let trimmed = title.trim();
    if trimmed.is_empty() {
        return Err(AppError::Message("Event title cannot be empty".into()));
    }
    let db = state.current_db()?;
    let conn = db
        .conn
        .lock()
        .map_err(|e| AppError::Message(e.to_string()))?;
    conn.execute(
        "UPDATE events SET title = ?1, custom_title = 1 WHERE id = ?2",
        params![trimmed, event_id],
    )?;
    Ok(())
}

#[tauri::command]
pub fn create_tag(
    state: State<'_, AppState>,
    name: String,
    color: Option<String>,
) -> AppResult<TagRecord> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err(AppError::Message("Tag name cannot be empty".into()));
    }
    let color_val = color.unwrap_or_else(|| "#7c8594".to_string());
    let db = state.current_db()?;
    let conn = db
        .conn
        .lock()
        .map_err(|e| AppError::Message(e.to_string()))?;
    conn.execute(
        "INSERT OR IGNORE INTO tags (name, color) VALUES (?1, ?2)",
        params![trimmed, color_val],
    )?;
    let tag = conn.query_row(
        "SELECT id, name, color,
                (SELECT COUNT(*) FROM photo_tags pt WHERE pt.tag_id = tags.id)
         FROM tags WHERE name = ?1",
        params![trimmed],
        |r| {
            Ok(TagRecord {
                id: r.get(0)?,
                name: r.get(1)?,
                color: r.get(2)?,
                photo_count: r.get(3)?,
            })
        },
    )?;
    Ok(tag)
}

#[tauri::command]
pub fn delete_tag(state: State<'_, AppState>, tag_id: i64) -> AppResult<()> {
    let db = state.current_db()?;
    let conn = db
        .conn
        .lock()
        .map_err(|e| AppError::Message(e.to_string()))?;
    conn.execute("DELETE FROM tags WHERE id = ?1", params![tag_id])?;
    Ok(())
}

#[tauri::command]
pub fn add_tags_to_photos(
    state: State<'_, AppState>,
    photo_ids: Vec<i64>,
    tag_ids: Vec<i64>,
) -> AppResult<()> {
    let db = state.current_db()?;
    let mut conn = db
        .conn
        .lock()
        .map_err(|e| AppError::Message(e.to_string()))?;
    let tx = conn.transaction()?;
    {
        let mut stmt = tx.prepare(
            "INSERT OR IGNORE INTO photo_tags (photo_id, tag_id) VALUES (?1, ?2)",
        )?;
        for pid in &photo_ids {
            for tid in &tag_ids {
                stmt.execute(params![pid, tid])?;
            }
        }
    }
    tx.commit()?;
    Ok(())
}

#[tauri::command]
pub fn remove_tag_from_photos(
    state: State<'_, AppState>,
    photo_ids: Vec<i64>,
    tag_id: i64,
) -> AppResult<()> {
    let db = state.current_db()?;
    let mut conn = db
        .conn
        .lock()
        .map_err(|e| AppError::Message(e.to_string()))?;
    let tx = conn.transaction()?;
    {
        let mut stmt =
            tx.prepare("DELETE FROM photo_tags WHERE photo_id = ?1 AND tag_id = ?2")?;
        for pid in &photo_ids {
            stmt.execute(params![pid, tag_id])?;
        }
    }
    tx.commit()?;
    Ok(())
}

#[derive(Debug, Deserialize)]
pub struct CreateAlbumInput {
    pub name: String,
    pub description: Option<String>,
    pub accent_color: Option<String>,
    pub page_width_mm: Option<f64>,
    pub page_height_mm: Option<f64>,
    pub margin_mm: Option<f64>,
    pub gutter_mm: Option<f64>,
    pub default_sizing_mode: Option<String>,
    pub default_print_short_mm: Option<f64>,
    pub default_print_long_mm: Option<f64>,
    pub target_photo_count: Option<i64>,
}

#[tauri::command]
pub fn create_album(
    state: State<'_, AppState>,
    input: CreateAlbumInput,
) -> AppResult<AlbumRecord> {
    let name = input.name.trim();
    if name.is_empty() {
        return Err(AppError::Message("Album name cannot be empty".into()));
    }
    let now = now_unix();
    let description = input.description.unwrap_or_default();
    let accent_color = input.accent_color.unwrap_or_else(|| "#e59352".into());
    let page_width_mm = input.page_width_mm.unwrap_or(210.0);
    let page_height_mm = input.page_height_mm.unwrap_or(210.0);
    let margin_mm = input.margin_mm.unwrap_or(15.0);
    let gutter_mm = input.gutter_mm.unwrap_or(10.0);
    let default_sizing_mode = match input.default_sizing_mode.as_deref() {
        Some("fit_short_edge") => "fit_short_edge".to_string(),
        _ => "exact".to_string(),
    };
    let default_print_short_mm = input.default_print_short_mm.unwrap_or(100.0);
    let default_print_long_mm = input.default_print_long_mm.unwrap_or(150.0);
    let target_photo_count = input.target_photo_count.unwrap_or(0).max(0);

    let db = state.current_db()?;
    let conn = db
        .conn
        .lock()
        .map_err(|e| AppError::Message(e.to_string()))?;
    conn.execute(
        "INSERT INTO albums (
            name, description, accent_color,
            page_width_mm, page_height_mm, margin_mm, gutter_mm,
            default_sizing_mode, default_print_short_mm, default_print_long_mm,
            target_photo_count, created_at, updated_at
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
        params![
            name,
            description,
            accent_color,
            page_width_mm,
            page_height_mm,
            margin_mm,
            gutter_mm,
            default_sizing_mode,
            default_print_short_mm,
            default_print_long_mm,
            target_photo_count,
            now,
            now,
        ],
    )?;
    let id = conn.last_insert_rowid();
    Ok(AlbumRecord {
        id,
        name: name.to_string(),
        description,
        accent_color,
        page_width_mm,
        page_height_mm,
        margin_mm,
        gutter_mm,
        default_sizing_mode,
        default_print_short_mm,
        default_print_long_mm,
        target_photo_count,
        created_at: now,
        updated_at: now,
        photo_count: 0,
        placed_count: 0,
    })
}

#[tauri::command]
pub fn update_album(
    state: State<'_, AppState>,
    album_id: i64,
    input: CreateAlbumInput,
) -> AppResult<AlbumRecord> {
    let name = input.name.trim();
    if name.is_empty() {
        return Err(AppError::Message("Album name cannot be empty".into()));
    }
    let now = now_unix();
    let db = state.current_db()?;
    let conn = db
        .conn
        .lock()
        .map_err(|e| AppError::Message(e.to_string()))?;

    let existing: AlbumRecord = conn.query_row(
        "SELECT a.id, a.name, a.description, a.accent_color,
                a.page_width_mm, a.page_height_mm, a.margin_mm, a.gutter_mm,
                a.default_sizing_mode, a.default_print_short_mm, a.default_print_long_mm,
                a.target_photo_count, a.created_at, a.updated_at,
                (SELECT COUNT(*) FROM album_photos ap JOIN photos p ON p.id = ap.photo_id WHERE ap.album_id = a.id AND p.is_hidden = 0),
                (SELECT COUNT(DISTINCT si.photo_id) FROM spread_items si JOIN spreads s ON s.id = si.spread_id JOIN photos p ON p.id = si.photo_id WHERE s.album_id = a.id AND p.is_hidden = 0)
         FROM albums a WHERE a.id = ?1",
        params![album_id],
        |r| {
            Ok(AlbumRecord {
                id: r.get(0)?,
                name: r.get(1)?,
                description: r.get(2)?,
                accent_color: r.get(3)?,
                page_width_mm: r.get(4)?,
                page_height_mm: r.get(5)?,
                margin_mm: r.get(6)?,
                gutter_mm: r.get(7)?,
                default_sizing_mode: r.get(8)?,
                default_print_short_mm: r.get(9)?,
                default_print_long_mm: r.get(10)?,
                target_photo_count: r.get(11)?,
                created_at: r.get(12)?,
                updated_at: r.get(13)?,
                photo_count: r.get(14)?,
                placed_count: r.get(15)?,
            })
        },
    )?;

    let description = input.description.unwrap_or(existing.description);
    let accent_color = input.accent_color.unwrap_or(existing.accent_color);
    let page_width_mm = input.page_width_mm.unwrap_or(existing.page_width_mm);
    let page_height_mm = input.page_height_mm.unwrap_or(existing.page_height_mm);
    let margin_mm = input.margin_mm.unwrap_or(existing.margin_mm);
    let gutter_mm = input.gutter_mm.unwrap_or(existing.gutter_mm);
    let default_sizing_mode = match input.default_sizing_mode.as_deref() {
        Some("fit_short_edge") => "fit_short_edge".to_string(),
        Some("exact") => "exact".to_string(),
        _ => existing.default_sizing_mode,
    };
    let default_print_short_mm = input
        .default_print_short_mm
        .unwrap_or(existing.default_print_short_mm);
    let default_print_long_mm = input
        .default_print_long_mm
        .unwrap_or(existing.default_print_long_mm);
    let target_photo_count = input
        .target_photo_count
        .unwrap_or(existing.target_photo_count)
        .max(0);

    conn.execute(
        "UPDATE albums SET
            name = ?1,
            description = ?2,
            accent_color = ?3,
            page_width_mm = ?4,
            page_height_mm = ?5,
            margin_mm = ?6,
            gutter_mm = ?7,
            default_sizing_mode = ?8,
            default_print_short_mm = ?9,
            default_print_long_mm = ?10,
            target_photo_count = ?11,
            updated_at = ?12
         WHERE id = ?13",
        params![
            name,
            description,
            accent_color,
            page_width_mm,
            page_height_mm,
            margin_mm,
            gutter_mm,
            default_sizing_mode,
            default_print_short_mm,
            default_print_long_mm,
            target_photo_count,
            now,
            album_id,
        ],
    )?;

    Ok(AlbumRecord {
        id: album_id,
        name: name.to_string(),
        description,
        accent_color,
        page_width_mm,
        page_height_mm,
        margin_mm,
        gutter_mm,
        default_sizing_mode,
        default_print_short_mm,
        default_print_long_mm,
        target_photo_count,
        created_at: existing.created_at,
        updated_at: now,
        photo_count: existing.photo_count,
        placed_count: existing.placed_count,
    })
}

#[tauri::command]
pub fn delete_album(state: State<'_, AppState>, album_id: i64) -> AppResult<()> {
    let db = state.current_db()?;
    let conn = db
        .conn
        .lock()
        .map_err(|e| AppError::Message(e.to_string()))?;
    conn.execute("DELETE FROM albums WHERE id = ?1", params![album_id])?;
    Ok(())
}

#[tauri::command]
pub fn add_photos_to_album(
    state: State<'_, AppState>,
    album_id: i64,
    photo_ids: Vec<i64>,
    sort_by: Option<String>,
) -> AppResult<()> {
    let now = now_unix();
    {
        let db = state.current_db()?;
        let mut conn = db
            .conn
            .lock()
            .map_err(|e| AppError::Message(e.to_string()))?;
        let tx = conn.transaction()?;
        {
            let mut stmt = tx.prepare(
                "INSERT OR IGNORE INTO album_photos (album_id, photo_id, added_at) VALUES (?1, ?2, ?3)",
            )?;
            for pid in &photo_ids {
                stmt.execute(params![album_id, pid, now])?;
            }
            tx.execute(
                "UPDATE albums SET updated_at = ?1 WHERE id = ?2",
                params![now, album_id],
            )?;
        }
        tx.commit()?;
    }
    auto_insert_photos_into_album(&*state.current_db()?, album_id, &photo_ids, sort_by.as_deref())?;
    Ok(())
}

#[tauri::command]
pub fn remove_photos_from_album(
    state: State<'_, AppState>,
    album_id: i64,
    photo_ids: Vec<i64>,
) -> AppResult<()> {
    let now = now_unix();
    {
        let db = state.current_db()?;
        let mut conn = db
            .conn
            .lock()
            .map_err(|e| AppError::Message(e.to_string()))?;
        let tx = conn.transaction()?;
        {
            let mut stmt =
                tx.prepare("DELETE FROM album_photos WHERE album_id = ?1 AND photo_id = ?2")?;
            for pid in &photo_ids {
                stmt.execute(params![album_id, pid])?;
            }
            tx.execute(
                "UPDATE albums SET updated_at = ?1 WHERE id = ?2",
                params![now, album_id],
            )?;
        }
        tx.commit()?;
    }
    remove_photos_from_album_spreads(&*state.current_db()?, album_id, &photo_ids)?;
    Ok(())
}

#[tauri::command]
pub fn set_photos_hidden(
    state: State<'_, AppState>,
    photo_ids: Vec<i64>,
    hidden: bool,
) -> AppResult<()> {
    let val = if hidden { 1 } else { 0 };
    let db = state.current_db()?;
    let mut conn = db
        .conn
        .lock()
        .map_err(|e| AppError::Message(e.to_string()))?;
    let tx = conn.transaction()?;
    {
        let mut stmt = tx.prepare("UPDATE photos SET is_hidden = ?1 WHERE id = ?2")?;
        for pid in &photo_ids {
            stmt.execute(params![val, pid])?;
        }
    }
    tx.commit()?;
    Ok(())
}

#[tauri::command]
pub fn set_photo_rating(
    state: State<'_, AppState>,
    photo_id: i64,
    rating: i32,
) -> AppResult<()> {
    let clamped = rating.clamp(0, 5);
    let db = state.current_db()?;
    let conn = db
        .conn
        .lock()
        .map_err(|e| AppError::Message(e.to_string()))?;
    conn.execute(
        "UPDATE photos SET rating = ?1 WHERE id = ?2",
        params![clamped, photo_id],
    )?;
    Ok(())
}

// ============================================================
// Phase 3: Configurable Spread Preview & Layout Studio
// ============================================================

#[tauri::command]
pub fn get_album_spreads(
    state: State<'_, AppState>,
    album_id: i64,
) -> AppResult<Vec<SpreadRecord>> {
    load_album_spreads(&*state.current_db()?, album_id)
}

#[tauri::command]
pub fn create_spread(
    state: State<'_, AppState>,
    album_id: i64,
    title: Option<String>,
) -> AppResult<Vec<SpreadRecord>> {
    {
        let db = state.current_db()?;
        let conn = db
            .conn
            .lock()
            .map_err(|e| AppError::Message(e.to_string()))?;
        let next_pos: i32 = conn.query_row(
            "SELECT COALESCE(MAX(position), -1) + 1 FROM spreads WHERE album_id = ?1",
            params![album_id],
            |r| r.get(0),
        )?;
        conn.execute(
            "INSERT INTO spreads (album_id, position, title, left_template, right_template, background_color)
             VALUES (?1, ?2, ?3, 'single', 'single', '#f6f4ef')",
            params![album_id, next_pos, title.unwrap_or_default()],
        )?;
    }
    load_album_spreads(&*state.current_db()?, album_id)
}

#[tauri::command]
pub fn update_spread(
    state: State<'_, AppState>,
    spread_id: i64,
    title: Option<String>,
    background_color: Option<String>,
) -> AppResult<()> {
    let db = state.current_db()?;
    let conn = db
        .conn
        .lock()
        .map_err(|e| AppError::Message(e.to_string()))?;
    if let Some(t) = title {
        conn.execute(
            "UPDATE spreads SET title = ?1 WHERE id = ?2",
            params![t, spread_id],
        )?;
    }
    if let Some(bg) = background_color {
        conn.execute(
            "UPDATE spreads SET background_color = ?1 WHERE id = ?2",
            params![bg, spread_id],
        )?;
    }
    Ok(())
}

#[tauri::command]
pub fn delete_spread(
    state: State<'_, AppState>,
    album_id: i64,
    spread_id: i64,
) -> AppResult<Vec<SpreadRecord>> {
    {
        let db = state.current_db()?;
        let mut conn = db
            .conn
            .lock()
            .map_err(|e| AppError::Message(e.to_string()))?;
        let tx = conn.transaction()?;
        tx.execute("DELETE FROM spreads WHERE id = ?1", params![spread_id])?;
        // Re-pack positions densely
        let ids: Vec<i64> = {
            let mut stmt = tx.prepare(
                "SELECT id FROM spreads WHERE album_id = ?1 ORDER BY position ASC, id ASC",
            )?;
            let rows = stmt.query_map(params![album_id], |r| r.get(0))?;
            let mut out = Vec::new();
            for r in rows {
                out.push(r?);
            }
            out
        };
        let mut upd = tx.prepare("UPDATE spreads SET position = ?1 WHERE id = ?2")?;
        for (idx, id) in ids.into_iter().enumerate() {
            upd.execute(params![idx as i32, id])?;
        }
        drop(upd);
        tx.commit()?;
    }
    load_album_spreads(&*state.current_db()?, album_id)
}

#[tauri::command]
pub fn reorder_spreads(
    state: State<'_, AppState>,
    album_id: i64,
    spread_ids: Vec<i64>,
) -> AppResult<Vec<SpreadRecord>> {
    {
        let db = state.current_db()?;
        let mut conn = db
            .conn
            .lock()
            .map_err(|e| AppError::Message(e.to_string()))?;
        let tx = conn.transaction()?;
        {
            let mut upd = tx.prepare(
                "UPDATE spreads SET position = ?1 WHERE id = ?2 AND album_id = ?3",
            )?;
            for (idx, sid) in spread_ids.iter().enumerate() {
                upd.execute(params![idx as i32, sid, album_id])?;
            }
        }
        tx.commit()?;
    }
    load_album_spreads(&*state.current_db()?, album_id)
}

#[tauri::command]
pub fn apply_page_template(
    state: State<'_, AppState>,
    album_id: i64,
    spread_id: i64,
    side: String,
    template: String,
) -> AppResult<Vec<SpreadRecord>> {
    let album = load_album(&*state.current_db()?, album_id)?;
    {
        let db = state.current_db()?;
        let mut conn = db
            .conn
            .lock()
            .map_err(|e| AppError::Message(e.to_string()))?;
        let tx = conn.transaction()?;
        apply_page_template_tx(&tx, &album, spread_id, &side, &template)?;
        tx.commit()?;
    }

    load_album_spreads(&*state.current_db()?, album_id)
}

#[tauri::command]
pub fn place_photo_on_spread(
    state: State<'_, AppState>,
    album_id: i64,
    spread_id: i64,
    photo_id: i64,
    side: String,
    x_mm: Option<f64>,
    y_mm: Option<f64>,
) -> AppResult<Vec<SpreadRecord>> {
    let album = load_album(&*state.current_db()?, album_id)?;
    {
        let db = state.current_db()?;
        let conn = db
            .conn
            .lock()
            .map_err(|e| AppError::Message(e.to_string()))?;

        let (ar, focal_x, focal_y): (f64, f64, f64) = conn.query_row(
            "SELECT aspect_ratio, focal_x, focal_y FROM photos WHERE id = ?1",
            params![photo_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?;

        let (left_tpl, right_tpl): (String, String) = conn.query_row(
            "SELECT left_template, right_template FROM spreads WHERE id = ?1",
            params![spread_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;

        let existing_on_side: usize = conn.query_row(
            "SELECT COUNT(*) FROM spread_items WHERE spread_id = ?1 AND side = ?2",
            params![spread_id, side],
            |r| Ok(r.get::<_, i64>(0)? as usize),
        )?;

        let next_z: i32 = conn.query_row(
            "SELECT COALESCE(MAX(z_index), -1) + 1 FROM spread_items WHERE spread_id = ?1",
            params![spread_id],
            |r| r.get(0),
        )?;

        let tpl = if side == "right" { &right_tpl } else { &left_tpl };
        let slots = page_template_slots(&album, &side, tpl);
        let chosen_slot = slots[existing_on_side % slots.len().max(1)];

        let mut rect = fit_photo_in_slot(
            chosen_slot,
            &album.default_sizing_mode,
            album.default_print_short_mm,
            ar,
        );

        // If user dropped at explicit coordinates on the canvas, center around drop point
        if let (Some(dx), Some(dy)) = (x_mm, y_mm) {
            let spread_w = album.page_width_mm * 2.0;
            let spread_h = album.page_height_mm;
            // Use default physical print size when free-dropping
            let (pw, ph) = if album.default_sizing_mode == "fit_short_edge" {
                compute_print_dims_mm(
                    "fit_short_edge",
                    album.default_print_short_mm,
                    ar,
                    album.page_width_mm - 2.0 * album.margin_mm,
                    album.page_height_mm - 2.0 * album.margin_mm,
                )
            } else if ar >= 1.0 {
                (album.default_print_long_mm, album.default_print_short_mm)
            } else {
                (album.default_print_short_mm, album.default_print_long_mm)
            };
            rect.w = pw.min(album.page_width_mm - 2.0 * album.margin_mm);
            rect.h = ph.min(album.page_height_mm - 2.0 * album.margin_mm);
            rect.x = (dx - rect.w / 2.0).clamp(0.0, (spread_w - rect.w).max(0.0));
            rect.y = (dy - rect.h / 2.0).clamp(0.0, (spread_h - rect.h).max(0.0));
        }

        // Enforce single placement per album: remove any existing placement of this photo in this album before placing
        conn.execute(
            "DELETE FROM spread_items
             WHERE photo_id = ?1
               AND spread_id IN (SELECT id FROM spreads WHERE album_id = ?2)",
            params![photo_id, album_id],
        )?;

        conn.execute(
            "INSERT INTO spread_items (
                spread_id, photo_id, side, x_mm, y_mm, width_mm, height_mm,
                sizing_mode, short_edge_mm, crop_x, crop_y, crop_zoom, caption, z_index
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 1.0, '', ?12)",
            params![
                spread_id,
                photo_id,
                side,
                rect.x,
                rect.y,
                rect.w,
                rect.h,
                album.default_sizing_mode,
                album.default_print_short_mm,
                focal_x,
                focal_y,
                next_z,
            ],
        )?;
    }
    load_album_spreads(&*state.current_db()?, album_id)
}

#[derive(Debug, Deserialize)]
pub struct UpdateSpreadItemInput {
    pub side: Option<String>,
    pub x_mm: Option<f64>,
    pub y_mm: Option<f64>,
    pub width_mm: Option<f64>,
    pub height_mm: Option<f64>,
    pub sizing_mode: Option<String>,
    pub short_edge_mm: Option<f64>,
    pub crop_x: Option<f64>,
    pub crop_y: Option<f64>,
    pub crop_zoom: Option<f64>,
    pub caption: Option<String>,
    pub z_index: Option<i32>,
}

#[tauri::command]
pub fn update_spread_item(
    state: State<'_, AppState>,
    album_id: i64,
    item_id: i64,
    input: UpdateSpreadItemInput,
) -> AppResult<Vec<SpreadRecord>> {
    let album = load_album(&*state.current_db()?, album_id)?;
    {
        let db = state.current_db()?;
        let conn = db
            .conn
            .lock()
            .map_err(|e| AppError::Message(e.to_string()))?;

        let (
            cur_side,
            cur_x,
            cur_y,
            cur_w,
            cur_h,
            cur_mode,
            cur_short,
            cur_cx,
            cur_cy,
            cur_zoom,
            cur_caption,
            cur_z,
            ar,
        ): (
            String,
            f64,
            f64,
            f64,
            f64,
            String,
            f64,
            f64,
            f64,
            f64,
            String,
            i32,
            f64,
        ) = conn.query_row(
            "SELECT si.side, si.x_mm, si.y_mm, si.width_mm, si.height_mm,
                    si.sizing_mode, si.short_edge_mm,
                    si.crop_x, si.crop_y, si.crop_zoom, si.caption, si.z_index,
                    p.aspect_ratio
             FROM spread_items si
             JOIN photos p ON p.id = si.photo_id
             WHERE si.id = ?1",
            params![item_id],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                    r.get(7)?,
                    r.get(8)?,
                    r.get(9)?,
                    r.get(10)?,
                    r.get(11)?,
                    r.get(12)?,
                ))
            },
        )?;

        let mode = input.sizing_mode.unwrap_or(cur_mode);
        let short_mm = input.short_edge_mm.unwrap_or(cur_short).max(20.0);

        let (mut w, mut h) = (
            input.width_mm.unwrap_or(cur_w).max(15.0),
            input.height_mm.unwrap_or(cur_h).max(15.0),
        );

        // In fit_short_edge mode, keep exact photo aspect ratio derived from short_edge_mm
        if mode == "fit_short_edge" {
            let max_w = (album.page_width_mm * 2.0).max(40.0);
            let max_h = album.page_height_mm.max(40.0);
            let (cw, ch) = compute_print_dims_mm("fit_short_edge", short_mm, ar, max_w, max_h);
            w = cw;
            h = ch;
        }

        let x = input.x_mm.unwrap_or(cur_x);
        let y = input.y_mm.unwrap_or(cur_y);
        let side = input.side.unwrap_or_else(|| {
            let center_x = x + w / 2.0;
            if center_x >= album.page_width_mm {
                "right".to_string()
            } else {
                "left".to_string()
            }
        });
        let _ = cur_side;

        let cx = input.crop_x.unwrap_or(cur_cx).clamp(0.0, 1.0);
        let cy = input.crop_y.unwrap_or(cur_cy).clamp(0.0, 1.0);
        let zoom = if mode == "fit_short_edge" {
            1.0
        } else {
            input.crop_zoom.unwrap_or(cur_zoom).clamp(1.0, 3.0)
        };
        let caption = input.caption.unwrap_or(cur_caption);
        let z = input.z_index.unwrap_or(cur_z);

        conn.execute(
            "UPDATE spread_items SET
                side = ?1, x_mm = ?2, y_mm = ?3, width_mm = ?4, height_mm = ?5,
                sizing_mode = ?6, short_edge_mm = ?7,
                crop_x = ?8, crop_y = ?9, crop_zoom = ?10,
                caption = ?11, z_index = ?12
             WHERE id = ?13",
            params![side, x, y, w, h, mode, short_mm, cx, cy, zoom, caption, z, item_id],
        )?;
    }
    load_album_spreads(&*state.current_db()?, album_id)
}

#[tauri::command]
pub fn swap_spread_items(
    state: State<'_, AppState>,
    album_id: i64,
    item_a_id: i64,
    item_b_id: i64,
) -> AppResult<Vec<SpreadRecord>> {
    if item_a_id == item_b_id {
        return load_album_spreads(&*state.current_db()?, album_id);
    }
    let album = load_album(&*state.current_db()?, album_id)?;
    {
        let db = state.current_db()?;
        let mut conn = db
            .conn
            .lock()
            .map_err(|e| AppError::Message(e.to_string()))?;
        let tx = conn.transaction()?;

        let fetch = |id: i64| -> AppResult<(i64, String, f64, f64, f64, f64, f64, f64)> {
            tx.query_row(
                "SELECT si.photo_id, si.sizing_mode, si.short_edge_mm, si.width_mm, si.height_mm,
                        p.aspect_ratio, p.focal_x, p.focal_y
                 FROM spread_items si JOIN photos p ON p.id = si.photo_id
                 WHERE si.id = ?1",
                params![id],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                        r.get(6)?,
                        r.get(7)?,
                    ))
                },
            )
            .map_err(AppError::from)
        };

        let (pid_a, mode_a, short_a, w_a, h_a, ar_a, fx_a, fy_a) = fetch(item_a_id)?;
        let (pid_b, mode_b, short_b, w_b, h_b, ar_b, fx_b, fy_b) = fetch(item_b_id)?;

        // Slot A gets photo B; Slot B gets photo A
        let (new_wa, new_ha) = if mode_a == "fit_short_edge" {
            compute_print_dims_mm(
                "fit_short_edge",
                short_a,
                ar_b,
                album.page_width_mm,
                album.page_height_mm,
            )
        } else {
            (w_a, h_a)
        };
        let (new_wb, new_hb) = if mode_b == "fit_short_edge" {
            compute_print_dims_mm(
                "fit_short_edge",
                short_b,
                ar_a,
                album.page_width_mm,
                album.page_height_mm,
            )
        } else {
            (w_b, h_b)
        };

        tx.execute(
            "UPDATE spread_items SET photo_id = ?1, width_mm = ?2, height_mm = ?3, crop_x = ?4, crop_y = ?5, crop_zoom = 1.0 WHERE id = ?6",
            params![pid_b, new_wa, new_ha, fx_b, fy_b, item_a_id],
        )?;
        tx.execute(
            "UPDATE spread_items SET photo_id = ?1, width_mm = ?2, height_mm = ?3, crop_x = ?4, crop_y = ?5, crop_zoom = 1.0 WHERE id = ?6",
            params![pid_a, new_wb, new_hb, fx_a, fy_a, item_b_id],
        )?;

        tx.commit()?;
    }
    load_album_spreads(&*state.current_db()?, album_id)
}

#[tauri::command]
pub fn remove_spread_item(
    state: State<'_, AppState>,
    album_id: i64,
    item_id: i64,
) -> AppResult<Vec<SpreadRecord>> {
    {
        let db = state.current_db()?;
        let conn = db
            .conn
            .lock()
            .map_err(|e| AppError::Message(e.to_string()))?;
        conn.execute("DELETE FROM spread_items WHERE id = ?1", params![item_id])?;
    }
    load_album_spreads(&*state.current_db()?, album_id)
}

#[tauri::command]
pub fn auto_layout_album(
    state: State<'_, AppState>,
    album_id: i64,
    strategy: String,
    max_per_page: usize,
    layout_mode: Option<String>,
) -> AppResult<Vec<SpreadRecord>> {
    layout_auto_album(
        &*state.current_db()?,
        album_id,
        &strategy,
        max_per_page,
        layout_mode.as_deref(),
    )
}

#[tauri::command]
pub fn rebalance_album_spreads(
    state: State<'_, AppState>,
    album_id: i64,
    max_per_page: usize,
    layout_mode: String,
    include_unplaced: bool,
) -> AppResult<Vec<SpreadRecord>> {
    layout_rebalance_album_spreads(
        &*state.current_db()?,
        album_id,
        max_per_page,
        &layout_mode,
        include_unplaced,
    )
}

#[tauri::command]
pub fn move_spread_item(
    state: State<'_, AppState>,
    album_id: i64,
    item_id: i64,
    target_spread_id: i64,
    target_side: String,
    mode: String,
) -> AppResult<Vec<SpreadRecord>> {
    layout_move_spread_item(
        &*state.current_db()?,
        album_id,
        item_id,
        target_spread_id,
        &target_side,
        &mode,
    )
}

#[tauri::command]
pub fn restore_album_spreads(
    state: State<'_, AppState>,
    album_id: i64,
    spreads: Vec<SpreadRecord>,
) -> AppResult<Vec<SpreadRecord>> {
    {
        let db = state.current_db()?;
        let mut conn = db
            .conn
            .lock()
            .map_err(|e| AppError::Message(e.to_string()))?;
        let tx = conn.transaction()?;
        tx.execute("DELETE FROM spreads WHERE album_id = ?1", params![album_id])?;
        for (pos, sp) in spreads.iter().enumerate() {
            tx.execute(
                "INSERT INTO spreads (album_id, position, title, left_template, right_template, background_color)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![
                    album_id,
                    pos as i32,
                    sp.title,
                    sp.left_template,
                    sp.right_template,
                    sp.background_color,
                ],
            )?;
            let new_spread_id = tx.last_insert_rowid();
            for it in &sp.items {
                tx.execute(
                    "INSERT INTO spread_items (
                        spread_id, photo_id, side, x_mm, y_mm, width_mm, height_mm,
                        sizing_mode, short_edge_mm, crop_x, crop_y, crop_zoom, caption, z_index
                    ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
                    params![
                        new_spread_id,
                        it.photo_id,
                        it.side,
                        it.x_mm,
                        it.y_mm,
                        it.width_mm,
                        it.height_mm,
                        it.sizing_mode,
                        it.short_edge_mm,
                        it.crop_x,
                        it.crop_y,
                        it.crop_zoom,
                        it.caption,
                        it.z_index,
                    ],
                )?;
            }
        }
        tx.commit()?;
    }
    load_album_spreads(&*state.current_db()?, album_id)
}

#[tauri::command]
pub fn get_photo_album_context(
    state: State<'_, AppState>,
    photo_id: i64,
) -> AppResult<Vec<PhotoAlbumSpreadContext>> {
    get_photo_album_contexts(&*state.current_db()?, photo_id)
}

// ============================================================
// Phase 4: High-Resolution Print Export (JPEGs + PDF)
// ============================================================

#[tauri::command]
pub async fn export_album(
    app: AppHandle,
    state: State<'_, AppState>,
    options: ExportOptions,
) -> AppResult<ExportResult> {
    let db = state.current_db()?;
    tauri::async_runtime::spawn_blocking(move || run_export_album(&app, &db, &options))
        .await
        .map_err(|e| AppError::Message(e.to_string()))?
}

#[tauri::command]
pub async fn export_all_albums(
    app: AppHandle,
    state: State<'_, AppState>,
    options: BatchExportOptions,
) -> AppResult<BatchExportResult> {
    let db = state.current_db()?;
    tauri::async_runtime::spawn_blocking(move || run_export_all_albums(&app, &db, &options))
        .await
        .map_err(|e| AppError::Message(e.to_string()))?
}

// ============================================================
// LAN Host Server (serves bundled UI + DB-only API over Wi-Fi)
// ============================================================

#[tauri::command]
pub async fn start_lan_server(
    app: AppHandle,
    lan: State<'_, crate::lan_server::LanServerManager>,
    port: Option<u16>,
) -> AppResult<crate::lan_server::LanServerStatus> {
    lan.start(app, port).await
}

#[tauri::command]
pub fn stop_lan_server(
    app: AppHandle,
    lan: State<'_, crate::lan_server::LanServerManager>,
) -> AppResult<crate::lan_server::LanServerStatus> {
    Ok(lan.stop(&app))
}

#[tauri::command]
pub fn get_lan_server_status(
    lan: State<'_, crate::lan_server::LanServerManager>,
) -> AppResult<crate::lan_server::LanServerStatus> {
    Ok(lan.status())
}

#[tauri::command]
pub fn notify_lan_sync(
    lan: State<'_, crate::lan_server::LanServerManager>,
    kind: String,
    album_id: Option<i64>,
) -> AppResult<()> {
    lan.broadcast(&kind, album_id, "host");
    Ok(())
}
