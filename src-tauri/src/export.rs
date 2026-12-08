use crate::db::{AlbumRecord, Db};
use crate::error::{AppError, AppResult};
use crate::layout::{load_album, load_album_spreads, SpreadItemRecord, SpreadRecord};
use image::codecs::jpeg::JpegEncoder;
use image::imageops::FilterType;
use image::{DynamicImage, GenericImageView};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::Write;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter};

#[derive(Debug, Clone, Deserialize)]
pub struct ExportOptions {
    pub album_id: i64,
    pub output_dir: String,
    pub export_jpegs: bool,
    #[serde(default)]
    pub copy_originals: bool,
    pub group_jpegs_by_size: bool,
    pub export_pdf: bool,
    pub pdf_mode: String, // "guide" | "print"
    pub dpi: u32,
    pub jpeg_quality: u8,
}

#[derive(Debug, Clone, Deserialize)]
pub struct BatchExportOptions {
    pub output_dir: String,
    pub export_jpegs: bool,
    #[serde(default)]
    pub copy_originals: bool,
    pub group_jpegs_by_size: bool,
    pub export_pdf: bool,
    pub pdf_mode: String, // "guide" | "print"
    pub dpi: u32,
    pub jpeg_quality: u8,
}

#[derive(Debug, Clone, Serialize)]
pub struct ExportProgress {
    pub current: usize,
    pub total: usize,
    pub stage: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ExportResult {
    pub output_dir: String,
    pub jpegs_written: usize,
    pub pdf_path: Option<String>,
    pub manifest_path: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct AlbumExportSummary {
    pub album_id: i64,
    pub album_name: String,
    pub output_dir: String,
    pub jpegs_written: usize,
    pub pdf_path: Option<String>,
    pub manifest_path: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct BatchExportResult {
    pub output_dir: String,
    pub total_jpegs_written: usize,
    pub albums_exported: Vec<AlbumExportSummary>,
    pub skipped_albums: Vec<String>,
}

/// Loads full-resolution oriented sRGB image directly from the original file on disk.
fn decode_original_full_res(path: &Path) -> AppResult<DynamicImage> {
    #[cfg(target_os = "macos")]
    {
        if let Ok(img) = crate::heif_macos::decode_full_res(path) {
            return Ok(img);
        }
    }
    let img = image::open(path)?;
    Ok(img)
}

/// Crops and resizes an original image according to the placement's physical print spec:
/// - `exact`: crops to target aspect ratio centered on `(crop_x, crop_y)` with `crop_zoom`,
///   and downscales (never upscales) to target DPI pixels (`width_mm / 25.4 * dpi`).
/// - `fit_short_edge`: keeps the full uncropped image, downscaling (never upscales) so the
///   shorter edge matches `short_edge_mm` at `dpi`.
pub fn render_print_photo(
    orig: &DynamicImage,
    item: &SpreadItemRecord,
    dpi: u32,
) -> DynamicImage {
    let (ow, oh) = orig.dimensions();
    let target_w = ((item.width_mm / 25.4) * dpi as f64).round().max(1.0) as u32;
    let target_h = ((item.height_mm / 25.4) * dpi as f64).round().max(1.0) as u32;

    if item.sizing_mode == "fit_short_edge" {
        let short_target = ((item.short_edge_mm / 25.4) * dpi as f64)
            .round()
            .max(1.0) as u32;
        let cur_short = ow.min(oh);
        if cur_short > short_target {
            let scale = short_target as f64 / cur_short as f64;
            let nw = ((ow as f64 * scale).round() as u32).max(1);
            let nh = ((oh as f64 * scale).round() as u32).max(1);
            return orig.resize_exact(nw, nh, FilterType::Lanczos3);
        }
        return orig.clone();
    }

    // Exact mode: compute crop window matching frame aspect ratio + crop_zoom + crop_x/y
    let frame_ar = (item.width_mm / item.height_mm.max(1.0)).clamp(0.1, 10.0);
    let orig_ar = ow as f64 / oh.max(1) as f64;
    let zoom = item.crop_zoom.clamp(1.0, 3.0);

    let (base_cw, base_ch) = if orig_ar > frame_ar {
        (oh as f64 * frame_ar, oh as f64)
    } else {
        (ow as f64, ow as f64 / frame_ar)
    };

    let cw = (base_cw / zoom).round().clamp(1.0, ow as f64) as u32;
    let ch = (base_ch / zoom).round().clamp(1.0, oh as f64) as u32;

    let max_x = ow.saturating_sub(cw);
    let max_y = oh.saturating_sub(ch);
    let cx = ((item.crop_x.clamp(0.0, 1.0) * ow as f64) - cw as f64 / 2.0)
        .round()
        .clamp(0.0, max_x as f64) as u32;
    let cy = ((item.crop_y.clamp(0.0, 1.0) * oh as f64) - ch as f64 / 2.0)
        .round()
        .clamp(0.0, max_y as f64) as u32;

    let cropped = orig.crop_imm(cx, cy, cw, ch);

    // Downscale cleanly to target DPI if larger (avoid blurry upscaling)
    if cw > target_w && ch > target_h {
        cropped.resize_exact(target_w, target_h, FilterType::Lanczos3)
    } else {
        cropped
    }
}

fn encode_jpeg_bytes(img: &DynamicImage, quality: u8) -> AppResult<Vec<u8>> {
    let rgb = img.to_rgb8();
    let mut buf = Vec::new();
    let mut enc = JpegEncoder::new_with_quality(&mut buf, quality);
    enc.encode_image(&rgb)?;
    Ok(buf)
}

fn sanitize_filename(name: &str) -> String {
    name.chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect()
}

/// Sanitizes an album name for use as a readable subfolder name across macOS/Windows/Linux.
fn sanitize_folder_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
            c if c.is_control() => '_',
            _ => c,
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.').trim();
    if trimmed.is_empty() {
        "Album".to_string()
    } else {
        trimmed.to_string()
    }
}

fn unique_folder_name(name: &str, used_lower: &mut HashSet<String>) -> String {
    let base = sanitize_folder_name(name);
    if used_lower.insert(base.to_lowercase()) {
        return base;
    }
    let mut n = 2usize;
    loop {
        let candidate = format!("{} ({})", base, n);
        if used_lower.insert(candidate.to_lowercase()) {
            return candidate;
        }
        n += 1;
    }
}

struct CoreExportSettings<'a> {
    export_jpegs: bool,
    copy_originals: bool,
    group_jpegs_by_size: bool,
    export_pdf: bool,
    pdf_mode: &'a str,
    dpi: u32,
    jpeg_quality: u8,
}

fn export_album_into_dir<F>(
    db: &Db,
    album: &AlbumRecord,
    spreads: &[SpreadRecord],
    base_dir: &Path,
    settings: &CoreExportSettings<'_>,
    step: &mut usize,
    label_prefix: &str,
    emit: &F,
) -> AppResult<ExportResult>
where
    F: Fn(usize, &str, &str),
{
    let dpi = settings.dpi.clamp(150, 600);
    let quality = settings.jpeg_quality.clamp(70, 98);
    let safe_album = sanitize_filename(&album.name);

    std::fs::create_dir_all(base_dir)?;

    // Resolve original paths on disk for all placed photos
    let photo_paths: HashMap<i64, String> = {
        let conn = db
            .conn
            .lock()
            .map_err(|e| AppError::Message(e.to_string()))?;
        let mut stmt = conn.prepare(
            "SELECT DISTINCT p.id, p.path
             FROM spread_items si
             JOIN spreads s ON s.id = si.spread_id
             JOIN photos p ON p.id = si.photo_id
             WHERE s.album_id = ?1",
        )?;
        let rows = stmt.query_map(params![album.id], |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
        })?;
        let mut map = HashMap::new();
        for r in rows {
            let (id, path) = r?;
            map.insert(id, path);
        }
        map
    };

