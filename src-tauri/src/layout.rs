use crate::db::{AlbumRecord, Db};
use crate::error::{AppError, AppResult};
use rusqlite::params;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpreadItemRecord {
    pub id: i64,
    pub spread_id: i64,
    pub photo_id: i64,
    pub side: String,
    pub x_mm: f64,
    pub y_mm: f64,
    pub width_mm: f64,
    pub height_mm: f64,
    pub sizing_mode: String,
    pub short_edge_mm: f64,
    pub crop_x: f64,
    pub crop_y: f64,
    pub crop_zoom: f64,
    pub caption: String,
    pub z_index: i32,
    // Hydrated photo fields for fast spread rendering
    pub thumb_key: String,
    pub file_name: String,
    pub photo_width: i32,
    pub photo_height: i32,
    pub aspect_ratio: f64,
    pub dominant_hex: String,
    pub focal_x: f64,
    pub focal_y: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpreadRecord {
    pub id: i64,
    pub album_id: i64,
    pub position: i32,
    pub title: String,
    pub left_template: String,
    pub right_template: String,
    pub background_color: String,
    pub items: Vec<SpreadItemRecord>,
}

#[derive(Debug, Clone, Serialize)]
pub struct PhotoAlbumSpreadContext {
    pub album_id: i64,
    pub album_name: String,
    pub accent_color: String,
    pub page_width_mm: f64,
    pub page_height_mm: f64,
    pub current_spread: SpreadRecord,
    pub prev_spread: Option<SpreadRecord>,
    pub next_spread: Option<SpreadRecord>,
}

#[derive(Debug, Clone, Copy)]
pub struct RectMm {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// Computes `(width_mm, height_mm)` for a photo given its sizing mode and aspect ratio.
/// - `exact`: returns `(slot_w, slot_h)` unchanged (photo crops to fill).
/// - `fit_short_edge`: fixes the shorter physical edge to `short_edge_mm` and derives the
///   longer edge from `aspect_ratio`, optionally scaling down if needed to fit inside `max_w x max_h`.
pub fn compute_print_dims_mm(
    sizing_mode: &str,
    short_edge_mm: f64,
    aspect_ratio: f64,
    slot_w: f64,
    slot_h: f64,
) -> (f64, f64) {
    let ar = aspect_ratio.clamp(0.25, 4.0);
    if sizing_mode != "fit_short_edge" {
        return (slot_w.max(10.0), slot_h.max(10.0));
    }

    let short = short_edge_mm.max(20.0);
    let (mut w, mut h) = if ar >= 1.0 {
        (short * ar, short)
    } else {
        (short, short / ar)
    };

    // Fit cleanly inside the available slot/page bounds while keeping exact aspect ratio
    if slot_w > 0.0 && slot_h > 0.0 {
        let scale = (slot_w / w).min(slot_h / h).min(1.0);
        w *= scale;
        h *= scale;
    }

    (round1(w), round1(h))
}

fn round1(v: f64) -> f64 {
    (v * 10.0).round() / 10.0
}

fn distribute_1d(sizes: &[f64], origin: f64, avail: f64, gutter: f64) -> Vec<f64> {
    let k = sizes.len();
    if k == 0 {
        return Vec::new();
    }
    if k == 1 {
        return vec![origin + (avail - sizes[0]) / 2.0];
    }
    let sum: f64 = sizes.iter().sum();
    let total_with_gutter = sum + gutter * (k - 1) as f64;
    let mut out = Vec::with_capacity(k);
    if total_with_gutter <= avail {
        let mut cur = origin + (avail - total_with_gutter) / 2.0;
        for &s in sizes {
            out.push(cur);
            cur += s + gutter;
        }
    } else {
        // Zero-overlap reduced gap when sum <= avail, or minimal symmetric overlap when sum > avail
        let step_gap = (avail - sum) / (k - 1) as f64;
        let mut cur = origin;
        for &s in sizes {
            out.push(cur);
            cur += s + step_gap;
        }
    }
    out
}

fn layout_groups_by_rows(
    dims: &[(f64, f64)],
    groups: &[Vec<usize>],
    x0: f64,
    y0: f64,
    cw: f64,
    ch: f64,
    g: f64,
) -> Vec<RectMm> {
    let mut rects = vec![
        RectMm {
            x: x0,
            y: y0,
            w: 0.0,
            h: 0.0
        };
        dims.len()
    ];
    let row_heights: Vec<f64> = groups
        .iter()
        .map(|grp| grp.iter().map(|&i| dims[i].1).fold(0.0_f64, f64::max))
        .collect();
    let row_ys = distribute_1d(&row_heights, y0, ch, g);
    for (r_idx, grp) in groups.iter().enumerate() {
        let widths: Vec<f64> = grp.iter().map(|&i| dims[i].0).collect();
        let xs = distribute_1d(&widths, x0, cw, g);
        for (pos, &item_idx) in grp.iter().enumerate() {
            let (w, h) = dims[item_idx];
            rects[item_idx] = RectMm {
                x: round1(xs[pos]),
                y: round1(row_ys[r_idx] + (row_heights[r_idx] - h) / 2.0),
                w: round1(w),
                h: round1(h),
            };
        }
    }
    rects
}

fn layout_groups_by_cols(
    dims: &[(f64, f64)],
    groups: &[Vec<usize>],
    x0: f64,
    y0: f64,
    cw: f64,
    ch: f64,
    g: f64,
) -> Vec<RectMm> {
    let mut rects = vec![
        RectMm {
            x: x0,
            y: y0,
            w: 0.0,
            h: 0.0
        };
        dims.len()
    ];
    let col_widths: Vec<f64> = groups
        .iter()
        .map(|grp| grp.iter().map(|&i| dims[i].0).fold(0.0_f64, f64::max))
        .collect();
    let col_xs = distribute_1d(&col_widths, x0, cw, g);
    for (c_idx, grp) in groups.iter().enumerate() {
        let heights: Vec<f64> = grp.iter().map(|&i| dims[i].1).collect();
        let ys = distribute_1d(&heights, y0, ch, g);
        for (pos, &item_idx) in grp.iter().enumerate() {
            let (w, h) = dims[item_idx];
            rects[item_idx] = RectMm {
                x: round1(col_xs[c_idx] + (col_widths[c_idx] - w) / 2.0),
                y: round1(ys[pos]),
                w: round1(w),
                h: round1(h),
            };
        }
    }
    rects
}

fn score_print_layout(rects: &[RectMm]) -> (f64, f64) {
    let mut overlap_area = 0.0;
    let mut min_clearance = f64::INFINITY;
    for i in 0..rects.len() {
        for j in (i + 1)..rects.len() {
            let a = rects[i];
            let b = rects[j];
            let ox = (a.x + a.w).min(b.x + b.w) - a.x.max(b.x);
            let oy = (a.y + a.h).min(b.y + b.h) - a.y.max(b.y);
            if ox > 0.0 && oy > 0.0 {
                overlap_area += ox * oy;
                min_clearance = min_clearance.min(-ox.min(oy));
            } else {
                let gap = (-ox).max(-oy);
                min_clearance = min_clearance.min(gap);
            }
        }
    }
    if !min_clearance.is_finite() {
        min_clearance = 0.0;
    }
    // Lower score is better: minimize overlap area first, then maximize clearance
    (overlap_area, -min_clearance)
}

/// Computes uniform physical print sizes & optimal placement on one page (`left` or `right`),
/// preserving the album's configured short side and print aspect ratio (or natural photo aspect ratio
/// in `fit_short_edge` mode) and allowing slight symmetric overlap only when prints cannot fit without overlap.
pub fn layout_uniform_prints_page(
    album: &AlbumRecord,
    side: &str,
    aspect_ratios: &[f64],
) -> Vec<RectMm> {
    let n = aspect_ratios.len();
    if n == 0 {
        return Vec::new();
    }

    let pw = album.page_width_mm;
    let ph = album.page_height_mm;
    let m = album.margin_mm.min(pw * 0.25).min(ph * 0.25);
    let g = album.gutter_mm.min(pw * 0.15).min(ph * 0.15);

    let x0 = if side == "right" { pw + m } else { m };
    let y0 = m;
    let cw = (pw - 2.0 * m).max(20.0);
    let ch = (ph - 2.0 * m).max(20.0);

    let short = album.default_print_short_mm.max(20.0);
    let long = album.default_print_long_mm.max(short);

    let dims: Vec<(f64, f64)> = aspect_ratios
        .iter()
        .map(|&raw_ar| {
            let ar = raw_ar.clamp(0.25, 4.0);
            if album.default_sizing_mode == "fit_short_edge" {
                compute_print_dims_mm("fit_short_edge", short, ar, cw, ch)
            } else {
                let (mut w, mut h) = if ar >= 1.0 {
                    (long, short)
                } else {
                    (short, long)
                };
                let scale = (cw / w).min(ch / h).min(1.0);
                w *= scale;
                h *= scale;
                (round1(w), round1(h))
            }
        })
        .collect();

    if n == 1 {
        let (w, h) = dims[0];
        return vec![RectMm {
            x: round1(x0 + (cw - w) / 2.0),
            y: round1(y0 + (ch - h) / 2.0),
            w,
            h,
        }];
    }

    let mut candidates: Vec<Vec<RectMm>> = Vec::new();
    match n {
        2 => {
            candidates.push(layout_groups_by_rows(&dims, &[vec![0], vec![1]], x0, y0, cw, ch, g));
            candidates.push(layout_groups_by_cols(&dims, &[vec![0], vec![1]], x0, y0, cw, ch, g));
        }
        3 => {
            candidates.push(layout_groups_by_rows(&dims, &[vec![0], vec![1, 2]], x0, y0, cw, ch, g));
            candidates.push(layout_groups_by_rows(&dims, &[vec![0, 1], vec![2]], x0, y0, cw, ch, g));
            candidates.push(layout_groups_by_cols(&dims, &[vec![0], vec![1, 2]], x0, y0, cw, ch, g));
            candidates.push(layout_groups_by_cols(&dims, &[vec![0, 1], vec![2]], x0, y0, cw, ch, g));
            candidates.push(layout_groups_by_rows(&dims, &[vec![0], vec![1], vec![2]], x0, y0, cw, ch, g));
            candidates.push(layout_groups_by_cols(&dims, &[vec![0], vec![1], vec![2]], x0, y0, cw, ch, g));
        }
        4 => {
            candidates.push(layout_groups_by_rows(&dims, &[vec![0, 1], vec![2, 3]], x0, y0, cw, ch, g));
            candidates.push(layout_groups_by_cols(&dims, &[vec![0, 2], vec![1, 3]], x0, y0, cw, ch, g));
            candidates.push(layout_groups_by_cols(&dims, &[vec![0, 1], vec![2, 3]], x0, y0, cw, ch, g));
        }
        _ => {
            let cols = (n as f64).sqrt().ceil() as usize;
            let rows = (n + cols - 1) / cols;
            let mut row_groups = Vec::with_capacity(rows);
            for r in 0..rows {
                let start = r * cols;
                let end = ((r + 1) * cols).min(n);
                if start < end {
                    row_groups.push((start..end).collect::<Vec<usize>>());
                }
            }
            candidates.push(layout_groups_by_rows(&dims, &row_groups, x0, y0, cw, ch, g));
            let mut col_groups = Vec::with_capacity(cols);
            for c in 0..cols {
                let start = c * rows;
                let end = ((c + 1) * rows).min(n);
                if start < end {
                    col_groups.push((start..end).collect::<Vec<usize>>());
                }
            }
            candidates.push(layout_groups_by_cols(&dims, &col_groups, x0, y0, cw, ch, g));
        }
    }

    candidates
        .into_iter()
        .min_by(|a, b| {
            let sa = score_print_layout(a);
            let sb = score_print_layout(b);
            sa.0.partial_cmp(&sb.0)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| sa.1.partial_cmp(&sb.1).unwrap_or(std::cmp::Ordering::Equal))
        })
        .unwrap_or_default()
}

/// Computes slot rectangles in full-spread millimeter coordinates for one page (`left` or `right`).
pub fn page_template_slots(
    album: &AlbumRecord,
    side: &str,
    template: &str,
) -> Vec<RectMm> {
    let pw = album.page_width_mm;
    let ph = album.page_height_mm;
    let m = album.margin_mm.min(pw * 0.25).min(ph * 0.25);
    let g = album.gutter_mm.min(pw * 0.15).min(ph * 0.15);

    let x0 = if side == "right" { pw + m } else { m };
    let y0 = m;
    let cw = (pw - 2.0 * m).max(20.0);
    let ch = (ph - 2.0 * m).max(20.0);

    match template {
        "two_stack" => {
            let sh = (ch - g) / 2.0;
            vec![
                RectMm { x: x0, y: y0, w: cw, h: sh },
                RectMm { x: x0, y: y0 + sh + g, w: cw, h: sh },
            ]
        }
        "two_side" => {
            let sw = (cw - g) / 2.0;
            vec![
                RectMm { x: x0, y: y0, w: sw, h: ch },
                RectMm { x: x0 + sw + g, y: y0, w: sw, h: ch },
            ]
        }
        "three_hero_left" => {
            let left_w = (cw - g) * 0.56;
            let right_w = cw - g - left_w;
            let half_h = (ch - g) / 2.0;
            vec![
                RectMm { x: x0, y: y0, w: left_w, h: ch },
                RectMm { x: x0 + left_w + g, y: y0, w: right_w, h: half_h },
                RectMm { x: x0 + left_w + g, y: y0 + half_h + g, w: right_w, h: half_h },
            ]
        }
        "three_hero_top" => {
            let top_h = (ch - g) * 0.56;
            let bot_h = ch - g - top_h;
            let half_w = (cw - g) / 2.0;
            vec![
                RectMm { x: x0, y: y0, w: cw, h: top_h },
                RectMm { x: x0, y: y0 + top_h + g, w: half_w, h: bot_h },
                RectMm { x: x0 + half_w + g, y: y0 + top_h + g, w: half_w, h: bot_h },
            ]
        }
        "four_grid" => {
            let sw = (cw - g) / 2.0;
            let sh = (ch - g) / 2.0;
            vec![
                RectMm { x: x0, y: y0, w: sw, h: sh },
                RectMm { x: x0 + sw + g, y: y0, w: sw, h: sh },
                RectMm { x: x0, y: y0 + sh + g, w: sw, h: sh },
                RectMm { x: x0 + sw + g, y: y0 + sh + g, w: sw, h: sh },
            ]
        }
        "print_pair" => {
            // Two physical lab prints centered nicely vertically on the page
            let target_w = album.default_print_long_mm.min(cw);
            let target_h = album.default_print_short_mm.min((ch - g) / 2.0);
            let px = x0 + (cw - target_w) / 2.0;
            let total_h = target_h * 2.0 + g;
            let py = y0 + (ch - total_h).max(0.0) / 2.0;
            vec![
                RectMm { x: px, y: py, w: target_w, h: target_h },
                RectMm { x: px, y: py + target_h + g, w: target_w, h: target_h },
            ]
        }
        _ => {
            // "single": one centered hero slot
            vec![RectMm { x: x0, y: y0, w: cw, h: ch }]
        }
    }
}

/// Fits a photo's real print frame centered within a template slot.
pub fn fit_photo_in_slot(
    slot: RectMm,
    sizing_mode: &str,
    short_edge_mm: f64,
    aspect_ratio: f64,
) -> RectMm {
    if sizing_mode == "fit_short_edge" {
        let (w, h) = compute_print_dims_mm(sizing_mode, short_edge_mm, aspect_ratio, slot.w, slot.h);
        RectMm {
            x: round1(slot.x + (slot.w - w) / 2.0),
            y: round1(slot.y + (slot.h - h) / 2.0),
            w,
            h,
        }
    } else {
        RectMm {
            x: round1(slot.x),
            y: round1(slot.y),
            w: round1(slot.w),
            h: round1(slot.h),
        }
    }
}

pub fn load_album(db: &Db, album_id: i64) -> AppResult<AlbumRecord> {
    let conn = db.conn.lock().map_err(|e| AppError::Message(e.to_string()))?;
    let album = conn.query_row(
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
    Ok(album)
}

pub fn load_album_spreads(db: &Db, album_id: i64) -> AppResult<Vec<SpreadRecord>> {
    let conn = db.conn.lock().map_err(|e| AppError::Message(e.to_string()))?;

    let mut spreads = Vec::new();
    {
        let mut stmt = conn.prepare(
            "SELECT id, album_id, position, title, left_template, right_template, background_color
             FROM spreads WHERE album_id = ?1 ORDER BY position ASC, id ASC",
        )?;
        let rows = stmt.query_map(params![album_id], |r| {
            Ok(SpreadRecord {
                id: r.get(0)?,
                album_id: r.get(1)?,
                position: r.get(2)?,
                title: r.get(3)?,
                left_template: r.get(4)?,
                right_template: r.get(5)?,
                background_color: r.get(6)?,
                items: Vec::new(),
            })
        })?;
        for r in rows {
            spreads.push(r?);
        }
    }

    for spread in &mut spreads {
        let mut stmt = conn.prepare(
            "SELECT si.id, si.spread_id, si.photo_id, si.side,
                    si.x_mm, si.y_mm, si.width_mm, si.height_mm,
                    si.sizing_mode, si.short_edge_mm,
                    si.crop_x, si.crop_y, si.crop_zoom, si.caption, si.z_index,
                    p.thumb_key, p.file_name, p.width, p.height, p.aspect_ratio,
                    p.dominant_hex, p.focal_x, p.focal_y
             FROM spread_items si
             JOIN photos p ON p.id = si.photo_id
             WHERE si.spread_id = ?1
             ORDER BY si.z_index ASC, si.id ASC",
        )?;
        let rows = stmt.query_map(params![spread.id], |r| {
            Ok(SpreadItemRecord {
                id: r.get(0)?,
                spread_id: r.get(1)?,
                photo_id: r.get(2)?,
                side: r.get(3)?,
                x_mm: r.get(4)?,
                y_mm: r.get(5)?,
                width_mm: r.get(6)?,
                height_mm: r.get(7)?,
                sizing_mode: r.get(8)?,
                short_edge_mm: r.get(9)?,
                crop_x: r.get(10)?,
                crop_y: r.get(11)?,
                crop_zoom: r.get(12)?,
                caption: r.get(13)?,
                z_index: r.get(14)?,
                thumb_key: r.get(15)?,
                file_name: r.get(16)?,
                photo_width: r.get(17)?,
                photo_height: r.get(18)?,
                aspect_ratio: r.get(19)?,
                dominant_hex: r.get(20)?,
                focal_x: r.get(21)?,
                focal_y: r.get(22)?,
            })
        })?;
        for r in rows {
            spread.items.push(r?);
        }
    }

    Ok(spreads)
}

struct CandidatePhoto {
    id: i64,
    aspect_ratio: f64,
    focal_x: f64,
    focal_y: f64,
    dominant_hue: f64,
    warmth: f64,
    busyness: f64,
    event_title: Option<String>,
    primary_tag: Option<String>,
}

fn choose_template_for_count(count: usize, photos: &[&CandidatePhoto]) -> &'static str {
    match count {
        0 | 1 => "single",
        2 => {
            let avg_ar: f64 =
                photos.iter().map(|p| p.aspect_ratio).sum::<f64>() / photos.len().max(1) as f64;
            if avg_ar >= 1.15 {
                "two_stack"
            } else {
                "two_side"
            }
        }
        3 => {
            let first_portrait = photos.first().map(|p| p.aspect_ratio < 0.95).unwrap_or(false);
            if first_portrait {
                "three_hero_left"
            } else {
                "three_hero_top"
            }
        }
        _ => "four_grid",
    }
}

/// Automatically groups an album's curated photos into facing spreads by `time`, `harmony`, or `theme`.
/// `layout_mode`: `"uniform_prints"` (fixed physical print sizes) or `"templates"` (adaptive page templates).
pub fn auto_layout_album(
    db: &Db,
    album_id: i64,
    strategy: &str,
    max_per_page: usize,
    layout_mode: Option<&str>,
) -> AppResult<Vec<SpreadRecord>> {
    let album = load_album(db, album_id)?;
    let per_page = max_per_page.clamp(1, 4);
    let use_uniform = layout_mode.unwrap_or("uniform_prints") == "uniform_prints";

    let mut candidates: Vec<CandidatePhoto> = {
        let conn = db.conn.lock().map_err(|e| AppError::Message(e.to_string()))?;
        let mut stmt = conn.prepare(
            "SELECT p.id, p.aspect_ratio, p.focal_x, p.focal_y,
                    p.dominant_hue, p.warmth, p.busyness,
                    (SELECT e.title FROM events e WHERE e.id = p.event_id),
                    (SELECT t.name FROM photo_tags pt JOIN tags t ON t.id = pt.tag_id WHERE pt.photo_id = p.id ORDER BY t.name ASC LIMIT 1)
             FROM album_photos ap
             JOIN photos p ON p.id = ap.photo_id
             WHERE ap.album_id = ?1 AND p.is_hidden = 0
             ORDER BY p.taken_at ASC, p.id ASC",
        )?;
        let rows = stmt.query_map(params![album_id], |r| {
            Ok(CandidatePhoto {
                id: r.get(0)?,
                aspect_ratio: r.get(1)?,
                focal_x: r.get(2)?,
                focal_y: r.get(3)?,
                dominant_hue: r.get(4)?,
                warmth: r.get(5)?,
                busyness: r.get(6)?,
                event_title: r.get(7)?,
                primary_tag: r.get(8)?,
            })
        })?;
        let mut list = Vec::new();
        for r in rows {
            list.push(r?);
        }
        list
    };

    // Group photos according to strategy
    let groups: Vec<(String, Vec<CandidatePhoto>)> = match strategy {
        "harmony" => {
            // Sort by hue spectrum (neutrals together), then warmth, then alternate minimal/busy
            candidates.sort_by(|a, b| {
                let ha = if a.dominant_hue < 0.0 { 400.0 + a.warmth * 50.0 } else { a.dominant_hue };
                let hb = if b.dominant_hue < 0.0 { 400.0 + b.warmth * 50.0 } else { b.dominant_hue };
                ha.partial_cmp(&hb)
                    .unwrap_or(std::cmp::Ordering::Equal)
                    .then_with(|| a.busyness.partial_cmp(&b.busyness).unwrap_or(std::cmp::Ordering::Equal))
            });
            vec![("Color Harmony".to_string(), candidates)]
        }
        "theme" => {
            let mut by_tag: std::collections::BTreeMap<String, Vec<CandidatePhoto>> =
                std::collections::BTreeMap::new();
            for p in candidates {
                let key = p.primary_tag.clone().unwrap_or_else(|| "Untagged".to_string());
                by_tag.entry(key).or_default().push(p);
            }
            by_tag.into_iter().collect()
        }
        _ => {
            // "time": keep chronological order and group by event title
            let mut grouped: Vec<(String, Vec<CandidatePhoto>)> = Vec::new();
            for p in candidates {
                let title = p.event_title.clone().unwrap_or_default();
                if let Some(last) = grouped.last_mut() {
                    if last.0 == title {
                        last.1.push(p);
                        continue;
                    }
                }
                grouped.push((title, vec![p]));
            }
            grouped
        }
    };

    // Rebuild spreads cleanly inside a transaction
    {
        let mut conn = db.conn.lock().map_err(|e| AppError::Message(e.to_string()))?;
        let tx = conn.transaction()?;
        tx.execute("DELETE FROM spreads WHERE album_id = ?1", params![album_id])?;

        let mut spread_pos = 0i32;
        let max_per_spread = per_page * 2;

        for (group_title, group_photos) in groups {
            for chunk in group_photos.chunks(max_per_spread) {
                let split_at = if chunk.len() <= 1 {
                    chunk.len()
                } else {
                    (chunk.len() + 1) / 2
                };
                let left_slice: Vec<&CandidatePhoto> = chunk[..split_at].iter().collect();
                let right_slice: Vec<&CandidatePhoto> = chunk[split_at..].iter().collect();

                let left_tpl = if use_uniform {
                    "uniform_prints"
                } else {
                    choose_template_for_count(left_slice.len(), &left_slice)
                };
                let right_tpl = if use_uniform {
                    "uniform_prints"
                } else {
                    choose_template_for_count(right_slice.len(), &right_slice)
                };

                tx.execute(
                    "INSERT INTO spreads (album_id, position, title, left_template, right_template, background_color)
                     VALUES (?1, ?2, ?3, ?4, ?5, '#f6f4ef')",
                    params![album_id, spread_pos, group_title, left_tpl, right_tpl],
                )?;
                let spread_id = tx.last_insert_rowid();
                spread_pos += 1;

                let left_rects: Vec<RectMm> = if use_uniform {
                    let ars: Vec<f64> = left_slice.iter().map(|p| p.aspect_ratio).collect();
                    layout_uniform_prints_page(&album, "left", &ars)
                } else {
                    let slots = page_template_slots(&album, "left", left_tpl);
                    left_slice
                        .iter()
                        .zip(slots.into_iter())
                        .map(|(photo, slot)| {
                            fit_photo_in_slot(
                                slot,
                                &album.default_sizing_mode,
                                album.default_print_short_mm,
                                photo.aspect_ratio,
                            )
                        })
                        .collect()
                };

                let right_rects: Vec<RectMm> = if use_uniform {
                    let ars: Vec<f64> = right_slice.iter().map(|p| p.aspect_ratio).collect();
                    layout_uniform_prints_page(&album, "right", &ars)
                } else {
                    let slots = page_template_slots(&album, "right", right_tpl);
                    right_slice
                        .iter()
                        .zip(slots.into_iter())
                        .map(|(photo, slot)| {
                            fit_photo_in_slot(
                                slot,
                                &album.default_sizing_mode,
                                album.default_print_short_mm,
                                photo.aspect_ratio,
                            )
                        })
                        .collect()
                };

                let mut z = 0i32;
                for (photo, rect) in left_slice.iter().zip(left_rects.into_iter()) {
                    tx.execute(
                        "INSERT INTO spread_items (
                            spread_id, photo_id, side, x_mm, y_mm, width_mm, height_mm,
                            sizing_mode, short_edge_mm, crop_x, crop_y, crop_zoom, caption, z_index
                         ) VALUES (?1, ?2, 'left', ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 1.0, '', ?11)",
                        params![
                            spread_id,
                            photo.id,
                            rect.x,
                            rect.y,
                            rect.w,
                            rect.h,
                            album.default_sizing_mode,
                            album.default_print_short_mm,
                            photo.focal_x,
                            photo.focal_y,
                            z,
                        ],
                    )?;
                    z += 1;
                }

                for (photo, rect) in right_slice.iter().zip(right_rects.into_iter()) {
                    tx.execute(
                        "INSERT INTO spread_items (
                            spread_id, photo_id, side, x_mm, y_mm, width_mm, height_mm,
                            sizing_mode, short_edge_mm, crop_x, crop_y, crop_zoom, caption, z_index
                         ) VALUES (?1, ?2, 'right', ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 1.0, '', ?11)",
                        params![
                            spread_id,
                            photo.id,
                            rect.x,
                            rect.y,
                            rect.w,
                            rect.h,
                            album.default_sizing_mode,
                            album.default_print_short_mm,
                            photo.focal_x,
                            photo.focal_y,
                            z,
                        ],
                    )?;
                    z += 1;
                }
            }
        }

        tx.commit()?;
    }

    load_album_spreads(db, album_id)
}

