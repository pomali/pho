use crate::db::Db;
use crate::indexer::{decode_for_thumbnail, save_jpeg};
use std::path::PathBuf;
use std::sync::Arc;
use tauri::http::{Response, StatusCode};

const PREVIEW_MAX_DIM: u32 = 1600;
const PREVIEW_JPEG_QUALITY: u8 = 88;

/// Handles `phomedia://localhost/thumb/<thumb_key>` and `phomedia://localhost/preview/<photo_id>`
/// directly from disk without pushing image bytes through JSON IPC.
pub fn handle_media_request(
    uri_path: &str,
    thumbs_dir: &PathBuf,
    previews_dir: &PathBuf,
    db: &Arc<Db>,
) -> Response<Vec<u8>> {
    handle_media_request_inner(uri_path, thumbs_dir, previews_dir, db, true)
}

/// Same as `handle_media_request`, but strictly read-only on disk (never writes
/// new preview cache files—encodes uncached previews directly in memory).
pub fn handle_media_request_readonly(
    uri_path: &str,
    thumbs_dir: &PathBuf,
    previews_dir: &PathBuf,
    db: &Arc<Db>,
) -> Response<Vec<u8>> {
    handle_media_request_inner(uri_path, thumbs_dir, previews_dir, db, false)
}

fn handle_media_request_inner(
    uri_path: &str,
    thumbs_dir: &PathBuf,
    previews_dir: &PathBuf,
    db: &Arc<Db>,
    allow_disk_cache: bool,
) -> Response<Vec<u8>> {
    let trimmed = uri_path.trim_start_matches('/');
    let mut parts = trimmed.splitn(2, '/');
    let kind = parts.next().unwrap_or("");
    let id = parts.next().unwrap_or("");

    match kind {
        "thumb" => {
            if !is_safe_hex_key(id) {
                return empty_response(StatusCode::BAD_REQUEST);
            }
            let file_path = thumbs_dir.join(format!("{}.jpg", id));
            serve_jpeg_file(&file_path)
        }
        "preview" => {
            let Ok(photo_id) = id.parse::<i64>() else {
                return empty_response(StatusCode::BAD_REQUEST);
            };
            let Ok(Some((orig_path, thumb_key))) = db.get_photo_path(photo_id) else {
                return empty_response(StatusCode::NOT_FOUND);
            };
            let preview_path = previews_dir.join(format!("{}.jpg", thumb_key));
            if preview_path.exists() {
                return serve_jpeg_file(&preview_path);
            }
            if let Ok((img, _, _)) =
                decode_for_thumbnail(std::path::Path::new(&orig_path), 1, PREVIEW_MAX_DIM)
            {
                if allow_disk_cache {
                    let _ = std::fs::create_dir_all(previews_dir);
                    if save_jpeg(&img, &preview_path, PREVIEW_JPEG_QUALITY).is_ok() {
                        return serve_jpeg_file(&preview_path);
                    }
                }
                let rgb = img.to_rgb8();
                let mut buf = Vec::new();
                let mut enc =
                    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut buf, PREVIEW_JPEG_QUALITY);
                if enc.encode_image(&rgb).is_ok() {
                    return jpeg_bytes_response(buf);
                }
            }
            // Fall back to thumbnail if original is temporarily offline
            let fallback = thumbs_dir.join(format!("{}.jpg", thumb_key));
            serve_jpeg_file(&fallback)
        }
        _ => empty_response(StatusCode::NOT_FOUND),
    }
}

fn is_safe_hex_key(key: &str) -> bool {
    !key.is_empty() && key.len() <= 64 && key.chars().all(|c| c.is_ascii_hexdigit())
}

fn jpeg_bytes_response(bytes: Vec<u8>) -> Response<Vec<u8>> {
    Response::builder()
        .status(StatusCode::OK)
        .header("Content-Type", "image/jpeg")
        .header("Cache-Control", "public, max-age=31536000, immutable")
        .header("Access-Control-Allow-Origin", "*")
        .body(bytes)
        .unwrap_or_else(|_| empty_response(StatusCode::INTERNAL_SERVER_ERROR))
}

fn serve_jpeg_file(path: &PathBuf) -> Response<Vec<u8>> {
    match std::fs::read(path) {
        Ok(bytes) => jpeg_bytes_response(bytes),
        Err(_) => empty_response(StatusCode::NOT_FOUND),
    }
}

fn empty_response(status: StatusCode) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .body(Vec::new())
        .unwrap()
}
