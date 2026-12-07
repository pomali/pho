use crate::analysis::analyze_image;
use crate::db::Db;
use crate::error::{AppError, AppResult};
use chrono::{DateTime, Datelike, NaiveDateTime, Utc};
use exif::{In, Reader, Tag, Value};
use image::codecs::jpeg::JpegEncoder;
use image::DynamicImage;
use rayon::prelude::*;
use rusqlite::params;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::BufReader;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};
use walkdir::WalkDir;

const THUMB_MAX_DIM: u32 = 560;
const THUMB_JPEG_QUALITY: u8 = 84;

#[derive(Debug, Clone, Serialize)]
pub struct ScanProgress {
    pub folder_id: i64,
    pub phase: String,
    pub scanned: usize,
    pub total: usize,
    pub skipped: usize,
    pub indexed: usize,
    pub errors: usize,
}

#[derive(Debug, Default)]
struct ExifInfo {
    taken_at: Option<i64>,
    orientation: u32,
    camera_make: Option<String>,
    camera_model: Option<String>,
    lens_model: Option<String>,
    iso: Option<i32>,
    focal_length: Option<f64>,
    f_number: Option<f64>,
    exposure_time: Option<String>,
}

struct DiscoveredFile {
    path: PathBuf,
    path_str: String,
    file_name: String,
    file_ext: String,
    file_size: i64,
    mtime_sec: i64,
    thumb_key: String,
}

struct IndexedPhoto {
    file: DiscoveredFile,
    width: i32,
    height: i32,
    orientation: String,
    aspect_ratio: f64,
    taken_at: i64,
    taken_at_source: String,
    exif: ExifInfo,
    dominant_hex: String,
    palette_json: String,
    dominant_hue: f64,
    color_family: String,
    warmth: f64,
    brightness: f64,
    saturation: f64,
    sharpness: f64,
    busyness: f64,
    focal_x: f64,
    focal_y: f64,
    phash: String,
}

pub fn is_supported_ext(ext: &str) -> bool {
    matches!(
        ext,
        "jpg" | "jpeg" | "png" | "webp" | "heic" | "heif" | "hif"
    )
}

fn normalize_folder_tag(raw: &str) -> Option<String> {
    let trimmed = raw
        .trim()
        .trim_start_matches(|c: char| c.is_ascii_digit() || c == '_' || c == '-' || c == ' ')
        .trim();
    if trimmed.len() < 2 || trimmed.len() > 36 {
        return None;
    }
    let lower = trimmed.to_lowercase();
    if matches!(
        lower.as_str(),
        "dcim" | "100apple" | "100fuji" | "100canon" | "100ncdsc" | "jpg" | "jpeg" | "raw" | "photos" | "images" | "exports" | "export"
    ) {
        return None;
    }
    if lower.chars().all(|c| c.is_ascii_digit() || c == '-' || c == '_') {
        return None;
    }
    Some(lower.replace('_', " "))
}

