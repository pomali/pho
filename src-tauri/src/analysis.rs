use image::DynamicImage;

#[derive(Debug, Clone)]
pub struct ImageAnalysis {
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
}

/// Computes a 64-bit difference hash (dHash) from a 9x8 grayscale downsample -> 16-char hex.
pub fn compute_dhash(img: &DynamicImage) -> String {
    let small = img
        .resize_exact(9, 8, image::imageops::FilterType::Triangle)
        .to_luma8();
    let raw = small.as_raw();
    let mut hash: u64 = 0;
    for y in 0..8usize {
        let row = y * 9;
        for x in 0..8usize {
            if raw[row + x] < raw[row + x + 1] {
                hash |= 1u64 << (y * 8 + x);
            }
        }
    }
    format!("{:016x}", hash)
}

/// Fast, deterministic classical image analysis designed to run in ~2–4ms per thumbnail.
pub fn analyze_image(img: &DynamicImage) -> ImageAnalysis {
    // 1. Sharpness & busyness & focal center on a 256px grayscale grid
    let gray_small = img.thumbnail(256, 256).to_luma8();
    let (gw, gh) = gray_small.dimensions();
    let (sharpness, busyness, focal_x, focal_y) = compute_structure_metrics(&gray_small, gw, gh);

    // 2. Color palette, hue, warmth, brightness, saturation on a 96px RGB grid
    let rgb_small = img.thumbnail(96, 96).to_rgb8();
    let (dominant_hex, palette, dominant_hue, color_family, warmth, brightness, saturation) =
        compute_color_metrics(&rgb_small);

    // 3. 64-bit dHash perceptual hash for near-duplicate & visual similarity
    let phash = compute_dhash(img);

    ImageAnalysis {
        dominant_hex,
        palette,
        dominant_hue,
        color_family,
        warmth,
        brightness,
        saturation,
        sharpness,
        busyness,
        focal_x,
        focal_y,
        phash,
    }
}

fn compute_structure_metrics(
    gray: &image::GrayImage,
    w: u32,
    h: u32,
) -> (f64, f64, f64, f64) {
    if w < 3 || h < 3 {
        return (0.5, 0.5, 0.5, 0.5);
    }

    let raw = gray.as_raw();
    let stride = w as usize;
    let inner_w = (w - 2) as usize;
    let inner_h = (h - 2) as usize;
    let n = (inner_w * inner_h) as f64;

    let mut lap_sum = 0.0_f64;
    let mut lap_sq_sum = 0.0_f64;
    let mut grad_sum = 0.0_f64;

    let mut grad_weights = Vec::with_capacity(inner_w * inner_h);

    for y in 1..(h as usize - 1) {
        let row_above = (y - 1) * stride;
        let row_curr = y * stride;
        let row_below = (y + 1) * stride;

        for x in 1..(w as usize - 1) {
            let tl = raw[row_above + x - 1] as f64;
            let t = raw[row_above + x] as f64;
            let tr = raw[row_above + x + 1] as f64;
            let l = raw[row_curr + x - 1] as f64;
            let c = raw[row_curr + x] as f64;
            let r = raw[row_curr + x + 1] as f64;
            let bl = raw[row_below + x - 1] as f64;
            let b = raw[row_below + x] as f64;
            let br = raw[row_below + x + 1] as f64;

            // 4-neighbor Laplacian for sharpness
            let lap = t + b + l + r - 4.0 * c;
            lap_sum += lap;
            lap_sq_sum += lap * lap;

            // Sobel gradient magnitude for visual busyness & focal center
            let gx = -tl + tr - 2.0 * l + 2.0 * r - bl + br;
            let gy = -tl - 2.0 * t - tr + bl + 2.0 * b + br;
            let gmag = (gx * gx + gy * gy).sqrt();
            grad_sum += gmag;
            grad_weights.push((x as f64 / w as f64, y as f64 / h as f64, gmag));
        }
    }

    // Laplacian variance -> normalized sharpness [0.0, 1.0]
    let lap_mean = lap_sum / n;
    let lap_var = (lap_sq_sum / n - lap_mean * lap_mean).max(0.0);
    // Typical photographic thumbnails have lap_var in ~20 (blurry) to ~2500+ (very crisp)
    let sharpness = ((lap_var + 1.0).ln() / 7.8).clamp(0.0, 1.0);

    // Mean Sobel magnitude -> normalized visual busyness [0.0, 1.0]
    let mean_grad = grad_sum / n;
    let busyness = (mean_grad / 160.0).clamp(0.0, 1.0);

    // Focal center: weighted center of mass of top salient gradients (above 1.5x mean)
    let threshold = mean_grad * 1.5;
    let mut wx = 0.0_f64;
    let mut wy = 0.0_f64;
    let mut wsum = 0.0_f64;

    for &(nx, ny, g) in &grad_weights {
        if g > threshold {
            // Slight central prior dampens corner frame noise
            let weight = g * g;
            wx += nx * weight;
            wy += ny * weight;
            wsum += weight;
        }
    }

    let (focal_x, focal_y) = if wsum > 1e-6 {
        ((wx / wsum).clamp(0.0, 1.0), (wy / wsum).clamp(0.0, 1.0))
    } else {
        (0.5, 0.5)
    };

    (sharpness, busyness, focal_x, focal_y)
}

