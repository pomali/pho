use crate::error::{AppError, AppResult};
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::Mutex;

pub struct Db {
    pub conn: Mutex<Connection>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LibraryFolder {
    pub id: i64,
    pub path: String,
    pub added_at: i64,
    pub last_scanned_at: Option<i64>,
    pub photo_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PhotoRecord {
    pub id: i64,
    pub folder_id: i64,
    pub path: String,
    pub file_name: String,
    pub file_ext: String,
    pub file_size: i64,
    pub mtime_sec: i64,
    pub thumb_key: String,
    pub width: i32,
    pub height: i32,
    pub orientation: String,
    pub aspect_ratio: f64,
    pub taken_at: i64,
    pub taken_at_source: String,
    pub camera_make: Option<String>,
    pub camera_model: Option<String>,
    pub lens_model: Option<String>,
    pub iso: Option<i32>,
    pub focal_length: Option<f64>,
    pub f_number: Option<f64>,
    pub exposure_time: Option<String>,
    pub dominant_hex: String,
    pub palette: Vec<String>,
    pub dominant_hue: f64,
    pub color_family: String,
    pub warmth: f64,
    pub brightness: f64,
    pub saturation: f64,
    pub sharpness: f64,
    pub busyness: f64,
    pub focal_x: f64,
    pub focal_y: f64,
    pub phash: String,
    pub event_id: Option<i64>,
    pub is_hidden: bool,
    pub rating: i32,
    pub album_ids: Vec<i64>,
    pub tag_ids: Vec<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EventRecord {
    pub id: i64,
    pub title: String,
    pub custom_title: bool,
    pub start_ts: i64,
    pub end_ts: i64,
    pub photo_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TagRecord {
    pub id: i64,
    pub name: String,
    pub color: String,
    pub photo_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AlbumRecord {
    pub id: i64,
    pub name: String,
    pub description: String,
    pub accent_color: String,
    pub page_width_mm: f64,
    pub page_height_mm: f64,
    pub margin_mm: f64,
    pub gutter_mm: f64,
    pub default_sizing_mode: String,
    pub default_print_short_mm: f64,
    pub default_print_long_mm: f64,
    pub target_photo_count: i64,
    pub created_at: i64,
    pub updated_at: i64,
    pub photo_count: i64,
    pub placed_count: i64,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct PhotoFilter {
    pub folder_id: Option<i64>,
    pub album_id: Option<i64>,
    pub exclude_album_id: Option<i64>,
    pub unassigned_only: Option<bool>,
    pub event_id: Option<i64>,
    pub tag_ids: Option<Vec<i64>>,
    pub orientation: Option<String>,
    pub color_family: Option<String>,
    pub print_quality: Option<String>,
    pub warmth_min: Option<f64>,
    pub warmth_max: Option<f64>,
    pub sharpness_min: Option<f64>,
    pub busyness_min: Option<f64>,
    pub busyness_max: Option<f64>,
    pub focal_zone: Option<String>,
    pub date_from: Option<i64>,
    pub date_to: Option<i64>,
    pub search: Option<String>,
    pub include_hidden: Option<bool>,
    pub sort_by: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct FacetCount {
    pub key: String,
    pub count: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct LibrarySummary {
    pub total_photos: i64,
    pub hidden_photos: i64,
    pub unassigned_photos: i64,
    pub orientations: Vec<FacetCount>,
    pub color_families: Vec<FacetCount>,
    pub folders: Vec<LibraryFolder>,
    pub albums: Vec<AlbumRecord>,
    pub events: Vec<EventRecord>,
    pub tags: Vec<TagRecord>,
}

impl Db {
    pub fn open(path: &Path) -> AppResult<Self> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let conn = Connection::open(path)?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        conn.busy_timeout(std::time::Duration::from_secs(5))?;

        let db = Self {
            conn: Mutex::new(conn),
        };
        db.init_schema()?;
        Ok(db)
    }

    fn init_schema(&self) -> AppResult<()> {
        let conn = self.conn.lock().map_err(|e| AppError::Message(e.to_string()))?;
        conn.execute_batch(
            "
            CREATE TABLE IF NOT EXISTS library_folders (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                path TEXT NOT NULL UNIQUE,
                added_at INTEGER NOT NULL,
                last_scanned_at INTEGER
            );

            CREATE TABLE IF NOT EXISTS events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                title TEXT NOT NULL,
                custom_title INTEGER NOT NULL DEFAULT 0,
                start_ts INTEGER NOT NULL,
                end_ts INTEGER NOT NULL,
                photo_count INTEGER NOT NULL DEFAULT 0
            );

            CREATE TABLE IF NOT EXISTS photos (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                folder_id INTEGER NOT NULL REFERENCES library_folders(id) ON DELETE CASCADE,
                path TEXT NOT NULL UNIQUE,
                file_name TEXT NOT NULL,
                file_ext TEXT NOT NULL,
                file_size INTEGER NOT NULL,
                mtime_sec INTEGER NOT NULL,
                thumb_key TEXT NOT NULL,
                width INTEGER NOT NULL,
                height INTEGER NOT NULL,
                orientation TEXT NOT NULL,
                aspect_ratio REAL NOT NULL,
                taken_at INTEGER NOT NULL,
                taken_at_source TEXT NOT NULL,
                camera_make TEXT,
                camera_model TEXT,
                lens_model TEXT,
                iso INTEGER,
                focal_length REAL,
                f_number REAL,
                exposure_time TEXT,
                dominant_hex TEXT NOT NULL,
                palette_json TEXT NOT NULL,
                dominant_hue REAL NOT NULL,
                color_family TEXT NOT NULL,
                warmth REAL NOT NULL,
                brightness REAL NOT NULL,
                saturation REAL NOT NULL,
                sharpness REAL NOT NULL,
                busyness REAL NOT NULL,
                focal_x REAL NOT NULL,
                focal_y REAL NOT NULL,
                phash TEXT NOT NULL DEFAULT '',
                event_id INTEGER REFERENCES events(id) ON DELETE SET NULL,
                is_hidden INTEGER NOT NULL DEFAULT 0,
                rating INTEGER NOT NULL DEFAULT 0,
                indexed_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS tags (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL UNIQUE,
                color TEXT NOT NULL DEFAULT '#6b7280'
            );

            CREATE TABLE IF NOT EXISTS photo_tags (
                photo_id INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
                tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
                PRIMARY KEY (photo_id, tag_id)
            );

            CREATE TABLE IF NOT EXISTS albums (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                description TEXT NOT NULL DEFAULT '',
                accent_color TEXT NOT NULL DEFAULT '#e59352',
                page_width_mm REAL NOT NULL DEFAULT 210.0,
                page_height_mm REAL NOT NULL DEFAULT 210.0,
                margin_mm REAL NOT NULL DEFAULT 15.0,
                gutter_mm REAL NOT NULL DEFAULT 10.0,
                default_sizing_mode TEXT NOT NULL DEFAULT 'exact',
                default_print_short_mm REAL NOT NULL DEFAULT 100.0,
                default_print_long_mm REAL NOT NULL DEFAULT 150.0,
                target_photo_count INTEGER NOT NULL DEFAULT 0,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS album_photos (
                album_id INTEGER NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
                photo_id INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
                added_at INTEGER NOT NULL,
                PRIMARY KEY (album_id, photo_id)
            );

            CREATE TABLE IF NOT EXISTS spreads (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                album_id INTEGER NOT NULL REFERENCES albums(id) ON DELETE CASCADE,
                position INTEGER NOT NULL,
                title TEXT NOT NULL DEFAULT '',
                left_template TEXT NOT NULL DEFAULT 'single',
                right_template TEXT NOT NULL DEFAULT 'single',
                background_color TEXT NOT NULL DEFAULT '#f6f4ef'
            );

            CREATE TABLE IF NOT EXISTS spread_items (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                spread_id INTEGER NOT NULL REFERENCES spreads(id) ON DELETE CASCADE,
                photo_id INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
                side TEXT NOT NULL DEFAULT 'left',
                x_mm REAL NOT NULL,
                y_mm REAL NOT NULL,
                width_mm REAL NOT NULL,
                height_mm REAL NOT NULL,
                sizing_mode TEXT NOT NULL DEFAULT 'exact',
                short_edge_mm REAL NOT NULL DEFAULT 100.0,
                crop_x REAL NOT NULL DEFAULT 0.5,
                crop_y REAL NOT NULL DEFAULT 0.5,
                crop_zoom REAL NOT NULL DEFAULT 1.0,
                caption TEXT NOT NULL DEFAULT '',
                z_index INTEGER NOT NULL DEFAULT 0
            );

            CREATE INDEX IF NOT EXISTS idx_photos_taken_at ON photos(taken_at);
            CREATE INDEX IF NOT EXISTS idx_photos_folder_id ON photos(folder_id);
            CREATE INDEX IF NOT EXISTS idx_photos_orientation ON photos(orientation);
            CREATE INDEX IF NOT EXISTS idx_photos_color_family ON photos(color_family);
            CREATE INDEX IF NOT EXISTS idx_photos_event_id ON photos(event_id);
            CREATE INDEX IF NOT EXISTS idx_photos_is_hidden ON photos(is_hidden);
            CREATE INDEX IF NOT EXISTS idx_album_photos_album ON album_photos(album_id);
            CREATE INDEX IF NOT EXISTS idx_album_photos_photo ON album_photos(photo_id);
            CREATE INDEX IF NOT EXISTS idx_photo_tags_tag ON photo_tags(tag_id);
            CREATE INDEX IF NOT EXISTS idx_spreads_album ON spreads(album_id, position);
            CREATE INDEX IF NOT EXISTS idx_spread_items_spread ON spread_items(spread_id);
            ",
        )?;

        // Safe schema migration for existing libraries
        let _ = conn.execute(
            "ALTER TABLE albums ADD COLUMN target_photo_count INTEGER NOT NULL DEFAULT 0",
            [],
        );
        let _ = conn.execute(
            "ALTER TABLE photos ADD COLUMN phash TEXT NOT NULL DEFAULT ''",
            [],
        );

        // Sanitize any previously-indexed EXIF ASCII multi-string values containing `""`
        let mut to_fix: Vec<(i64, Option<String>, Option<String>, Option<String>)> = Vec::new();
        {
            let mut stmt = conn.prepare(
                "SELECT id, camera_make, camera_model, lens_model
                 FROM photos
                 WHERE COALESCE(camera_make, '') LIKE '%\"\"%'
                    OR COALESCE(camera_model, '') LIKE '%\"\"%'
                    OR COALESCE(lens_model, '') LIKE '%\"\"%'",
            )?;
            let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?;
            for r in rows {
                to_fix.push(r?);
            }
        }
        if !to_fix.is_empty() {
            let mut upd = conn.prepare(
                "UPDATE photos SET camera_make = ?1, camera_model = ?2, lens_model = ?3 WHERE id = ?4",
            )?;
            for (id, make, model, lens) in to_fix {
                let clean = |opt: Option<String>| -> Option<String> {
                    opt.and_then(|s| {
                        let c = crate::indexer::clean_exif_str(&s);
                        if c.is_empty() { None } else { Some(c) }
                    })
                };
                upd.execute(params![clean(make), clean(model), clean(lens), id])?;
            }
        }
        Ok(())
    }

    pub fn get_photo_path(&self, photo_id: i64) -> AppResult<Option<(String, String)>> {
        let conn = self.conn.lock().map_err(|e| AppError::Message(e.to_string()))?;
        let mut stmt = conn.prepare("SELECT path, thumb_key FROM photos WHERE id = ?1")?;
        let mut rows = stmt.query(params![photo_id])?;
        if let Some(row) = rows.next()? {
            Ok(Some((row.get(0)?, row.get(1)?)))
        } else {
            Ok(None)
        }
    }

    pub fn query_photos(&self, filter: &PhotoFilter) -> AppResult<Vec<PhotoRecord>> {
        let conn = self.conn.lock().map_err(|e| AppError::Message(e.to_string()))?;

        let mut sql = String::from(
            "SELECT
                p.id, p.folder_id, p.path, p.file_name, p.file_ext, p.file_size, p.mtime_sec,
                p.thumb_key, p.width, p.height, p.orientation, p.aspect_ratio, p.taken_at,
                p.taken_at_source, p.camera_make, p.camera_model, p.lens_model, p.iso,
                p.focal_length, p.f_number, p.exposure_time, p.dominant_hex, p.palette_json,
                p.dominant_hue, p.color_family, p.warmth, p.brightness, p.saturation,
                p.sharpness, p.busyness, p.focal_x, p.focal_y, p.event_id, p.is_hidden, p.rating,
                COALESCE((SELECT GROUP_CONCAT(ap.album_id) FROM album_photos ap WHERE ap.photo_id = p.id), '') AS album_ids,
                COALESCE((SELECT GROUP_CONCAT(pt.tag_id) FROM photo_tags pt WHERE pt.photo_id = p.id), '') AS tag_ids,
                COALESCE(p.phash, '') AS phash
            FROM photos p
            WHERE 1 = 1",
        );

        let mut bind_values: Vec<rusqlite::types::Value> = Vec::new();

        if !filter.include_hidden.unwrap_or(false) {
            sql.push_str(" AND p.is_hidden = 0");
        }
        if let Some(folder_id) = filter.folder_id {
            bind_values.push(folder_id.into());
            sql.push_str(&format!(" AND p.folder_id = ?{}", bind_values.len()));
        }
        if let Some(album_id) = filter.album_id {
            bind_values.push(album_id.into());
            sql.push_str(&format!(
                " AND EXISTS (SELECT 1 FROM album_photos ap WHERE ap.photo_id = p.id AND ap.album_id = ?{})",
                bind_values.len()
            ));
        }
        if let Some(exclude_album_id) = filter.exclude_album_id {
            bind_values.push(exclude_album_id.into());
            sql.push_str(&format!(
                " AND NOT EXISTS (SELECT 1 FROM album_photos ap WHERE ap.photo_id = p.id AND ap.album_id = ?{})",
                bind_values.len()
            ));
        }
        if filter.unassigned_only.unwrap_or(false) {
            sql.push_str(" AND NOT EXISTS (SELECT 1 FROM album_photos ap WHERE ap.photo_id = p.id)");
        }
        if let Some(event_id) = filter.event_id {
            bind_values.push(event_id.into());
            sql.push_str(&format!(" AND p.event_id = ?{}", bind_values.len()));
        }
        if let Some(ref tag_ids) = filter.tag_ids {
            if !tag_ids.is_empty() {
                let mut placeholders = Vec::with_capacity(tag_ids.len());
                for &tid in tag_ids {
                    bind_values.push(tid.into());
                    placeholders.push(format!("?{}", bind_values.len()));
                }
                sql.push_str(&format!(
                    " AND EXISTS (SELECT 1 FROM photo_tags pt WHERE pt.photo_id = p.id AND pt.tag_id IN ({}))",
                    placeholders.join(",")
                ));
            }
        }
        if let Some(ref orientation) = filter.orientation {
            if !orientation.is_empty() {
                bind_values.push(orientation.clone().into());
                sql.push_str(&format!(" AND p.orientation = ?{}", bind_values.len()));
            }
        }
        if let Some(ref color_family) = filter.color_family {
            if !color_family.is_empty() {
                bind_values.push(color_family.clone().into());
                sql.push_str(&format!(" AND p.color_family = ?{}", bind_values.len()));
            }
        }
        if let Some(ref pq) = filter.print_quality {
            match pq.as_str() {
                "print_ready" => {
                    sql.push_str(" AND (p.width * p.height >= 1800000 AND MIN(p.width, p.height) >= 1050)");
                }
                "high" => {
                    sql.push_str(" AND (p.width * p.height >= 8000000 AND MIN(p.width, p.height) >= 2000)");
                }
                "good" => {
                    sql.push_str(" AND (p.width * p.height >= 1800000 AND MIN(p.width, p.height) >= 1050 AND NOT (p.width * p.height >= 8000000 AND MIN(p.width, p.height) >= 2000))");
                }
                "fair" => {
                    sql.push_str(" AND (p.width * p.height >= 700000 AND MIN(p.width, p.height) >= 650 AND NOT (p.width * p.height >= 1800000 AND MIN(p.width, p.height) >= 1050))");
                }
                "low" => {
                    sql.push_str(" AND (p.width * p.height < 700000 OR MIN(p.width, p.height) < 650)");
                }
                _ => {}
            }
        }
        if let Some(w_min) = filter.warmth_min {
            bind_values.push(w_min.into());
            sql.push_str(&format!(" AND p.warmth >= ?{}", bind_values.len()));
        }
        if let Some(w_max) = filter.warmth_max {
            bind_values.push(w_max.into());
            sql.push_str(&format!(" AND p.warmth <= ?{}", bind_values.len()));
        }
        if let Some(s_min) = filter.sharpness_min {
            bind_values.push(s_min.into());
            sql.push_str(&format!(" AND p.sharpness >= ?{}", bind_values.len()));
        }
        if let Some(b_min) = filter.busyness_min {
            bind_values.push(b_min.into());
            sql.push_str(&format!(" AND p.busyness >= ?{}", bind_values.len()));
        }
        if let Some(b_max) = filter.busyness_max {
            bind_values.push(b_max.into());
            sql.push_str(&format!(" AND p.busyness <= ?{}", bind_values.len()));
        }
        if let Some(ref zone) = filter.focal_zone {
            match zone.as_str() {
                "center" => sql.push_str(" AND p.focal_x BETWEEN 0.33 AND 0.67 AND p.focal_y BETWEEN 0.33 AND 0.67"),
                "left" => sql.push_str(" AND p.focal_x < 0.38"),
                "right" => sql.push_str(" AND p.focal_x > 0.62"),
                "top" => sql.push_str(" AND p.focal_y < 0.38"),
                "bottom" => sql.push_str(" AND p.focal_y > 0.62"),
                _ => {}
            }
        }
        if let Some(d_from) = filter.date_from {
            bind_values.push(d_from.into());
            sql.push_str(&format!(" AND p.taken_at >= ?{}", bind_values.len()));
        }
        if let Some(d_to) = filter.date_to {
            bind_values.push(d_to.into());
            sql.push_str(&format!(" AND p.taken_at <= ?{}", bind_values.len()));
        }
        if let Some(ref search) = filter.search {
            let trimmed = search.trim();
            if !trimmed.is_empty() {
                let pattern = format!("%{}%", trimmed.to_lowercase());
                bind_values.push(pattern.into());
                let idx = bind_values.len();
                sql.push_str(&format!(
                    " AND (LOWER(p.file_name) LIKE ?{idx}
                        OR LOWER(COALESCE(p.camera_model, '')) LIKE ?{idx}
                        OR LOWER(COALESCE(p.lens_model, '')) LIKE ?{idx}
                        OR EXISTS (SELECT 1 FROM photo_tags pt JOIN tags t ON t.id = pt.tag_id WHERE pt.photo_id = p.id AND LOWER(t.name) LIKE ?{idx})
                        OR EXISTS (SELECT 1 FROM events e WHERE e.id = p.event_id AND LOWER(e.title) LIKE ?{idx}))"
                ));
            }
        }

        let order_clause = match filter.sort_by.as_deref() {
            Some("date_asc") => " ORDER BY p.taken_at ASC, p.id ASC",
            Some("sharpness_desc") => " ORDER BY p.sharpness DESC, p.taken_at DESC",
            Some("resolution_desc") => " ORDER BY (p.width * p.height) DESC, p.taken_at DESC",
            Some("resolution_asc") => " ORDER BY (p.width * p.height) ASC, p.taken_at DESC",
            Some("warmth_desc") => " ORDER BY p.warmth DESC, p.taken_at DESC",
            Some("warmth_asc") => " ORDER BY p.warmth ASC, p.taken_at DESC",
            Some("busyness_asc") => " ORDER BY p.busyness ASC, p.taken_at DESC",
            Some("busyness_desc") => " ORDER BY p.busyness DESC, p.taken_at DESC",
            Some("color_hue") => " ORDER BY CASE WHEN p.dominant_hue < 0 THEN 999.0 ELSE p.dominant_hue END ASC, p.brightness DESC",
            _ => " ORDER BY p.taken_at DESC, p.id DESC",
        };
        sql.push_str(order_clause);

        let mut stmt = conn.prepare(&sql)?;
        let params_refs: Vec<&dyn rusqlite::ToSql> =
            bind_values.iter().map(|v| v as &dyn rusqlite::ToSql).collect();

        let rows = stmt.query_map(params_refs.as_slice(), |row| {
            let palette_json: String = row.get(22)?;
            let palette: Vec<String> = serde_json::from_str(&palette_json).unwrap_or_default();
            let album_ids_str: String = row.get(35)?;
            let tag_ids_str: String = row.get(36)?;

            Ok(PhotoRecord {
                id: row.get(0)?,
                folder_id: row.get(1)?,
                path: row.get(2)?,
                file_name: row.get(3)?,
                file_ext: row.get(4)?,
                file_size: row.get(5)?,
                mtime_sec: row.get(6)?,
                thumb_key: row.get(7)?,
                width: row.get(8)?,
                height: row.get(9)?,
                orientation: row.get(10)?,
                aspect_ratio: row.get(11)?,
                taken_at: row.get(12)?,
                taken_at_source: row.get(13)?,
                camera_make: row.get(14)?,
                camera_model: row.get(15)?,
                lens_model: row.get(16)?,
                iso: row.get(17)?,
                focal_length: row.get(18)?,
                f_number: row.get(19)?,
                exposure_time: row.get(20)?,
                dominant_hex: row.get(21)?,
                palette,
                dominant_hue: row.get(23)?,
                color_family: row.get(24)?,
                warmth: row.get(25)?,
                brightness: row.get(26)?,
                saturation: row.get(27)?,
                sharpness: row.get(28)?,
                busyness: row.get(29)?,
                focal_x: row.get(30)?,
                focal_y: row.get(31)?,
                phash: row.get(37)?,
                event_id: row.get(32)?,
                is_hidden: row.get::<_, i32>(33)? != 0,
                rating: row.get(34)?,
                album_ids: parse_csv_ids(&album_ids_str),
                tag_ids: parse_csv_ids(&tag_ids_str),
            })
        })?;

        let mut results = Vec::new();
        for r in rows {
            results.push(r?);
        }
        Ok(results)
    }

    pub fn get_summary(&self) -> AppResult<LibrarySummary> {
        let conn = self.conn.lock().map_err(|e| AppError::Message(e.to_string()))?;

        let total_photos: i64 =
            conn.query_row("SELECT COUNT(*) FROM photos WHERE is_hidden = 0", [], |r| r.get(0))?;
        let hidden_photos: i64 =
            conn.query_row("SELECT COUNT(*) FROM photos WHERE is_hidden = 1", [], |r| r.get(0))?;
        let unassigned_photos: i64 = conn.query_row(
            "SELECT COUNT(*) FROM photos p WHERE p.is_hidden = 0 AND NOT EXISTS (SELECT 1 FROM album_photos ap WHERE ap.photo_id = p.id)",
            [],
            |r| r.get(0),
        )?;

        let mut orientations = Vec::new();
        {
            let mut stmt = conn.prepare(
                "SELECT orientation, COUNT(*) FROM photos WHERE is_hidden = 0 GROUP BY orientation",
            )?;
            let rows = stmt.query_map([], |r| {
                Ok(FacetCount {
                    key: r.get(0)?,
                    count: r.get(1)?,
                })
            })?;
            for r in rows {
                orientations.push(r?);
            }
        }

        let mut color_families = Vec::new();
        {
            let mut stmt = conn.prepare(
                "SELECT color_family, COUNT(*) FROM photos WHERE is_hidden = 0 GROUP BY color_family",
            )?;
            let rows = stmt.query_map([], |r| {
                Ok(FacetCount {
                    key: r.get(0)?,
                    count: r.get(1)?,
                })
            })?;
            for r in rows {
                color_families.push(r?);
            }
        }

        let mut folders = Vec::new();
        {
            let mut stmt = conn.prepare(
                "SELECT f.id, f.path, f.added_at, f.last_scanned_at,
                        (SELECT COUNT(*) FROM photos p WHERE p.folder_id = f.id AND p.is_hidden = 0)
                 FROM library_folders f ORDER BY f.added_at DESC",
            )?;
            let rows = stmt.query_map([], |r| {
                Ok(LibraryFolder {
                    id: r.get(0)?,
                    path: r.get(1)?,
                    added_at: r.get(2)?,
                    last_scanned_at: r.get(3)?,
                    photo_count: r.get(4)?,
                })
            })?;
            for r in rows {
                folders.push(r?);
            }
        }

        let mut albums = Vec::new();
        {
            let mut stmt = conn.prepare(
                "SELECT a.id, a.name, a.description, a.accent_color,
                        a.page_width_mm, a.page_height_mm, a.margin_mm, a.gutter_mm,
                        a.default_sizing_mode, a.default_print_short_mm, a.default_print_long_mm,
                        a.target_photo_count, a.created_at, a.updated_at,
                        (SELECT COUNT(*) FROM album_photos ap JOIN photos p ON p.id = ap.photo_id WHERE ap.album_id = a.id AND p.is_hidden = 0),
                        (SELECT COUNT(DISTINCT si.photo_id) FROM spread_items si JOIN spreads s ON s.id = si.spread_id JOIN photos p ON p.id = si.photo_id WHERE s.album_id = a.id AND p.is_hidden = 0)
                 FROM albums a ORDER BY a.created_at ASC, a.id ASC",
            )?;
            let rows = stmt.query_map([], |r| {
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
            })?;
            for r in rows {
                albums.push(r?);
            }
        }

        let mut events = Vec::new();
        {
            let mut stmt = conn.prepare(
                "SELECT e.id, e.title, e.custom_title, e.start_ts, e.end_ts,
                        (SELECT COUNT(*) FROM photos p WHERE p.event_id = e.id AND p.is_hidden = 0) AS cnt
                 FROM events e
                 WHERE cnt > 0
                 ORDER BY e.start_ts DESC",
            )?;
            let rows = stmt.query_map([], |r| {
                Ok(EventRecord {
                    id: r.get(0)?,
                    title: r.get(1)?,
                    custom_title: r.get::<_, i32>(2)? != 0,
                    start_ts: r.get(3)?,
                    end_ts: r.get(4)?,
                    photo_count: r.get(5)?,
                })
            })?;
            for r in rows {
                events.push(r?);
            }
        }

        let mut tags = Vec::new();
        {
            let mut stmt = conn.prepare(
                "SELECT t.id, t.name, t.color,
                        (SELECT COUNT(*) FROM photo_tags pt JOIN photos p ON p.id = pt.photo_id WHERE pt.tag_id = t.id AND p.is_hidden = 0)
                 FROM tags t ORDER BY t.name ASC",
            )?;
            let rows = stmt.query_map([], |r| {
                Ok(TagRecord {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    color: r.get(2)?,
                    photo_count: r.get(3)?,
                })
            })?;
            for r in rows {
                tags.push(r?);
            }
        }

        Ok(LibrarySummary {
            total_photos,
            hidden_photos,
            unassigned_photos,
            orientations,
            color_families,
            folders,
            albums,
            events,
            tags,
        })
    }

    /// Atomically exports a clean, self-contained SQLite backup of this database
    /// (including all uncheckpointed WAL transactions) to `dest` via `VACUUM INTO`.
    pub fn export_to(&self, dest: &Path) -> AppResult<u64> {
        if let Some(parent) = dest.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent)?;
            }
        }
        // SQLite's VACUUM INTO requires the destination file not to exist yet.
        if dest.exists() {
            std::fs::remove_file(dest)?;
        }
        let dest_str = dest
            .to_str()
            .ok_or_else(|| AppError::Message("Destination path is not valid UTF-8".into()))?;
        let conn = self
            .conn
            .lock()
            .map_err(|e| AppError::Message(e.to_string()))?;
        conn.execute("VACUUM INTO ?1", params![dest_str])?;
        drop(conn);
        let size = std::fs::metadata(dest)?.len();
        Ok(size)
    }
}

fn parse_csv_ids(s: &str) -> Vec<i64> {
    if s.is_empty() {
        return Vec::new();
    }
    s.split(',')
        .filter_map(|part| part.trim().parse::<i64>().ok())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn export_to_creates_standalone_sqlite_backup_from_wal_db() {
        let tmp = std::env::temp_dir().join(format!(
            "pho_db_export_test_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();

        let src_path = tmp.join("source.db");
        let dst_path = tmp.join("backup.db");

        let db = Db::open(&src_path).expect("open source db");
        {
            let conn = db.conn.lock().unwrap();
            conn.execute(
                "INSERT INTO albums (name, created_at, updated_at) VALUES (?1, 100, 100)",
                params!["Summer Trip"],
            )
            .unwrap();
        }

        let size = db.export_to(&dst_path).expect("export db");
        assert!(size > 0);
        assert!(dst_path.exists());

        // Open the exported file independently and verify the row exists
        let backup = Db::open(&dst_path).expect("open backup db");
        let summary = backup.get_summary().expect("read backup summary");
        assert_eq!(summary.albums.len(), 1);
        assert_eq!(summary.albums[0].name, "Summer Trip");

        // Overwriting an existing backup file should also succeed
        let size2 = db.export_to(&dst_path).expect("re-export db");
        assert!(size2 > 0);

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