pub fn scan_folder(
    app: &AppHandle,
    db: &Db,
    thumbs_dir: &Path,
    folder_id: i64,
    folder_path: &Path,
) -> AppResult<ScanProgress> {
    std::fs::create_dir_all(thumbs_dir)?;

    let emit_progress = |p: &ScanProgress| {
        let _ = app.emit("scan-progress", p);
    };

    emit_progress(&ScanProgress {
        folder_id,
        phase: "discovering".into(),
        scanned: 0,
        total: 0,
        skipped: 0,
        indexed: 0,
        errors: 0,
    });

    // 1. Discover supported image files non-destructively
    let mut discovered = Vec::new();
    let mut seen_paths = HashSet::new();

    for entry in WalkDir::new(folder_path)
        .follow_links(false)
        .into_iter()
        .filter_entry(|e| {
            // Skip hidden directories and AppleDouble dotfiles (._*)
            if e.depth() == 0 {
                return true;
            }
            let name = e.file_name().to_string_lossy();
            !name.starts_with('.')
        })
    {
        let Ok(entry) = entry else { continue };
        if !entry.file_type().is_file() {
            continue;
        }
        let path = entry.path();
        let Some(ext_os) = path.extension() else {
            continue;
        };
        let file_ext = ext_os.to_string_lossy().to_lowercase();
        if !is_supported_ext(&file_ext) {
            continue;
        }

        let Ok(meta) = entry.metadata() else { continue };
        let file_size = meta.len() as i64;
        let mtime_sec = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0);

        let path_str = path.to_string_lossy().to_string();
        let file_name = path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default();

        let hash_input = format!("{}|{}|{}", path_str, mtime_sec, file_size);
        let thumb_key = blake3::hash(hash_input.as_bytes()).to_hex()[..24].to_string();

        seen_paths.insert(path_str.clone());
        discovered.push(DiscoveredFile {
            path: path.to_path_buf(),
            path_str,
            file_name,
            file_ext,
            file_size,
            mtime_sec,
            thumb_key,
        });
    }

    let total = discovered.len();

    // 2. Load existing records for this folder to enable near-instant incremental rescans
    let existing: HashMap<String, (i64, i64, String)> = {
        let conn = db.conn.lock().map_err(|e| AppError::Message(e.to_string()))?;
        let mut stmt =
            conn.prepare("SELECT path, mtime_sec, file_size, thumb_key FROM photos WHERE folder_id = ?1")?;
        let rows = stmt.query_map(params![folder_id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                (r.get::<_, i64>(1)?, r.get::<_, i64>(2)?, r.get::<_, String>(3)?),
            ))
        })?;
        let mut map = HashMap::new();
        for r in rows {
            let (p, v) = r?;
            map.insert(p, v);
        }
        map
    };

    // Remove deleted files from index (strictly index-only cleanup)
    let stale_paths: Vec<String> = existing
        .keys()
        .filter(|p| !seen_paths.contains(*p))
        .cloned()
        .collect();
    if !stale_paths.is_empty() {
        let mut conn = db.conn.lock().map_err(|e| AppError::Message(e.to_string()))?;
        let tx = conn.transaction()?;
        {
            let mut del = tx.prepare("DELETE FROM photos WHERE path = ?1")?;
            for p in &stale_paths {
                del.execute(params![p])?;
            }
        }
        tx.commit()?;
    }

    // Partition into skipped vs to-index
    let mut to_process = Vec::new();
    let mut skipped_count = 0usize;

    for file in discovered {
        if let Some((old_mtime, old_size, old_key)) = existing.get(&file.path_str) {
            let thumb_path = thumbs_dir.join(format!("{}.jpg", old_key));
            if *old_mtime == file.mtime_sec
                && *old_size == file.file_size
                && thumb_path.exists()
            {
                skipped_count += 1;
                continue;
            }
        }
        to_process.push(file);
    }

    emit_progress(&ScanProgress {
        folder_id,
        phase: "indexing".into(),
        scanned: skipped_count,
        total,
        skipped: skipped_count,
        indexed: 0,
        errors: 0,
    });

    // 3. Process new/changed photos in parallel across CPU cores
    let scanned_atomic = Arc::new(AtomicUsize::new(skipped_count));
    let indexed_atomic = Arc::new(AtomicUsize::new(0));
    let errors_atomic = Arc::new(AtomicUsize::new(0));

    let results: Vec<Option<IndexedPhoto>> = to_process
        .into_par_iter()
        .map(|file| {
            let res = process_single_file(file, thumbs_dir);
            let done = scanned_atomic.fetch_add(1, Ordering::Relaxed) + 1;
            let out = match res {
                Ok(photo) => {
                    indexed_atomic.fetch_add(1, Ordering::Relaxed);
                    Some(photo)
                }
                Err(_) => {
                    errors_atomic.fetch_add(1, Ordering::Relaxed);
                    None
                }
            };

            // Throttle UI progress updates
            if done % 12 == 0 || done == total {
                let _ = app.emit(
                    "scan-progress",
                    ScanProgress {
                        folder_id,
                        phase: "indexing".into(),
                        scanned: done,
                        total,
                        skipped: skipped_count,
                        indexed: indexed_atomic.load(Ordering::Relaxed),
                        errors: errors_atomic.load(Ordering::Relaxed),
                    },
                );
            }
            out
        })
        .collect();

    // 4. Bulk upsert indexed photos in a single SQLite transaction
    let now_ts = now_unix();
    let indexed_photos: Vec<IndexedPhoto> = results.into_iter().flatten().collect();
    if !indexed_photos.is_empty() {
        let mut conn = db.conn.lock().map_err(|e| AppError::Message(e.to_string()))?;
        let tx = conn.transaction()?;
        {
            let mut stmt = tx.prepare(
                "INSERT INTO photos (
                    folder_id, path, file_name, file_ext, file_size, mtime_sec, thumb_key,
                    width, height, orientation, aspect_ratio, taken_at, taken_at_source,
                    camera_make, camera_model, lens_model, iso, focal_length, f_number, exposure_time,
                    dominant_hex, palette_json, dominant_hue, color_family,
                    warmth, brightness, saturation, sharpness, busyness, focal_x, focal_y,
                    phash, indexed_at
                ) VALUES (
                    ?1, ?2, ?3, ?4, ?5, ?6, ?7,
                    ?8, ?9, ?10, ?11, ?12, ?13,
                    ?14, ?15, ?16, ?17, ?18, ?19, ?20,
                    ?21, ?22, ?23, ?24,
                    ?25, ?26, ?27, ?28, ?29, ?30, ?31,
                    ?32, ?33
                )
                ON CONFLICT(path) DO UPDATE SET
                    folder_id = excluded.folder_id,
                    file_name = excluded.file_name,
                    file_ext = excluded.file_ext,
                    file_size = excluded.file_size,
                    mtime_sec = excluded.mtime_sec,
                    thumb_key = excluded.thumb_key,
                    width = excluded.width,
                    height = excluded.height,
                    orientation = excluded.orientation,
                    aspect_ratio = excluded.aspect_ratio,
                    taken_at = excluded.taken_at,
                    taken_at_source = excluded.taken_at_source,
                    camera_make = excluded.camera_make,
                    camera_model = excluded.camera_model,
                    lens_model = excluded.lens_model,
                    iso = excluded.iso,
                    focal_length = excluded.focal_length,
                    f_number = excluded.f_number,
                    exposure_time = excluded.exposure_time,
                    dominant_hex = excluded.dominant_hex,
                    palette_json = excluded.palette_json,
                    dominant_hue = excluded.dominant_hue,
                    color_family = excluded.color_family,
                    warmth = excluded.warmth,
                    brightness = excluded.brightness,
                    saturation = excluded.saturation,
                    sharpness = excluded.sharpness,
                    busyness = excluded.busyness,
                    focal_x = excluded.focal_x,
                    focal_y = excluded.focal_y,
                    phash = excluded.phash,
                    indexed_at = excluded.indexed_at",
            )?;

            for p in &indexed_photos {
                stmt.execute(params![
                    folder_id,
                    p.file.path_str,
                    p.file.file_name,
                    p.file.file_ext,
                    p.file.file_size,
                    p.file.mtime_sec,
                    p.file.thumb_key,
                    p.width,
                    p.height,
                    p.orientation,
                    p.aspect_ratio,
                    p.taken_at,
                    p.taken_at_source,
                    p.exif.camera_make,
                    p.exif.camera_model,
                    p.exif.lens_model,
                    p.exif.iso,
                    p.exif.focal_length,
                    p.exif.f_number,
                    p.exif.exposure_time,
                    p.dominant_hex,
                    p.palette_json,
                    p.dominant_hue,
                    p.color_family,
                    p.warmth,
                    p.brightness,
                    p.saturation,
                    p.sharpness,
                    p.busyness,
                    p.focal_x,
                    p.focal_y,
                    p.phash,
                    now_ts,
                ])?;
            }
        }

        // Auto-derive theme tags from relative subfolder names (e.g. /2026/07_Alps/ -> "alps")
        {
            let mut insert_tag = tx.prepare(
                "INSERT OR IGNORE INTO tags (name, color) VALUES (?1, '#6b7280')",
            )?;
            let mut find_tag = tx.prepare("SELECT id FROM tags WHERE LOWER(name) = LOWER(?1)")?;
            let mut find_photo = tx.prepare("SELECT id FROM photos WHERE path = ?1")?;
            let mut link_tag = tx.prepare(
                "INSERT OR IGNORE INTO photo_tags (photo_id, tag_id) VALUES (?1, ?2)",
            )?;

            for p in &indexed_photos {
                if let Ok(rel) = p.file.path.strip_prefix(folder_path) {
                    if let Some(parent) = rel.parent() {
                        let photo_id: Option<i64> = find_photo
                            .query_row(params![p.file.path_str], |r| r.get(0))
                            .ok();
                        let Some(pid) = photo_id else { continue };
                        for comp in parent.components() {
                            let raw = comp.as_os_str().to_string_lossy();
                            if let Some(tag_name) = normalize_folder_tag(&raw) {
                                let _ = insert_tag.execute(params![tag_name]);
                                if let Ok(tid) = find_tag.query_row(params![tag_name], |r| r.get::<_, i64>(0)) {
                                    let _ = link_tag.execute(params![pid, tid]);
                                }
                            }
                        }
                    }
                }
            }
        }
        tx.commit()?;
    }

    // Update folder last_scanned_at
    {
        let conn = db.conn.lock().map_err(|e| AppError::Message(e.to_string()))?;
        conn.execute(
            "UPDATE library_folders SET last_scanned_at = ?1 WHERE id = ?2",
            params![now_ts, folder_id],
        )?;
    }

    // 5. Re-cluster time-gap events
    emit_progress(&ScanProgress {
        folder_id,
        phase: "clustering".into(),
        scanned: total,
        total,
        skipped: skipped_count,
        indexed: indexed_atomic.load(Ordering::Relaxed),
        errors: errors_atomic.load(Ordering::Relaxed),
    });
    recluster_events(db, 6.0)?;

    let final_progress = ScanProgress {
        folder_id,
        phase: "done".into(),
        scanned: total,
        total,
        skipped: skipped_count,
        indexed: indexed_atomic.load(Ordering::Relaxed),
        errors: errors_atomic.load(Ordering::Relaxed),
    };
    emit_progress(&final_progress);

    Ok(final_progress)
}