    let mut jpegs_written = 0usize;
    let mode_line = if settings.copy_originals {
        "Photo Export Mode: Original source files (byte-for-byte copy, no re-encoding)".to_string()
    } else {
        format!("Export DPI: {} | JPEG Quality: {}%", dpi, quality)
    };
    let mut manifest_lines = vec![
        format!("Album: {}", album.name),
        format!(
            "Page Size: {} x {} mm (Margin: {} mm, Gutter: {} mm)",
            album.page_width_mm, album.page_height_mm, album.margin_mm, album.gutter_mm
        ),
        mode_line,
        String::new(),
    ];

    // Cache rendered JPEG bytes per spread_item_id for PDF embedding without decoding twice
    let mut pdf_item_jpegs: HashMap<i64, (Vec<u8>, u32, u32)> = HashMap::new();

    for sp in spreads {
        let sp_num = sp.position + 1;
        manifest_lines.push(format!(
            "=== Spread {:02} (pp. {}-{}){} ===",
            sp_num,
            sp.position * 2 + 1,
            sp.position * 2 + 2,
            if sp.title.is_empty() {
                String::new()
            } else {
                format!(" — {}", sp.title)
            }
        ));

        for (idx, item) in sp.items.iter().enumerate() {
            *step += 1;
            let action_verb = if settings.copy_originals && !settings.export_pdf {
                "Copying"
            } else {
                "Processing"
            };
            emit(
                *step,
                "jpegs",
                &format!("{} Spread {} · {}", format!("{}{}", label_prefix, action_verb), sp_num, item.file_name),
            );

            let Some(orig_path_str) = photo_paths.get(&item.photo_id) else {
                continue;
            };
            let orig_path = Path::new(orig_path_str);

            let w_mm = item.width_mm.round() as i32;
            let h_mm = item.height_mm.round() as i32;
            let mode_tag = if item.sizing_mode == "fit_short_edge" {
                format!("fit_{}mm", item.short_edge_mm.round() as i32)
            } else {
                format!("{}x{}mm", w_mm, h_mm)
            };

            let side_tag = if item.side == "right" { "R" } else { "L" };
            let stem = Path::new(&item.file_name)
                .file_stem()
                .map(|s| sanitize_filename(&s.to_string_lossy()))
                .unwrap_or_else(|| format!("photo_{}", item.photo_id));

            let orig_ext = orig_path
                .extension()
                .or_else(|| Path::new(&item.file_name).extension())
                .map(|s| s.to_string_lossy().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "jpg".to_string());

            let out_ext = if settings.copy_originals {
                orig_ext.as_str()
            } else {
                "jpg"
            };
            let out_name = format!(
                "S{:02}_{}_{:02}_{}_{}.{}",
                sp_num,
                side_tag,
                idx + 1,
                mode_tag,
                stem,
                out_ext
            );

            let needs_render = settings.export_pdf || (settings.export_jpegs && !settings.copy_originals);
            let mut rw = item.photo_width.max(0) as u32;
            let mut rh = item.photo_height.max(0) as u32;

            if settings.export_jpegs && settings.copy_originals {
                let prints_dir = if settings.group_jpegs_by_size {
                    base_dir.join("prints").join(&mode_tag)
                } else {
                    base_dir.join("prints")
                };
                std::fs::create_dir_all(&prints_dir)?;
                std::fs::copy(orig_path, prints_dir.join(&out_name))?;
                jpegs_written += 1;
            }

            if needs_render {
                let orig = decode_original_full_res(orig_path)?;
                let rendered = render_print_photo(&orig, item, dpi);
                let (rend_w, rend_h) = rendered.dimensions();

                if !settings.copy_originals {
                    rw = rend_w;
                    rh = rend_h;
                }

                let mut encoded_jpeg: Option<Vec<u8>> = None;
                if settings.export_jpegs && !settings.copy_originals {
                    let jpeg_bytes = encode_jpeg_bytes(&rendered, quality)?;
                    let prints_dir = if settings.group_jpegs_by_size {
                        base_dir.join("prints").join(&mode_tag)
                    } else {
                        base_dir.join("prints")
                    };
                    std::fs::create_dir_all(&prints_dir)?;
                    std::fs::write(prints_dir.join(&out_name), &jpeg_bytes)?;
                    jpegs_written += 1;
                    encoded_jpeg = Some(jpeg_bytes);
                }

                if settings.export_pdf {
                    // For PDF embedding, use a clean 200-300 DPI JPEG (cap at 2400px for reasonable PDF size)
                    let pdf_img = if rend_w > 2400 || rend_h > 2400 {
                        rendered.thumbnail(2400, 2400)
                    } else {
                        rendered
                    };
                    let (pw, ph) = pdf_img.dimensions();
                    let pdf_bytes = if pw == rend_w && ph == rend_h {
                        match encoded_jpeg {
                            Some(bytes) => bytes,
                            None => encode_jpeg_bytes(&pdf_img, 86)?,
                        }
                    } else {
                        encode_jpeg_bytes(&pdf_img, 86)?
                    };
                    pdf_item_jpegs.insert(item.id, (pdf_bytes, pw, ph));
                }
            }

            manifest_lines.push(format!(
                "  [{}] {} | {}x{} mm ({}) | {}x{} px | pos ({:.1}, {:.1}) mm{}",
                side_tag,
                out_name,
                w_mm,
                h_mm,
                item.sizing_mode,
                rw,
                rh,
                item.x_mm,
                item.y_mm,
                if item.caption.is_empty() {
                    String::new()
                } else {
                    format!(" | \"{}\"", item.caption)
                }
            ));
        }
        manifest_lines.push(String::new());
    }