/// Automatically inserts newly added photos into an album's spreads according to `sort_by`
/// (defaulting to chronological `taken_at`) and reflows only the affected page(s) in mm.
/// Ensures each photo appears at most once in the album's spreads.
pub fn auto_insert_photos_into_album(
    db: &Db,
    album_id: i64,
    photo_ids: &[i64],
    sort_by: Option<&str>,
) -> AppResult<()> {
    if photo_ids.is_empty() {
        return Ok(());
    }
    let album = load_album(db, album_id)?;
    let max_per_page = 2usize;
    let max_per_spread = max_per_page * 2;
    let desc = matches!(sort_by, Some("date_desc"));

    let mut conn = db.conn.lock().map_err(|e| AppError::Message(e.to_string()))?;
    let tx = conn.transaction()?;

    for &pid in photo_ids {
        // Skip if already placed on a spread in this album
        let already_placed: i64 = tx.query_row(
            "SELECT COUNT(*) FROM spread_items si
             JOIN spreads s ON s.id = si.spread_id
             WHERE s.album_id = ?1 AND si.photo_id = ?2",
            params![album_id, pid],
            |r| r.get(0),
        )?;
        if already_placed > 0 {
            continue;
        }

        let (taken_at, ar, focal_x, focal_y, event_title): (i64, f64, f64, f64, Option<String>) =
            tx.query_row(
                "SELECT p.taken_at, p.aspect_ratio, p.focal_x, p.focal_y,
                        (SELECT e.title FROM events e WHERE e.id = p.event_id)
                 FROM photos p WHERE p.id = ?1",
                params![pid],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )?;

        // Inspect existing spreads (id, position, item_count, min_ts, max_ts)
        let spreads_meta: Vec<(i64, i32, usize, Option<i64>, Option<i64>)> = {
            let mut stmt = tx.prepare(
                "SELECT s.id, s.position,
                        COUNT(si.id),
                        MIN(p.taken_at),
                        MAX(p.taken_at)
                 FROM spreads s
                 LEFT JOIN spread_items si ON si.spread_id = s.id
                 LEFT JOIN photos p ON p.id = si.photo_id
                 WHERE s.album_id = ?1
                 GROUP BY s.id
                 ORDER BY s.position ASC, s.id ASC",
            )?;
            let rows = stmt.query_map(params![album_id], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, i32>(1)?,
                    r.get::<_, i64>(2)? as usize,
                    r.get::<_, Option<i64>>(3)?,
                    r.get::<_, Option<i64>>(4)?,
                ))
            })?;
            let mut list = Vec::new();
            for r in rows {
                list.push(r?);
            }
            list
        };

        // Pick best existing spread by sort order (if it has room), or insert a new spread at the right position
        let mut target_spread_id: Option<i64> = None;
        let mut insert_pos: i32 = spreads_meta.len() as i32;

        if !spreads_meta.is_empty() {
            // Find the position where `taken_at` belongs in current sort order
            for (idx, &(sid, pos, count, min_ts, max_ts)) in spreads_meta.iter().enumerate() {
                let ref_ts = if desc { max_ts } else { min_ts };
                let belongs_before = match ref_ts {
                    Some(ts) => {
                        if desc {
                            taken_at > ts
                        } else {
                            taken_at < ts
                        }
                    }
                    None => false,
                };

                // If photo falls within or right at this spread and it has room, place here!
                let within_span = match (min_ts, max_ts) {
                    (Some(lo), Some(hi)) => taken_at >= lo && taken_at <= hi,
                    (None, None) => true,
                    _ => false,
                };
                if within_span && count < max_per_spread {
                    target_spread_id = Some(sid);
                    break;
                }

                if belongs_before {
                    // Try previous spread if it has room, else this spread if it has room, else insert here
                    if idx > 0 && spreads_meta[idx - 1].2 < max_per_spread {
                        target_spread_id = Some(spreads_meta[idx - 1].0);
                    } else if count < max_per_spread {
                        target_spread_id = Some(sid);
                    } else {
                        insert_pos = pos;
                    }
                    break;
                }
            }

            // If it belongs after all existing spreads, append to last spread if it has room
            if target_spread_id.is_none() && insert_pos == spreads_meta.len() as i32 {
                if let Some(&(last_sid, _, last_cnt, _, _)) = spreads_meta.last() {
                    if last_cnt < max_per_spread {
                        target_spread_id = Some(last_sid);
                    }
                }
            }
        }

        let spread_id = if let Some(sid) = target_spread_id {
            sid
        } else {
            // Shift subsequent spreads down to keep positions clean
            tx.execute(
                "UPDATE spreads SET position = position + 1 WHERE album_id = ?1 AND position >= ?2",
                params![album_id, insert_pos],
            )?;
            tx.execute(
                "INSERT INTO spreads (album_id, position, title, left_template, right_template, background_color)
                 VALUES (?1, ?2, ?3, 'single', 'single', '#f6f4ef')",
                params![album_id, insert_pos, event_title.unwrap_or_default()],
            )?;
            tx.last_insert_rowid()
        };

        // Choose the less crowded side (left first)
        let left_cnt: i64 = tx.query_row(
            "SELECT COUNT(*) FROM spread_items WHERE spread_id = ?1 AND side = 'left'",
            params![spread_id],
            |r| r.get(0),
        )?;
        let right_cnt: i64 = tx.query_row(
            "SELECT COUNT(*) FROM spread_items WHERE spread_id = ?1 AND side = 'right'",
            params![spread_id],
            |r| r.get(0),
        )?;
        let side = if left_cnt <= right_cnt { "left" } else { "right" };

        let next_z: i32 = tx.query_row(
            "SELECT COALESCE(MAX(z_index), -1) + 1 FROM spread_items WHERE spread_id = ?1",
            params![spread_id],
            |r| r.get(0),
        )?;

        tx.execute(
            "INSERT INTO spread_items (
                spread_id, photo_id, side, x_mm, y_mm, width_mm, height_mm,
                sizing_mode, short_edge_mm, crop_x, crop_y, crop_zoom, caption, z_index
             ) VALUES (?1, ?2, ?3, 0, 0, 100, 100, ?4, ?5, ?6, ?7, 1.0, '', ?8)",
            params![
                spread_id,
                pid,
                side,
                album.default_sizing_mode,
                album.default_print_short_mm,
                focal_x,
                focal_y,
                next_z,
            ],
        )?;

        // Reflow all items on that side cleanly in mm
        reflow_side_tx(&tx, &album, spread_id, side, desc)?;
        let _ = ar;
    }

    tx.commit()?;
    Ok(())
}