fn process_single_file(file: DiscoveredFile, thumbs_dir: &Path) -> AppResult<IndexedPhoto> {
    let exif = read_exif(&file.path);

    // Decode thumbnail + original oriented dimensions
    let (thumb_img, orig_w, orig_h) = decode_for_thumbnail(&file.path, exif.orientation, THUMB_MAX_DIM)?;

    // Save JPEG thumbnail to disk cache
    let thumb_path = thumbs_dir.join(format!("{}.jpg", file.thumb_key));
    save_jpeg(&thumb_img, &thumb_path, THUMB_JPEG_QUALITY)?;

    // Run lightweight classical image analysis on the thumbnail
    let analysis = analyze_image(&thumb_img);

    let width = orig_w.max(1) as i32;
    let height = orig_h.max(1) as i32;
    let aspect_ratio = width as f64 / height as f64;
    let orientation = if (aspect_ratio - 1.0).abs() <= 0.08 {
        "square"
    } else if width > height {
        "landscape"
    } else {
        "portrait"
    }
    .to_string();

    let (taken_at, taken_at_source) = match exif.taken_at {
        Some(ts) => (ts, "exif".to_string()),
        None => (file.mtime_sec, "mtime".to_string()),
    };

    let palette_json = serde_json::to_string(&analysis.palette).unwrap_or_else(|_| "[]".into());

    Ok(IndexedPhoto {
        file,
        width,
        height,
        orientation,
        aspect_ratio,
        taken_at,
        taken_at_source,
        exif,
        dominant_hex: analysis.dominant_hex,
        palette_json,
        dominant_hue: analysis.dominant_hue,
        color_family: analysis.color_family,
        warmth: analysis.warmth,
        brightness: analysis.brightness,
        saturation: analysis.saturation,
        sharpness: analysis.sharpness,
        busyness: analysis.busyness,
        focal_x: analysis.focal_x,
        focal_y: analysis.focal_y,
        phash: analysis.phash,
    })
}