    let manifest_path = base_dir.join("print_manifest.txt");
    std::fs::write(&manifest_path, manifest_lines.join("\n"))?;

    let mut pdf_path_out: Option<String> = None;
    if settings.export_pdf {
        emit(
            *step,
            "pdf",
            &format!("{}Assembling print-ready PDF...", label_prefix),
        );
        let suffix = if settings.pdf_mode == "print" {
            "print"
        } else {
            "gluing_guide"
        };
        let pdf_file = base_dir.join(format!("{}_{}.pdf", safe_album, suffix));
        write_album_pdf(
            &pdf_file,
            album.page_width_mm,
            album.page_height_mm,
            album.margin_mm,
            spreads,
            &pdf_item_jpegs,
            settings.pdf_mode != "print",
        )?;
        *step += spreads.len();
        pdf_path_out = Some(pdf_file.to_string_lossy().to_string());
    }

    Ok(ExportResult {
        output_dir: base_dir.to_string_lossy().to_string(),
        jpegs_written,
        pdf_path: pdf_path_out,
        manifest_path: manifest_path.to_string_lossy().to_string(),
    })
}

pub fn export_album(
    app: &AppHandle,
    db: &Db,
    options: &ExportOptions,
) -> AppResult<ExportResult> {
    let album = load_album(db, options.album_id)?;
    let spreads = load_album_spreads(db, options.album_id)?;
    if spreads.is_empty() {
        return Err(AppError::Message(
            "Album has no spreads to export yet.".into(),
        ));
    }

    let safe_album = sanitize_filename(&album.name);
    let base_dir = PathBuf::from(&options.output_dir).join(format!("{}_export", safe_album));

    let total_items: usize = spreads.iter().map(|s| s.items.len()).sum();
    let total_steps = total_items + if options.export_pdf { spreads.len() } else { 0 };
    let mut step = 0usize;

    let emit = |cur: usize, stage: &str, msg: &str| {
        let _ = app.emit(
            "export-progress",
            ExportProgress {
                current: cur,
                total: total_steps.max(1),
                stage: stage.to_string(),
                message: msg.to_string(),
            },
        );
    };

    emit(0, "preparing", "Preparing print export...");

    let settings = CoreExportSettings {
        export_jpegs: options.export_jpegs,
        copy_originals: options.copy_originals,
        group_jpegs_by_size: options.group_jpegs_by_size,
        export_pdf: options.export_pdf,
        pdf_mode: &options.pdf_mode,
        dpi: options.dpi,
        jpeg_quality: options.jpeg_quality,
    };

    let result = export_album_into_dir(
        db,
        &album,
        &spreads,
        &base_dir,
        &settings,
        &mut step,
        "",
        &emit,
    )?;

    emit(total_steps.max(1), "done", "Export complete");
    Ok(result)
}