/// Removes a set of photos from an album's spreads and cleans up emptied spreads.
pub fn remove_photos_from_album_spreads(
    db: &Db,
    album_id: i64,
    photo_ids: &[i64],
) -> AppResult<()> {
    if photo_ids.is_empty() {
        return Ok(());
    }
    let album = load_album(db, album_id)?;
    let mut conn = db.conn.lock().map_err(|e| AppError::Message(e.to_string()))?;
    let tx = conn.transaction()?;

    let mut touched_sides: Vec<(i64, String)> = Vec::new();
    for &pid in photo_ids {
        let mut stmt = tx.prepare(
            "SELECT si.spread_id, si.side
             FROM spread_items si
             JOIN spreads s ON s.id = si.spread_id
             WHERE s.album_id = ?1 AND si.photo_id = ?2",
        )?;
        let rows = stmt.query_map(params![album_id, pid], |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
        })?;
        for r in rows {
            let pair = r?;
            if !touched_sides.contains(&pair) {
                touched_sides.push(pair);
            }
        }
        drop(stmt);

        tx.execute(
            "DELETE FROM spread_items
             WHERE photo_id = ?1
               AND spread_id IN (SELECT id FROM spreads WHERE album_id = ?2)",
            params![pid, album_id],
        )?;
    }

    for (sid, side) in touched_sides {
        let remaining: i64 = tx.query_row(
            "SELECT COUNT(*) FROM spread_items WHERE spread_id = ?1",
            params![sid],
            |r| r.get(0),
        )?;
        if remaining == 0 {
            tx.execute("DELETE FROM spreads WHERE id = ?1", params![sid])?;
        } else {
            reflow_side_tx(&tx, &album, sid, &side, false)?;
        }
    }

    // Re-pack spread positions densely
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
    {
        let mut upd = tx.prepare("UPDATE spreads SET position = ?1 WHERE id = ?2")?;
        for (idx, id) in ids.into_iter().enumerate() {
            upd.execute(params![idx as i32, id])?;
        }
    }

    tx.commit()?;
    Ok(())
}