pub fn decode_for_thumbnail(
    path: &Path,
    exif_orientation: u32,
    max_dim: u32,
) -> AppResult<(DynamicImage, u32, u32)> {
    // On macOS, Apple ImageIO natively and rapidly decodes JPEG, PNG, WebP, HEIC, HEIF,
    // and 10-bit Fujifilm .HIF with automatic EXIF orientation and sRGB color conversion.
    #[cfg(target_os = "macos")]
    {
        if let Ok(decoded) = crate::heif_macos::decode_thumbnail_and_dims(path, max_dim) {
            return Ok((decoded.image, decoded.orig_width, decoded.orig_height));
        }
    }

    // Fallback (and non-macOS path) using pure-Rust `image` crate
    let img = image::open(path)?;
    let oriented = apply_exif_orientation(img, exif_orientation);
    let orig_w = oriented.width();
    let orig_h = oriented.height();
    let thumb = if orig_w > max_dim || orig_h > max_dim {
        oriented.thumbnail(max_dim, max_dim)
    } else {
        oriented
    };
    Ok((thumb, orig_w, orig_h))
}

fn apply_exif_orientation(img: DynamicImage, orientation: u32) -> DynamicImage {
    match orientation {
        2 => img.fliph(),
        3 => img.rotate180(),
        4 => img.flipv(),
        5 => img.rotate90().fliph(),
        6 => img.rotate90(),
        7 => img.rotate270().fliph(),
        8 => img.rotate270(),
        _ => img,
    }
}