pub fn export_all_albums(
    app: &AppHandle,
    db: &Db,
    options: &BatchExportOptions,
) -> AppResult<BatchExportResult> {
    let summary = db.get_summary()?;
    if summary.albums.is_empty() {
        return Err(AppError::Message("No albums in library to export.".into()));
    }

    let mut ready: Vec<(AlbumRecord, Vec<SpreadRecord>)> = Vec::new();
    let mut skipped_albums: Vec<String> = Vec::new();

    for album in summary.albums {
        let spreads = load_album_spreads(db, album.id)?;
        let placed_count: usize = spreads.iter().map(|s| s.items.len()).sum();
        if spreads.is_empty() || placed_count == 0 {
            skipped_albums.push(album.name);
        } else {
            ready.push((album, spreads));
        }
    }

    if ready.is_empty() {
        return Err(AppError::Message(
            "No albums have placed photos on spreads yet.".into(),
        ));
    }

    let root_dir = PathBuf::from(&options.output_dir);
    std::fs::create_dir_all(&root_dir)?;

    let total_steps: usize = ready
        .iter()
        .map(|(_, spreads)| {
            let items: usize = spreads.iter().map(|s| s.items.len()).sum();
            items + if options.export_pdf { spreads.len() } else { 0 }
        })
        .sum();
    let mut step = 0usize;

    let emit = |cur: usize, stage: &str, msg: &str| {
        let _ = app.emit(
            "export-progress",
            ExportProgress {
                current: cur,
                total: total_steps.max(1),
                stage: stage.to_string(),
                message: msg.to_string(),
            },
        );
    };

    emit(
        0,
        "preparing",
        &format!("Preparing batch export of {} albums...", ready.len()),
    );

    let settings = CoreExportSettings {
        export_jpegs: options.export_jpegs,
        copy_originals: options.copy_originals,
        group_jpegs_by_size: options.group_jpegs_by_size,
        export_pdf: options.export_pdf,
        pdf_mode: &options.pdf_mode,
        dpi: options.dpi,
        jpeg_quality: options.jpeg_quality,
    };

    let mut used_folder_names: HashSet<String> = HashSet::new();
    let mut albums_exported: Vec<AlbumExportSummary> = Vec::with_capacity(ready.len());
    let mut total_jpegs_written = 0usize;
    let total_albums = ready.len();

    for (idx, (album, spreads)) in ready.into_iter().enumerate() {
        let folder_name = unique_folder_name(&album.name, &mut used_folder_names);
        let album_dir = root_dir.join(&folder_name);
        let prefix = format!("[{}/{} · {}] ", idx + 1, total_albums, album.name);

        let res = export_album_into_dir(
            db,
            &album,
            &spreads,
            &album_dir,
            &settings,
            &mut step,
            &prefix,
            &emit,
        )?;

        total_jpegs_written += res.jpegs_written;
        albums_exported.push(AlbumExportSummary {
            album_id: album.id,
            album_name: album.name,
            output_dir: res.output_dir,
            jpegs_written: res.jpegs_written,
            pdf_path: res.pdf_path,
            manifest_path: res.manifest_path,
        });
    }

    emit(total_steps.max(1), "done", "Batch export complete");

    Ok(BatchExportResult {
        output_dir: root_dir.to_string_lossy().to_string(),
        total_jpegs_written,
        albums_exported,
        skipped_albums,
    })
}