/// Applies a page template to all items on one side of a spread inside an open transaction.
pub fn apply_page_template_tx(
    tx: &rusqlite::Transaction<'_>,
    album: &AlbumRecord,
    spread_id: i64,
    side: &str,
    template: &str,
) -> AppResult<()> {
    if side == "right" {
        tx.execute(
            "UPDATE spreads SET right_template = ?1 WHERE id = ?2",
            params![template, spread_id],
        )?;
    } else {
        tx.execute(
            "UPDATE spreads SET left_template = ?1 WHERE id = ?2",
            params![template, spread_id],
        )?;
    }

    let items: Vec<(i64, String, f64, f64)> = {
        let mut stmt = tx.prepare(
            "SELECT si.id, si.sizing_mode, si.short_edge_mm, p.aspect_ratio
             FROM spread_items si
             JOIN photos p ON p.id = si.photo_id
             WHERE si.spread_id = ?1 AND si.side = ?2
             ORDER BY si.z_index ASC, si.id ASC",
        )?;
        let rows = stmt.query_map(params![spread_id, side], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
        })?;
        let mut list = Vec::new();
        for r in rows {
            list.push(r?);
        }
        list
    };

    if items.is_empty() {
        return Ok(());
    }

    if template == "uniform_prints" {
        let ars: Vec<f64> = items.iter().map(|i| i.3).collect();
        let rects = layout_uniform_prints_page(album, side, &ars);
        let mode = if album.default_sizing_mode == "fit_short_edge" {
            "fit_short_edge"
        } else {
            "exact"
        };
        let short_mm = album.default_print_short_mm.max(20.0);
        let mut upd = tx.prepare(
            "UPDATE spread_items
             SET x_mm = ?1, y_mm = ?2, width_mm = ?3, height_mm = ?4,
                 sizing_mode = ?5, short_edge_mm = ?6,
                 crop_zoom = CASE WHEN ?5 = 'fit_short_edge' THEN 1.0 ELSE crop_zoom END,
                 z_index = ?7
             WHERE id = ?8",
        )?;
        for (idx, ((item_id, _, _, _), rect)) in items.into_iter().zip(rects.into_iter()).enumerate()
        {
            upd.execute(params![
                rect.x,
                rect.y,
                rect.w,
                rect.h,
                mode,
                short_mm,
                idx as i32,
                item_id,
            ])?;
        }
        return Ok(());
    }

    let slots = page_template_slots(album, side, template);
    if !slots.is_empty() {
        let mut upd = tx.prepare(
            "UPDATE spread_items SET x_mm = ?1, y_mm = ?2, width_mm = ?3, height_mm = ?4, z_index = ?5 WHERE id = ?6",
        )?;
        for (idx, (item_id, mode, short_mm, ar)) in items.into_iter().enumerate() {
            let slot = slots[idx % slots.len()];
            let rect = fit_photo_in_slot(slot, &mode, short_mm, ar);
            upd.execute(params![rect.x, rect.y, rect.w, rect.h, idx as i32, item_id])?;
        }
    }
    Ok(())
}