pub fn save_jpeg(img: &DynamicImage, dest: &Path, quality: u8) -> AppResult<()> {
    let rgb = img.to_rgb8();
    let mut out = File::create(dest)?;
    let mut encoder = JpegEncoder::new_with_quality(&mut out, quality);
    encoder.encode_image(&rgb)?;
    Ok(())
}

fn read_exif(path: &Path) -> ExifInfo {
    let mut info = ExifInfo {
        orientation: 1,
        ..Default::default()
    };

    let Ok(file) = File::open(path) else {
        return info;
    };
    let mut reader = BufReader::new(file);
    let Ok(exif) = Reader::new().read_from_container(&mut reader) else {
        return info;
    };

    if let Some(field) = exif.get_field(Tag::Orientation, In::PRIMARY) {
        if let Some(v) = field.value.get_uint(0) {
            info.orientation = v;
        }
    }

    for tag in [Tag::DateTimeOriginal, Tag::DateTimeDigitized, Tag::DateTime] {
        if let Some(field) = exif.get_field(tag, In::PRIMARY) {
            let s = field.display_value().to_string();
            let cleaned = s.trim_matches('"').trim();
            if let Some(ts) = parse_exif_datetime(cleaned) {
                info.taken_at = Some(ts);
                break;
            }
        }
    }

    if let Some(field) = exif.get_field(Tag::Make, In::PRIMARY) {
        if let Some(s) = extract_exif_text(field) {
            info.camera_make = Some(s);
        }
    }
    if let Some(field) = exif.get_field(Tag::Model, In::PRIMARY) {
        if let Some(s) = extract_exif_text(field) {
            info.camera_model = Some(s);
        }
    }
    if let Some(field) = exif.get_field(Tag::LensModel, In::PRIMARY) {
        if let Some(s) = extract_exif_text(field) {
            info.lens_model = Some(s);
        }
    }
    if let Some(field) = exif.get_field(Tag::PhotographicSensitivity, In::PRIMARY) {
        if let Some(v) = field.value.get_uint(0) {
            info.iso = Some(v as i32);
        }
    }
    if let Some(field) = exif.get_field(Tag::FocalLength, In::PRIMARY) {
        if let Value::Rational(ref v) = field.value {
            if let Some(r) = v.first() {
                if r.denom != 0 {
                    info.focal_length = Some((r.num as f64 / r.denom as f64 * 10.0).round() / 10.0);
                }
            }
        }
    }
    if let Some(field) = exif.get_field(Tag::FNumber, In::PRIMARY) {
        if let Value::Rational(ref v) = field.value {
            if let Some(r) = v.first() {
                if r.denom != 0 {
                    info.f_number = Some((r.num as f64 / r.denom as f64 * 10.0).round() / 10.0);
                }
            }
        }
    }
    if let Some(field) = exif.get_field(Tag::ExposureTime, In::PRIMARY) {
        let s = clean_exif_str(&field.display_value().to_string());
        if !s.is_empty() {
            info.exposure_time = Some(s);
        }
    }

    info
}

fn extract_exif_text(field: &exif::Field) -> Option<String> {
    if let Value::Ascii(ref vecs) = field.value {
        let parts: Vec<String> = vecs
            .iter()
            .filter_map(|bytes| {
                let s = String::from_utf8_lossy(bytes)
                    .trim_matches(|c: char| c == '\0' || c.is_whitespace())
                    .to_string();
                if s.is_empty() {
                    None
                } else {
                    Some(s)
                }
            })
            .collect();
        if parts.is_empty() {
            return None;
        }
        return Some(parts.join(" "));
    }
    let cleaned = clean_exif_str(&field.display_value().to_string());
    if cleaned.is_empty() {
        None
    } else {
        Some(cleaned)
    }
}

pub fn clean_exif_str(s: &str) -> String {
    let parts: Vec<&str> = s
        .split(',')
        .map(|p| p.trim().trim_matches('"').trim_matches('\0').trim())
        .filter(|p| !p.is_empty())
        .collect();
    parts.join(" ")
}