#[derive(Default, Clone)]
struct ColorBucket {
    weight: f64,
    r_sum: f64,
    g_sum: f64,
    b_sum: f64,
}

fn compute_color_metrics(
    rgb: &image::RgbImage,
) -> (String, Vec<String>, f64, String, f64, f64, f64) {
    let (w, h) = rgb.dimensions();
    let total_px = (w * h).max(1) as f64;

    // 12 hue buckets (30 deg each) + 1 neutral bucket (index 12)
    let mut buckets = vec![ColorBucket::default(); 13];

    let mut lum_sum = 0.0_f64;
    let mut sat_sum = 0.0_f64;
    let mut warm_sum = 0.0_f64;
    let mut warm_weight = 0.0_f64;

    for pixel in rgb.pixels() {
        let r = pixel[0] as f64 / 255.0;
        let g = pixel[1] as f64 / 255.0;
        let b = pixel[2] as f64 / 255.0;

        let lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        lum_sum += lum;

        let (hue, sat, val) = rgb_to_hsv(r, g, b);
        sat_sum += sat;

        // Warmth: red/orange/yellow positive, cyan/blue negative
        let pixel_warmth = (r - b) * 0.75 + (g - b) * 0.25;
        let w_factor = 0.25 + sat * 0.75;
        warm_sum += pixel_warmth * w_factor;
        warm_weight += w_factor;

        // Bucket assignment: low saturation or extreme dark/bright goes to neutral
        if sat < 0.14 || val < 0.10 || (val > 0.94 && sat < 0.22) {
            let bkt = &mut buckets[12];
            bkt.weight += 0.35; // Downweight neutral slightly so chromatic subjects register
            bkt.r_sum += r * 0.35;
            bkt.g_sum += g * 0.35;
            bkt.b_sum += b * 0.35;
        } else {
            let idx = ((hue / 30.0).floor() as usize) % 12;
            let weight = 0.4 + sat * 1.2 * (1.0 - (lum - 0.5).abs());
            let bkt = &mut buckets[idx];
            bkt.weight += weight;
            bkt.r_sum += r * weight;
            bkt.g_sum += g * weight;
            bkt.b_sum += b * weight;
        }
    }

    let brightness = (lum_sum / total_px).clamp(0.0, 1.0);
    let saturation = (sat_sum / total_px).clamp(0.0, 1.0);
    let warmth = if warm_weight > 0.0 {
        (warm_sum / warm_weight * 2.2).clamp(-1.0, 1.0)
    } else {
        0.0
    };

    // Rank buckets by weight
    let mut ranked: Vec<(usize, &ColorBucket)> = buckets
        .iter()
        .enumerate()
        .filter(|(_, b)| b.weight > 0.0)
        .collect();
    ranked.sort_by(|a, b| b.1.weight.partial_cmp(&a.1.weight).unwrap_or(std::cmp::Ordering::Equal));

    let mut palette = Vec::with_capacity(3);
    for &(_, bkt) in ranked.iter().take(3) {
        let r = ((bkt.r_sum / bkt.weight) * 255.0).round().clamp(0.0, 255.0) as u8;
        let g = ((bkt.g_sum / bkt.weight) * 255.0).round().clamp(0.0, 255.0) as u8;
        let b = ((bkt.b_sum / bkt.weight) * 255.0).round().clamp(0.0, 255.0) as u8;
        palette.push(format!("#{:02x}{:02x}{:02x}", r, g, b));
    }

    let dominant_hex = palette
        .first()
        .cloned()
        .unwrap_or_else(|| "#777777".to_string());

    // Determine dominant hue & color family
    let (dominant_hue, color_family) = if saturation < 0.11 {
        (-1.0, "neutral".to_string())
    } else if let Some(&(idx, bkt)) = ranked.first() {
        if idx == 12 {
            // If neutral won overwhelmingly, check if second bucket is strong enough
            if let Some(&(idx2, bkt2)) = ranked.get(1) {
                if bkt2.weight > bkt.weight * 0.45 && idx2 < 12 {
                    let r = bkt2.r_sum / bkt2.weight;
                    let g = bkt2.g_sum / bkt2.weight;
                    let b = bkt2.b_sum / bkt2.weight;
                    let (h, _, _) = rgb_to_hsv(r, g, b);
                    (h, hue_to_family(h).to_string())
                } else {
                    (-1.0, "neutral".to_string())
                }
            } else {
                (-1.0, "neutral".to_string())
            }
        } else {
            let r = bkt.r_sum / bkt.weight;
            let g = bkt.g_sum / bkt.weight;
            let b = bkt.b_sum / bkt.weight;
            let (h, _, _) = rgb_to_hsv(r, g, b);
            (h, hue_to_family(h).to_string())
        }
    } else {
        (-1.0, "neutral".to_string())
    };

    (
        dominant_hex,
        palette,
        dominant_hue,
        color_family,
        warmth,
        brightness,
        saturation,
    )
}