pub fn balanced_page_counts(total: usize, max_per_page: usize) -> Vec<usize> {
    if total == 0 {
        return Vec::new();
    }
    let cap = max_per_page.clamp(1, 4);
    let pages = (total + cap - 1) / cap;
    let base = total / pages;
    let rem = total % pages;
    (0..pages)
        .map(|i| if i < rem { base + 1 } else { base })
        .collect()
}

fn choose_template_for_ars(ars: &[f64]) -> &'static str {
    match ars.len() {
        0 | 1 => "single",
        2 => {
            let avg_ar = ars.iter().sum::<f64>() / 2.0;
            if avg_ar >= 1.15 {
                "two_stack"
            } else {
                "two_side"
            }
        }
        3 => {
            if ars[0] < 0.95 {
                "three_hero_left"
            } else {
                "three_hero_top"
            }
        }
        _ => "four_grid",
    }
}

/// Rebalances all placed photos across spreads evenly (preserving their current visual order,
/// captions, crops, and existing spread metadata), optionally appending unplaced album photos.
pub fn rebalance_album_spreads(
    db: &Db,
    album_id: i64,
    max_per_page: usize,
    layout_mode: &str,
    include_unplaced: bool,
) -> AppResult<Vec<SpreadRecord>> {
    let album = load_album(db, album_id)?;
    let existing_spreads = load_album_spreads(db, album_id)?;
    let use_uniform = layout_mode == "uniform_prints";

    struct OrderedEntry {
        photo_id: i64,
        aspect_ratio: f64,
        crop_x: f64,
        crop_y: f64,
        crop_zoom: f64,
        caption: String,
    }

    let mut ordered: Vec<OrderedEntry> = Vec::new();
    let mut seen_ids = std::collections::HashSet::new();

    for sp in &existing_spreads {
        for side in ["left", "right"] {
            let mut side_items: Vec<&SpreadItemRecord> =
                sp.items.iter().filter(|it| it.side == side).collect();
            side_items.sort_by_key(|it| (it.z_index, it.id));
            for it in side_items {
                if seen_ids.insert(it.photo_id) {
                    ordered.push(OrderedEntry {
                        photo_id: it.photo_id,
                        aspect_ratio: it.aspect_ratio,
                        crop_x: it.crop_x,
                        crop_y: it.crop_y,
                        crop_zoom: it.crop_zoom,
                        caption: it.caption.clone(),
                    });
                }
            }
        }
        // Any non-left/right items (e.g. "full")
        for it in &sp.items {
            if it.side != "left" && it.side != "right" && seen_ids.insert(it.photo_id) {
                ordered.push(OrderedEntry {
                    photo_id: it.photo_id,
                    aspect_ratio: it.aspect_ratio,
                    crop_x: it.crop_x,
                    crop_y: it.crop_y,
                    crop_zoom: it.crop_zoom,
                    caption: it.caption.clone(),
                });
            }
        }
    }

    if include_unplaced {
        let conn = db.conn.lock().map_err(|e| AppError::Message(e.to_string()))?;
        let mut stmt = conn.prepare(
            "SELECT p.id, p.aspect_ratio, p.focal_x, p.focal_y
             FROM album_photos ap
             JOIN photos p ON p.id = ap.photo_id
             WHERE ap.album_id = ?1 AND p.is_hidden = 0
             ORDER BY p.taken_at ASC, p.id ASC",
        )?;
        let rows = stmt.query_map(params![album_id], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, f64>(1)?,
                r.get::<_, f64>(2)?,
                r.get::<_, f64>(3)?,
            ))
        })?;
        for r in rows {
            let (pid, ar, fx, fy) = r?;
            if seen_ids.insert(pid) {
                ordered.push(OrderedEntry {
                    photo_id: pid,
                    aspect_ratio: ar,
                    crop_x: fx,
                    crop_y: fy,
                    crop_zoom: 1.0,
                    caption: String::new(),
                });
            }
        }
    }

    if ordered.is_empty() {
        return load_album_spreads(db, album_id);
    }

    let page_counts = balanced_page_counts(ordered.len(), max_per_page);
    let mut pages: Vec<Vec<&OrderedEntry>> = Vec::with_capacity(page_counts.len());
    let mut cursor = 0usize;
    for cnt in page_counts {
        pages.push(ordered[cursor..cursor + cnt].iter().collect());
        cursor += cnt;
    }

    {
        let mut conn = db.conn.lock().map_err(|e| AppError::Message(e.to_string()))?;
        let tx = conn.transaction()?;
        tx.execute("DELETE FROM spreads WHERE album_id = ?1", params![album_id])?;

        let num_spreads = (pages.len() + 1) / 2;
        for sp_idx in 0..num_spreads {
            let left_items = &pages[sp_idx * 2];
            let right_items: &[&OrderedEntry] = if sp_idx * 2 + 1 < pages.len() {
                &pages[sp_idx * 2 + 1]
            } else {
                &[]
            };

            let left_ars: Vec<f64> = left_items.iter().map(|e| e.aspect_ratio).collect();
            let right_ars: Vec<f64> = right_items.iter().map(|e| e.aspect_ratio).collect();

            let left_tpl = if use_uniform {
                "uniform_prints"
            } else {
                choose_template_for_ars(&left_ars)
            };
            let right_tpl = if use_uniform {
                "uniform_prints"
            } else {
                choose_template_for_ars(&right_ars)
            };

            let (title, bg) = existing_spreads
                .get(sp_idx)
                .map(|s| (s.title.clone(), s.background_color.clone()))
                .unwrap_or_else(|| (String::new(), "#f6f4ef".to_string()));

            tx.execute(
                "INSERT INTO spreads (album_id, position, title, left_template, right_template, background_color)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![album_id, sp_idx as i32, title, left_tpl, right_tpl, bg],
            )?;
            let spread_id = tx.last_insert_rowid();

            for (side, entries, tpl, ars) in [
                ("left", left_items.as_slice(), left_tpl, left_ars.as_slice()),
                ("right", right_items, right_tpl, right_ars.as_slice()),
            ] {
                if entries.is_empty() {
                    continue;
                }
                let rects: Vec<RectMm> = if use_uniform {
                    layout_uniform_prints_page(&album, side, ars)
                } else {
                    let slots = page_template_slots(&album, side, tpl);
                    entries
                        .iter()
                        .enumerate()
                        .map(|(i, e)| {
                            fit_photo_in_slot(
                                slots[i % slots.len()],
                                &album.default_sizing_mode,
                                album.default_print_short_mm,
                                e.aspect_ratio,
                            )
                        })
                        .collect()
                };
                for (z, (entry, rect)) in entries.iter().zip(rects.into_iter()).enumerate() {
                    let zoom = if album.default_sizing_mode == "fit_short_edge" {
                        1.0
                    } else {
                        entry.crop_zoom
                    };
                    tx.execute(
                        "INSERT INTO spread_items (
                            spread_id, photo_id, side, x_mm, y_mm, width_mm, height_mm,
                            sizing_mode, short_edge_mm, crop_x, crop_y, crop_zoom, caption, z_index
                         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
                        params![
                            spread_id,
                            entry.photo_id,
                            side,
                            rect.x,
                            rect.y,
                            rect.w,
                            rect.h,
                            album.default_sizing_mode,
                            album.default_print_short_mm,
                            entry.crop_x,
                            entry.crop_y,
                            zoom,
                            entry.caption,
                            z as i32,
                        ],
                    )?;
                }
            }
        }
        tx.commit()?;
    }

    load_album_spreads(db, album_id)
}