fn parse_exif_datetime(s: &str) -> Option<i64> {
    // Handles "YYYY-MM-DD HH:MM:SS" or "YYYY:MM:DD HH:MM:SS"
    let normalized = s.replace(':', "-");
    // Only first two colons are date separators; rebuild properly
    let parts: Vec<&str> = s.split_whitespace().collect();
    if parts.len() >= 2 {
        let date_part = parts[0].replace(':', "-");
        let time_part = parts[1];
        let combined = format!("{} {}", date_part, time_part);
        if let Ok(ndt) = NaiveDateTime::parse_from_str(&combined, "%Y-%m-%d %H:%M:%S") {
            return Some(ndt.and_utc().timestamp());
        }
    }
    let _ = normalized;
    None
}

/// Group all photos into chronological events separated by `gap_hours`.
/// Preserves user-customized event titles when their time ranges overlap.
pub fn recluster_events(db: &Db, gap_hours: f64) -> AppResult<()> {
    let gap_secs = (gap_hours.max(1.0) * 3600.0) as i64;
    let mut conn = db.conn.lock().map_err(|e| AppError::Message(e.to_string()))?;

    // Preserve any user-renamed events
    let custom_events: Vec<(String, i64, i64)> = {
        let mut stmt =
            conn.prepare("SELECT title, start_ts, end_ts FROM events WHERE custom_title = 1")?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
        let mut list = Vec::new();
        for r in rows {
            list.push(r?);
        }
        list
    };

    // Fetch all photos ordered by taken_at
    let photos: Vec<(i64, i64)> = {
        let mut stmt = conn.prepare("SELECT id, taken_at FROM photos ORDER BY taken_at ASC, id ASC")?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
        let mut list = Vec::new();
        for r in rows {
            list.push(r?);
        }
        list
    };

    let tx = conn.transaction()?;
    tx.execute("UPDATE photos SET event_id = NULL", [])?;
    tx.execute("DELETE FROM events", [])?;

    if photos.is_empty() {
        tx.commit()?;
        return Ok(());
    }

    // Build clusters
    let mut clusters: Vec<(i64, i64, Vec<i64>)> = Vec::new();
    for (photo_id, ts) in photos {
        if let Some(last) = clusters.last_mut() {
            if ts - last.1 <= gap_secs {
                last.1 = ts;
                last.2.push(photo_id);
                continue;
            }
        }
        clusters.push((ts, ts, vec![photo_id]));
    }

    {
        let mut ins_event = tx.prepare(
            "INSERT INTO events (title, custom_title, start_ts, end_ts, photo_count) VALUES (?1, ?2, ?3, ?4, ?5)",
        )?;
        let mut upd_photo = tx.prepare("UPDATE photos SET event_id = ?1 WHERE id = ?2")?;

        for (start_ts, end_ts, ids) in clusters {
            // Check if a previously custom-named event overlaps this cluster
            let matched_custom = custom_events
                .iter()
                .find(|(_, cs, ce)| *cs <= end_ts && *ce >= start_ts);

            let (title, is_custom) = match matched_custom {
                Some((t, _, _)) => (t.clone(), 1),
                None => (format_event_title(start_ts, end_ts), 0),
            };

            ins_event.execute(params![title, is_custom, start_ts, end_ts, ids.len() as i64])?;
            let event_id = tx.last_insert_rowid();
            for pid in ids {
                upd_photo.execute(params![event_id, pid])?;
            }
        }
    }

    tx.commit()?;
    Ok(())
}

fn format_event_title(start_ts: i64, end_ts: i64) -> String {
    let start = DateTime::<Utc>::from_timestamp(start_ts, 0)
        .unwrap_or_else(|| DateTime::<Utc>::from_timestamp(0, 0).unwrap());
    let end = DateTime::<Utc>::from_timestamp(end_ts, 0)
        .unwrap_or_else(|| DateTime::<Utc>::from_timestamp(0, 0).unwrap());

    if start.year() == end.year() && start.month() == end.month() && start.day() == end.day() {
        start.format("%b %-d, %Y").to_string()
    } else if start.year() == end.year() && start.month() == end.month() {
        format!("{} – {}, {}", start.format("%b %-d"), end.day(), end.year())
    } else if start.year() == end.year() {
        format!(
            "{} – {}, {}",
            start.format("%b %-d"),
            end.format("%b %-d"),
            end.year()
        )
    } else {
        format!(
            "{} – {}",
            start.format("%b %-d, %Y"),
            end.format("%b %-d, %Y")
        )
    }
}

pub fn now_unix() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}