fn rgb_to_hsv(r: f64, g: f64, b: f64) -> (f64, f64, f64) {
    let max = r.max(g).max(b);
    let min = r.min(g).min(b);
    let delta = max - min;

    let hue = if delta < 1e-6 {
        0.0
    } else if (max - r).abs() < 1e-6 {
        60.0 * (((g - b) / delta).rem_euclid(6.0))
    } else if (max - g).abs() < 1e-6 {
        60.0 * (((b - r) / delta) + 2.0)
    } else {
        60.0 * (((r - g) / delta) + 4.0)
    };

    let sat = if max < 1e-6 { 0.0 } else { delta / max };
    (hue, sat, max)
}

fn hue_to_family(hue: f64) -> &'static str {
    let h = hue.rem_euclid(360.0);
    if h < 18.0 || h >= 335.0 {
        "warm_red"
    } else if h < 45.0 {
        "orange_amber"
    } else if h < 72.0 {
        "yellow_gold"
    } else if h < 162.0 {
        "green"
    } else if h < 200.0 {
        "teal_cyan"
    } else if h < 258.0 {
        "blue"
    } else {
        "purple"
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{DynamicImage, Rgb, RgbImage};

    #[test]
    fn analyzes_warm_vs_cool_and_minimal_vs_busy() {
        // Warm minimal orange image
        let warm = DynamicImage::ImageRgb8(RgbImage::from_pixel(128, 96, Rgb([230, 120, 40])));
        let warm_res = analyze_image(&warm);
        assert_eq!(warm_res.color_family, "orange_amber");
        assert!(warm_res.warmth > 0.3, "expected positive warmth, got {}", warm_res.warmth);
        assert!(warm_res.busyness < 0.05, "flat image should be minimal, got {}", warm_res.busyness);

        // Cool busy checkerboard blue/white image
        let mut busy_img = RgbImage::new(128, 96);
        for y in 0..96 {
            for x in 0..128 {
                let c = if (x / 4 + y / 4) % 2 == 0 {
                    Rgb([30, 90, 210])
                } else {
                    Rgb([220, 235, 255])
                };
                busy_img.put_pixel(x, y, c);
            }
        }
        let busy_res = analyze_image(&DynamicImage::ImageRgb8(busy_img));
        assert_eq!(busy_res.color_family, "blue");
        assert!(busy_res.warmth < -0.2, "expected cool warmth, got {}", busy_res.warmth);
        assert!(busy_res.sharpness > warm_res.sharpness);
        assert!(busy_res.busyness > warm_res.busyness);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_imageio_decodes_jpeg_with_exact_dims() {
        let tmp = std::env::temp_dir().join("pho_imageio_test.jpg");
        let img = RgbImage::from_pixel(800, 500, Rgb([200, 100, 60]));
        img.save(&tmp).expect("save test jpeg");

        let decoded = crate::heif_macos::decode_thumbnail_and_dims(&tmp, 400)
            .expect("ImageIO should decode JPEG");
        let _ = std::fs::remove_file(&tmp);

        assert_eq!(decoded.orig_width, 800);
        assert_eq!(decoded.orig_height, 500);
        assert!(decoded.image.width() <= 400);
        assert!(decoded.image.height() <= 400);
    }
}