/// Moves a placed spread item to another spread/side.
/// - `mode == "keep"`: places the item on `(target_spread_id, target_side)` while keeping all
///   other photos on their pages, then cleanly reflows both source and target pages.
/// - `mode == "shift"`: inserts the item into `(target_spread_id, target_side)` and ripples/shifts
///   other photos across pages so non-empty pages preserve their photo counts.
pub fn move_spread_item(
    db: &Db,
    album_id: i64,
    item_id: i64,
    target_spread_id: i64,
    target_side: &str,
    mode: &str,
) -> AppResult<Vec<SpreadRecord>> {
    let target_side = if target_side == "right" { "right" } else { "left" };
    let album = load_album(db, album_id)?;
    let spreads = load_album_spreads(db, album_id)?;

    let Some(src_spread) = spreads
        .iter()
        .find(|s| s.items.iter().any(|i| i.id == item_id))
    else {
        return Ok(spreads);
    };
    let Some(src_item) = src_spread.items.iter().find(|i| i.id == item_id) else {
        return Ok(spreads);
    };
    if !spreads.iter().any(|s| s.id == target_spread_id) {
        return Err(AppError::Message("Target spread not found".into()));
    }
    if src_spread.id == target_spread_id && src_item.side == target_side {
        return Ok(spreads);
    }

    let mut conn = db.conn.lock().map_err(|e| AppError::Message(e.to_string()))?;
    let tx = conn.transaction()?;

    if mode != "shift" {
        // Keep others: move item to target page, reflow source & target pages
        let next_z: i32 = tx.query_row(
            "SELECT COALESCE(MAX(z_index), -1) + 1 FROM spread_items WHERE spread_id = ?1 AND side = ?2",
            params![target_spread_id, target_side],
            |r| r.get(0),
        )?;
        tx.execute(
            "UPDATE spread_items SET spread_id = ?1, side = ?2, z_index = ?3 WHERE id = ?4",
            params![target_spread_id, target_side, next_z, item_id],
        )?;

        let src_tpl = if src_item.side == "right" {
            &src_spread.right_template
        } else {
            &src_spread.left_template
        };
        let tgt_spread = spreads.iter().find(|s| s.id == target_spread_id).unwrap();
        let tgt_tpl = if target_side == "right" {
            &tgt_spread.right_template
        } else {
            &tgt_spread.left_template
        };

        // Preserve uniform_prints if already set, otherwise pick best template for new count
        let reflow_one = |sid: i64, side: &str, cur_tpl: &str| -> AppResult<()> {
            let ars: Vec<f64> = {
                let mut stmt = tx.prepare(
                    "SELECT p.aspect_ratio FROM spread_items si
                     JOIN photos p ON p.id = si.photo_id
                     WHERE si.spread_id = ?1 AND si.side = ?2
                     ORDER BY si.z_index ASC, si.id ASC",
                )?;
                let rows = stmt.query_map(params![sid, side], |r| r.get(0))?;
                let mut out = Vec::new();
                for r in rows {
                    out.push(r?);
                }
                out
            };
            if ars.is_empty() {
                return Ok(());
            }
            let next_tpl = if cur_tpl == "uniform_prints" {
                "uniform_prints"
            } else {
                choose_template_for_ars(&ars)
            };
            apply_page_template_tx(&tx, &album, sid, side, next_tpl)
        };

        reflow_one(src_spread.id, &src_item.side, src_tpl)?;
        reflow_one(target_spread_id, target_side, tgt_tpl)?;
    } else {
        // Shift/ripple others across pages while preserving each page's item count
        struct PageSlot {
            spread_id: i64,
            side: &'static str,
            template: String,
            item_ids: Vec<i64>,
        }

        let mut pages: Vec<PageSlot> = Vec::with_capacity(spreads.len() * 2);
        for sp in &spreads {
            for side in ["left", "right"] {
                let mut side_items: Vec<&SpreadItemRecord> =
                    sp.items.iter().filter(|it| it.side == side).collect();
                side_items.sort_by_key(|it| (it.z_index, it.id));
                let tpl = if side == "right" {
                    sp.right_template.clone()
                } else {
                    sp.left_template.clone()
                };
                pages.push(PageSlot {
                    spread_id: sp.id,
                    side,
                    template: tpl,
                    item_ids: side_items.into_iter().map(|i| i.id).collect(),
                });
            }
        }

        let src_page_idx = pages
            .iter()
            .position(|p| p.spread_id == src_spread.id && p.side == src_item.side)
            .unwrap();
        let tgt_page_idx = pages
            .iter()
            .position(|p| p.spread_id == target_spread_id && p.side == target_side)
            .unwrap();

        let mut counts: Vec<usize> = pages.iter().map(|p| p.item_ids.len()).collect();
        let mut flat: Vec<i64> = Vec::new();
        let mut page_starts: Vec<usize> = Vec::with_capacity(pages.len());
        for p in &pages {
            page_starts.push(flat.len());
            flat.extend_from_slice(&p.item_ids);
        }

        if let Some(flat_src_pos) = flat.iter().position(|&id| id == item_id) {
            flat.remove(flat_src_pos);
            if counts[tgt_page_idx] == 0 {
                // Target page was empty: transfer 1 slot from source page to target page
                counts[src_page_idx] = counts[src_page_idx].saturating_sub(1);
                counts[tgt_page_idx] = 1;
                let insert_at: usize = counts[..tgt_page_idx].iter().sum();
                flat.insert(insert_at.min(flat.len()), item_id);
            } else if tgt_page_idx < src_page_idx {
                // Moving earlier: insert at start of target page, rippling later items forward
                let insert_at = page_starts[tgt_page_idx].min(flat.len());
                flat.insert(insert_at, item_id);
            } else {
                // Moving later: insert at end of target page, pulling intermediate items backward
                let tgt_end_before_remove = page_starts[tgt_page_idx] + counts[tgt_page_idx];
                let insert_at = tgt_end_before_remove.saturating_sub(1).min(flat.len());
                flat.insert(insert_at, item_id);
            }
        }

        let mut cursor = 0usize;
        for (p_idx, page) in pages.iter().enumerate() {
            let cnt = counts[p_idx];
            let slice = &flat[cursor..cursor + cnt];
            cursor += cnt;
            let changed = slice != page.item_ids.as_slice();
            for (z, &iid) in slice.iter().enumerate() {
                tx.execute(
                    "UPDATE spread_items SET spread_id = ?1, side = ?2, z_index = ?3 WHERE id = ?4",
                    params![page.spread_id, page.side, z as i32, iid],
                )?;
            }
            if changed && !slice.is_empty() {
                let ars: Vec<f64> = {
                    let mut stmt = tx.prepare(
                        "SELECT p.aspect_ratio FROM spread_items si
                         JOIN photos p ON p.id = si.photo_id
                         WHERE si.spread_id = ?1 AND si.side = ?2
                         ORDER BY si.z_index ASC, si.id ASC",
                    )?;
                    let rows = stmt.query_map(params![page.spread_id, page.side], |r| r.get(0))?;
                    let mut out = Vec::new();
                    for r in rows {
                        out.push(r?);
                    }
                    out
                };
                let next_tpl = if page.template == "uniform_prints" {
                    "uniform_prints"
                } else {
                    choose_template_for_ars(&ars)
                };
                apply_page_template_tx(&tx, &album, page.spread_id, page.side, next_tpl)?;
            }
        }
    }

    tx.commit()?;
    drop(conn);
    load_album_spreads(db, album_id)
}