/// Minimal, standards-compliant PDF 1.4 writer with exact millimeter page coordinates
/// (`1 mm = 72 / 25.4 pt`), embedded JPEG XObjects (`/DCTDecode`), and vector guide annotations.
pub fn write_album_pdf(
    dest: &Path,
    page_w_mm: f64,
    page_h_mm: f64,
    margin_mm: f64,
    spreads: &[SpreadRecord],
    item_jpegs: &HashMap<i64, (Vec<u8>, u32, u32)>,
    include_guide_overlay: bool,
) -> AppResult<()> {
    let mm_to_pt = 72.0 / 25.4;
    let spread_w_pt = page_w_mm * 2.0 * mm_to_pt;
    let spread_h_pt = page_h_mm * mm_to_pt;

    // PDF object storage: index 0 = obj 1, index 1 = obj 2, etc.
    let mut objects: Vec<Vec<u8>> = Vec::new();
    let add_obj = |objs: &mut Vec<Vec<u8>>, data: Vec<u8>| -> usize {
        objs.push(data);
        objs.len() // 1-based object number
    };

    // Reserve obj 1 (Catalog), obj 2 (Pages), obj 3 (Helvetica Font)
    let catalog_id = add_obj(&mut objects, Vec::new());
    let pages_id = add_obj(&mut objects, Vec::new());
    let font_id = add_obj(
        &mut objects,
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".to_vec(),
    );

    let mut page_ids = Vec::with_capacity(spreads.len());

    for sp in spreads {
        let mut xobj_entries = Vec::new();
        let mut content = String::new();

        // Fill background paper color
        let (br, bg, bb) = parse_hex_rgb(&sp.background_color);
        content.push_str(&format!(
            "q {:.3} {:.3} {:.3} rg 0 0 {:.2} {:.2} re f Q\n",
            br, bg, bb, spread_w_pt, spread_h_pt
        ));

        // Center spine fold line + margin guides (when in guide mode)
        if include_guide_overlay {
            let mid_x = page_w_mm * mm_to_pt;
            let m_pt = margin_mm * mm_to_pt;
            let pw_pt = page_w_mm * mm_to_pt;
            let inner_w = (page_w_mm - 2.0 * margin_mm) * mm_to_pt;
            let inner_h = (page_h_mm - 2.0 * margin_mm) * mm_to_pt;

            content.push_str(&format!(
                "q 0.65 0.67 0.72 RG 0.5 w [3 3] 0 d {:.2} 0 m {:.2} {:.2} l S ",
                mid_x, mid_x, spread_h_pt
            ));
            content.push_str(&format!(
                "{:.2} {:.2} {:.2} {:.2} re S ",
                m_pt, m_pt, inner_w, inner_h
            ));
            content.push_str(&format!(
                "{:.2} {:.2} {:.2} {:.2} re S Q\n",
                pw_pt + m_pt,
                m_pt,
                inner_w,
                inner_h
            ));
        }

        // Embed each photo as a JPEG XObject at exact millimeter coordinates
        for (idx, item) in sp.items.iter().enumerate() {
            let Some((jpeg_bytes, px_w, px_h)) = item_jpegs.get(&item.id) else {
                continue;
            };
            let img_name = format!("Im{}", idx + 1);
            let mut img_obj = format!(
                "<< /Type /XObject /Subtype /Image /Width {} /Height {} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length {} >>\nstream\n",
                px_w,
                px_h,
                jpeg_bytes.len()
            )
            .into_bytes();
            img_obj.extend_from_slice(jpeg_bytes);
            img_obj.extend_from_slice(b"\nendstream");
            let img_id = add_obj(&mut objects, img_obj);
            xobj_entries.push(format!("/{} {} 0 R", img_name, img_id));

            let x_pt = item.x_mm * mm_to_pt;
            let w_pt = item.width_mm * mm_to_pt;
            let h_pt = item.height_mm * mm_to_pt;
            // PDF Y=0 is at bottom
            let y_pt = spread_h_pt - (item.y_mm + item.height_mm) * mm_to_pt;

            content.push_str(&format!(
                "q {:.2} 0 0 {:.2} {:.2} {:.2} cm /{} Do Q\n",
                w_pt, h_pt, x_pt, y_pt, img_name
            ));

            // Optional caption or gluing guide label directly underneath each photo
            let label = if include_guide_overlay {
                let sz = format!(
                    "{}x{}mm{}",
                    item.width_mm.round() as i32,
                    item.height_mm.round() as i32,
                    if item.sizing_mode == "fit_short_edge" {
                        " (fit)"
                    } else {
                        ""
                    }
                );
                if item.caption.is_empty() {
                    format!("{} - {}", item.file_name, sz)
                } else {
                    format!("{} ({})", item.caption, sz)
                }
            } else {
                item.caption.clone()
            };

            if !label.is_empty() {
                let text_col = if br + bg + bb < 1.2 {
                    "0.85 0.87 0.90"
                } else {
                    "0.30 0.32 0.36"
                };
                let safe_label = escape_pdf_text(&label);
                let label_y = (y_pt - 9.0).max(4.0);
                content.push_str(&format!(
                    "q {} rg BT /F1 7 Tf {:.2} {:.2} Td ({}) Tj ET Q\n",
                    text_col, x_pt, label_y, safe_label
                ));
            }
        }

        // Spread title & page numbers in margin
        let text_col = if br + bg + bb < 1.2 {
            "0.75 0.78 0.82"
        } else {
            "0.42 0.44 0.48"
        };
        if !sp.title.is_empty() {
            let safe_title = escape_pdf_text(&sp.title);
            content.push_str(&format!(
                "q {} rg BT /F1 9 Tf {:.2} {:.2} Td ({}) Tj ET Q\n",
                text_col,
                margin_mm * mm_to_pt,
                spread_h_pt - (margin_mm * 0.55 * mm_to_pt).max(12.0),
                safe_title
            ));
        }
        if include_guide_overlay {
            let p_left = format!("p. {}", sp.position * 2 + 1);
            let p_right = format!("p. {}", sp.position * 2 + 2);
            content.push_str(&format!(
                "q {} rg BT /F1 8 Tf 12 8 Td ({}) Tj ET Q\n",
                text_col, p_left
            ));
            content.push_str(&format!(
                "q {} rg BT /F1 8 Tf {:.2} 8 Td ({}) Tj ET Q\n",
                text_col,
                spread_w_pt - 34.0,
                p_right
            ));
        }

        let content_bytes = content.into_bytes();
        let mut stream_obj =
            format!("<< /Length {} >>\nstream\n", content_bytes.len()).into_bytes();
        stream_obj.extend_from_slice(&content_bytes);
        stream_obj.extend_from_slice(b"\nendstream");
        let content_id = add_obj(&mut objects, stream_obj);

        let xobj_dict = if xobj_entries.is_empty() {
            String::new()
        } else {
            format!("/XObject << {} >>", xobj_entries.join(" "))
        };
        let page_dict = format!(
            "<< /Type /Page /Parent {} 0 R /MediaBox [0 0 {:.2} {:.2}] /Resources << /Font << /F1 {} 0 R >> {} >> /Contents {} 0 R >>",
            pages_id, spread_w_pt, spread_h_pt, font_id, xobj_dict, content_id
        )
        .into_bytes();
        let page_id = add_obj(&mut objects, page_dict);
        page_ids.push(page_id);
    }

    // Fill reserved Catalog and Pages objects
    objects[catalog_id - 1] =
        format!("<< /Type /Catalog /Pages {} 0 R >>", pages_id).into_bytes();
    let kids: Vec<String> = page_ids.iter().map(|id| format!("{} 0 R", id)).collect();
    objects[pages_id - 1] = format!(
        "<< /Type /Pages /Kids [{}] /Count {} >>",
        kids.join(" "),
        page_ids.len()
    )
    .into_bytes();

    // Serialize PDF with accurate xref table
    let mut out = File::create(dest)?;
    let header = b"%PDF-1.4\n%\xE2\xE3\xCF\xD3\n";
    out.write_all(header)?;
    let mut offset = header.len();
    let mut offsets = Vec::with_capacity(objects.len());

    for (idx, body) in objects.iter().enumerate() {
        offsets.push(offset);
        let prefix = format!("{} 0 obj\n", idx + 1);
        let suffix = b"\nendobj\n";
        out.write_all(prefix.as_bytes())?;
        out.write_all(body)?;
        out.write_all(suffix)?;
        offset += prefix.len() + body.len() + suffix.len();
    }

    let xref_offset = offset;
    writeln!(out, "xref")?;
    writeln!(out, "0 {}", objects.len() + 1)?;
    writeln!(out, "0000000000 65535 f ")?;
    for off in offsets {
        writeln!(out, "{:010} 00000 n ", off)?;
    }
    writeln!(
        out,
        "trailer\n<< /Size {} /Root {} 0 R >>\nstartxref\n{}\n%%EOF",
        objects.len() + 1,
        catalog_id,
        xref_offset
    )?;

    Ok(())
}