fn reflow_side_tx(
    tx: &rusqlite::Transaction<'_>,
    album: &AlbumRecord,
    spread_id: i64,
    side: &str,
    desc: bool,
) -> AppResult<()> {
    let cur_tpl: String = tx.query_row(
        if side == "right" {
            "SELECT right_template FROM spreads WHERE id = ?1"
        } else {
            "SELECT left_template FROM spreads WHERE id = ?1"
        },
        params![spread_id],
        |r| r.get(0),
    )?;

    let order = if desc {
        "ORDER BY p.taken_at DESC, si.id ASC"
    } else {
        "ORDER BY p.taken_at ASC, si.id ASC"
    };
    let sql = format!(
        "SELECT si.id, p.aspect_ratio
         FROM spread_items si
         JOIN photos p ON p.id = si.photo_id
         WHERE si.spread_id = ?1 AND si.side = ?2
         {}",
        order
    );
    let items: Vec<(i64, f64)> = {
        let mut stmt = tx.prepare(&sql)?;
        let rows = stmt.query_map(params![spread_id, side], |r| Ok((r.get(0)?, r.get(1)?)))?;
        let mut list = Vec::new();
        for r in rows {
            list.push(r?);
        }
        list
    };

    if items.is_empty() {
        return Ok(());
    }

    // Update z_index to match chronological order before applying template
    {
        let mut z_upd = tx.prepare("UPDATE spread_items SET z_index = ?1 WHERE id = ?2")?;
        for (idx, (iid, _)) in items.iter().enumerate() {
            z_upd.execute(params![idx as i32, iid])?;
        }
    }

    let ars: Vec<f64> = items.iter().map(|i| i.1).collect();
    let tpl = if cur_tpl == "uniform_prints" {
        "uniform_prints"
    } else {
        choose_template_for_ars(&ars)
    };

    apply_page_template_tx(tx, album, spread_id, side, tpl)
}

/// Returns the current spread (plus previous & next spread) for every album where `photo_id` is placed.
pub fn get_photo_album_contexts(
    db: &Db,
    photo_id: i64,
) -> AppResult<Vec<PhotoAlbumSpreadContext>> {
    let album_ids: Vec<i64> = {
        let conn = db.conn.lock().map_err(|e| AppError::Message(e.to_string()))?;
        let mut stmt = conn.prepare(
            "SELECT DISTINCT s.album_id
             FROM spread_items si
             JOIN spreads s ON s.id = si.spread_id
             WHERE si.photo_id = ?1",
        )?;
        let rows = stmt.query_map(params![photo_id], |r| r.get(0))?;
        let mut list = Vec::new();
        for r in rows {
            list.push(r?);
        }
        list
    };

    let mut contexts = Vec::new();
    for aid in album_ids {
        let album = load_album(db, aid)?;
        let spreads = load_album_spreads(db, aid)?;
        if let Some(idx) = spreads
            .iter()
            .position(|sp| sp.items.iter().any(|it| it.photo_id == photo_id))
        {
            let prev_spread = if idx > 0 {
                Some(spreads[idx - 1].clone())
            } else {
                None
            };
            let next_spread = if idx + 1 < spreads.len() {
                Some(spreads[idx + 1].clone())
            } else {
                None
            };
            contexts.push(PhotoAlbumSpreadContext {
                album_id: album.id,
                album_name: album.name,
                accent_color: album.accent_color,
                page_width_mm: album.page_width_mm,
                page_height_mm: album.page_height_mm,
                current_spread: spreads[idx].clone(),
                prev_spread,
                next_spread,
            });
        }
    }

    Ok(contexts)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn computes_exact_vs_fit_short_edge_mm() {
        // Exact mode returns exact slot
        let (w, h) = compute_print_dims_mm("exact", 100.0, 1.5, 100.0, 150.0);
        assert_eq!((w, h), (100.0, 150.0));

        // Fit short edge for 3:2 landscape with 100mm short edge -> 150 x 100 mm
        let (w2, h2) = compute_print_dims_mm("fit_short_edge", 100.0, 1.5, 180.0, 180.0);
        assert_eq!((w2, h2), (150.0, 100.0));

        // Fit short edge for 2:3 portrait with 100mm short edge -> 100 x 150 mm
        let (w3, h3) = compute_print_dims_mm("fit_short_edge", 100.0, 2.0 / 3.0, 180.0, 180.0);
        assert_eq!((w3, h3), (100.0, 150.0));

        // Fit short edge scales down proportionally if it exceeds page slot bounds
        let (w4, h4) = compute_print_dims_mm("fit_short_edge", 100.0, 2.0, 160.0, 160.0);
        assert_eq!((w4, h4), (160.0, 80.0));
    }

    fn sample_25x25_album() -> AlbumRecord {
        AlbumRecord {
            id: 1,
            name: "Test 25x25".into(),
            description: String::new(),
            accent_color: "#e59352".into(),
            page_width_mm: 250.0,
            page_height_mm: 250.0,
            margin_mm: 15.0,
            gutter_mm: 10.0,
            default_sizing_mode: "exact".into(),
            default_print_short_mm: 90.0,
            default_print_long_mm: 130.0,
            target_photo_count: 0,
            created_at: 0,
            updated_at: 0,
            photo_count: 0,
            placed_count: 0,
        }
    }

    #[test]
    fn uniform_prints_9x13_on_25x25_album() {
        let album = sample_25x25_album();

        // 2 landscape 9x13 cm prints -> stacked vertically, zero overlap, exact 130x90 mm
        let r2_land = layout_uniform_prints_page(&album, "left", &[1.5, 1.5]);
        assert_eq!(r2_land.len(), 2);
        assert_eq!((r2_land[0].w, r2_land[0].h), (130.0, 90.0));
        assert_eq!((r2_land[1].w, r2_land[1].h), (130.0, 90.0));
        assert_eq!(score_print_layout(&r2_land).0, 0.0);

        // 2 portrait 9x13 cm prints -> side-by-side, zero overlap, exact 90x130 mm
        let r2_port = layout_uniform_prints_page(&album, "left", &[0.67, 0.67]);
        assert_eq!((r2_port[0].w, r2_port[0].h), (90.0, 130.0));
        assert_eq!((r2_port[1].w, r2_port[1].h), (90.0, 130.0));
        assert_eq!(score_print_layout(&r2_port).0, 0.0);

        // 1 portrait + 2 landscape -> fits in 220x220 with ZERO overlap
        let r3_mix = layout_uniform_prints_page(&album, "left", &[0.67, 1.5, 1.5]);
        assert_eq!(r3_mix.len(), 3);
        assert_eq!(score_print_layout(&r3_mix).0, 0.0);

        // 4 landscape 130x90 -> stays inside margins [15, 235] with slight symmetric horizontal overlap
        let r4_land = layout_uniform_prints_page(&album, "left", &[1.5, 1.5, 1.5, 1.5]);
        assert_eq!(r4_land.len(), 4);
        for r in &r4_land {
            assert_eq!((r.w, r.h), (130.0, 90.0));
            assert!(r.x >= 15.0 && r.x + r.w <= 235.01);
            assert!(r.y >= 15.0 && r.y + r.h <= 235.01);
        }
        assert!(score_print_layout(&r4_land).0 > 0.0);
    }

    #[test]
    fn balanced_page_counts_distributes_evenly() {
        assert_eq!(balanced_page_counts(10, 3), vec![3, 3, 2, 2]);
        assert_eq!(balanced_page_counts(13, 4), vec![4, 3, 3, 3]);
        assert_eq!(balanced_page_counts(4, 2), vec![2, 2]);
        assert_eq!(balanced_page_counts(0, 2), Vec::<usize>::new());
    }
}