fn parse_hex_rgb(hex: &str) -> (f64, f64, f64) {
    let h = hex.trim_start_matches('#');
    if h.len() == 6 {
        let r = u8::from_str_radix(&h[0..2], 16).unwrap_or(246) as f64 / 255.0;
        let g = u8::from_str_radix(&h[2..4], 16).unwrap_or(244) as f64 / 255.0;
        let b = u8::from_str_radix(&h[4..6], 16).unwrap_or(239) as f64 / 255.0;
        return (r, g, b);
    }
    (0.965, 0.957, 0.937)
}

fn escape_pdf_text(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '(' => out.push_str("\\("),
            ')' => out.push_str("\\)"),
            '\\' => out.push_str("\\\\"),
            c if c.is_ascii() && !c.is_ascii_control() => out.push(c),
            _ => out.push(' '),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{Rgb, RgbImage};

    #[test]
    fn renders_exact_crop_and_fit_short_edge_without_cropping() {
        // 3000x2000 (3:2 landscape) original
        let orig = DynamicImage::ImageRgb8(RgbImage::from_pixel(3000, 2000, Rgb([180, 120, 90])));

        // Exact 100x100 mm square at 300 DPI -> ~1181x1181 px
        let exact_item = SpreadItemRecord {
            id: 1,
            spread_id: 1,
            photo_id: 1,
            side: "left".into(),
            x_mm: 15.0,
            y_mm: 15.0,
            width_mm: 100.0,
            height_mm: 100.0,
            sizing_mode: "exact".into(),
            short_edge_mm: 100.0,
            crop_x: 0.5,
            crop_y: 0.5,
            crop_zoom: 1.0,
            caption: String::new(),
            z_index: 0,
            thumb_key: "abc".into(),
            file_name: "test.jpg".into(),
            photo_width: 3000,
            photo_height: 2000,
            aspect_ratio: 1.5,
            dominant_hex: "#b4785a".into(),
            focal_x: 0.5,
            focal_y: 0.5,
        };
        let exact_out = render_print_photo(&orig, &exact_item, 300);
        assert_eq!(exact_out.width(), exact_out.height());
        assert_eq!(exact_out.width(), 1181);

        // Fit short edge 100mm at 300 DPI -> keeps 3:2 aspect ratio (~1772x1181 px)
        let mut fit_item = exact_item.clone();
        fit_item.sizing_mode = "fit_short_edge".into();
        fit_item.width_mm = 150.0;
        fit_item.height_mm = 100.0;
        let fit_out = render_print_photo(&orig, &fit_item, 300);
        assert_eq!(fit_out.height(), 1181);
        assert_eq!(fit_out.width(), 1772);
    }

    #[test]
    fn writes_valid_pdf_with_embedded_jpeg() {
        let tmp_pdf = std::env::temp_dir().join("pho_test_album.pdf");
        let sample = DynamicImage::ImageRgb8(RgbImage::from_pixel(200, 150, Rgb([100, 140, 200])));
        let jpeg = encode_jpeg_bytes(&sample, 85).expect("encode jpeg");
        let mut map = HashMap::new();
        map.insert(1_i64, (jpeg, 200, 150));

        let spreads = vec![SpreadRecord {
            id: 1,
            album_id: 1,
            position: 0,
            title: "Summer 2025".into(),
            left_template: "single".into(),
            right_template: "single".into(),
            background_color: "#f6f4ef".into(),
            items: vec![SpreadItemRecord {
                id: 1,
                spread_id: 1,
                photo_id: 1,
                side: "left".into(),
                x_mm: 15.0,
                y_mm: 15.0,
                width_mm: 150.0,
                height_mm: 100.0,
                sizing_mode: "exact".into(),
                short_edge_mm: 100.0,
                crop_x: 0.5,
                crop_y: 0.5,
                crop_zoom: 1.0,
                caption: "Beach sunset".into(),
                z_index: 0,
                thumb_key: "abc".into(),
                file_name: "DSCF0001.HIF".into(),
                photo_width: 200,
                photo_height: 150,
                aspect_ratio: 1.333,
                dominant_hex: "#648cc8".into(),
                focal_x: 0.5,
                focal_y: 0.5,
            }],
        }];

        write_album_pdf(&tmp_pdf, 210.0, 210.0, 15.0, &spreads, &map, true)
            .expect("write pdf");
        let bytes = std::fs::read(&tmp_pdf).expect("read pdf");
        let _ = std::fs::remove_file(&tmp_pdf);

        assert!(bytes.starts_with(b"%PDF-1.4"));
        let text = String::from_utf8_lossy(&bytes);
        assert!(text.contains("/DCTDecode"));
        assert!(text.contains("%%EOF"));
    }

    #[test]
    fn sanitizes_and_deduplicates_album_folder_names() {
        let mut used = HashSet::new();
        assert_eq!(unique_folder_name("Summer 2025", &mut used), "Summer 2025");
        assert_eq!(unique_folder_name("summer 2025", &mut used), "summer 2025 (2)");
        assert_eq!(unique_folder_name("Japan: Kyoto/Tokyo", &mut used), "Japan_ Kyoto_Tokyo");
        assert_eq!(unique_folder_name("...", &mut used), "Album");
    }
}
