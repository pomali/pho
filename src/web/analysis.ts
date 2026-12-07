export interface WebImageAnalysis {
  dominant_hex: string;
  palette: string[];
  dominant_hue: number;
  color_family: string;
  warmth: number;
  brightness: number;
  saturation: number;
  sharpness: number;
  busyness: number;
  focal_x: number;
  focal_y: number;
  phash: string;
}

/**
 * Computes a 64-bit difference hash (dHash) from an RGBA pixel buffer -> 16-char hex.
 */
export function computeDhashFromRgba(
  rgba: Uint8ClampedArray,
  w: number,
  h: number
): string {
  // Bilinear/box sample into a 9x8 grayscale grid
  const grid = new Float32Array(9 * 8);
  for (let gy = 0; gy < 8; gy++) {
    const sy = Math.min(h - 1, Math.floor(((gy + 0.5) * h) / 8));
    for (let gx = 0; gx < 9; gx++) {
      const sx = Math.min(w - 1, Math.floor(((gx + 0.5) * w) / 9));
      const idx = (sy * w + sx) * 4;
      grid[gy * 9 + gx] =
        0.2126 * rgba[idx] + 0.7152 * rgba[idx + 1] + 0.0722 * rgba[idx + 2];
    }
  }
  let hi = 0;
  let lo = 0;
  for (let y = 0; y < 8; y++) {
    const row = y * 9;
    for (let x = 0; x < 8; x++) {
      if (grid[row + x] < grid[row + x + 1]) {
        const bit = y * 8 + x;
        if (bit < 32) {
          lo = (lo | (1 << bit)) >>> 0;
        } else {
          hi = (hi | (1 << (bit - 32))) >>> 0;
        }
      }
    }
  }
  return hi.toString(16).padStart(8, "0") + lo.toString(16).padStart(8, "0");
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function rgbToHsv(r: number, g: number, b: number): [number, number, number] {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;

  let hue = 0;
  if (delta > 1e-6) {
    if (max === r) {
      hue = 60 * (((g - b) / delta) % 6);
    } else if (max === g) {
      hue = 60 * ((b - r) / delta + 2);
    } else {
      hue = 60 * ((r - g) / delta + 4);
    }
    if (hue < 0) hue += 360;
  }

  const sat = max > 1e-6 ? delta / max : 0;
  return [hue, sat, max];
}

function hueToFamily(hue: number): string {
  if (hue < 18 || hue >= 340) return "warm_red";
  if (hue < 45) return "orange_amber";
  if (hue < 72) return "yellow_gold";
  if (hue < 160) return "green";
  if (hue < 205) return "teal_cyan";
  if (hue < 258) return "blue";
  return "purple";
}

function toHex(r: number, g: number, b: number): string {
  const hr = clamp(Math.round(r * 255), 0, 255)
    .toString(16)
    .padStart(2, "0");
  const hg = clamp(Math.round(g * 255), 0, 255)
    .toString(16)
    .padStart(2, "0");
  const hb = clamp(Math.round(b * 255), 0, 255)
    .toString(16)
    .padStart(2, "0");
  return `#${hr}${hg}${hb}`;
}

/**
 * Classical image analysis matching src-tauri/src/analysis.rs:
 * - Laplacian sharpness, Sobel busyness, gradient-weighted focal center
 * - 12-hue + neutral bucket palette, warmth, brightness, saturation
 */
export function analyzeRgba(
  rgba: Uint8ClampedArray,
  w: number,
  h: number
): WebImageAnalysis {
  const totalPx = Math.max(1, w * h);
  const gray = new Float32Array(w * h);

  // 12 hue buckets + 1 neutral bucket (index 12)
  const weights = new Float64Array(13);
  const rSums = new Float64Array(13);
  const gSums = new Float64Array(13);
  const bSums = new Float64Array(13);

  let lumSum = 0;
  let satSum = 0;
  let warmSum = 0;
  let warmWeight = 0;

  for (let i = 0, p = 0; i < rgba.length; i += 4, p++) {
    const r = rgba[i] / 255;
    const g = rgba[i + 1] / 255;
    const b = rgba[i + 2] / 255;
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    gray[p] = lum * 255;
    lumSum += lum;

    const [hue, sat, val] = rgbToHsv(r, g, b);
    satSum += sat;

    const pixelWarmth = (r - b) * 0.75 + (g - b) * 0.25;
    const wf = 0.25 + sat * 0.75;
    warmSum += pixelWarmth * wf;
    warmWeight += wf;

    if (sat < 0.14 || val < 0.1 || (val > 0.94 && sat < 0.22)) {
      weights[12] += 0.35;
      rSums[12] += r * 0.35;
      gSums[12] += g * 0.35;
      bSums[12] += b * 0.35;
    } else {
      const idx = Math.floor(hue / 30) % 12;
      const weight = 0.4 + sat * 1.2 * (1 - Math.abs(lum - 0.5));
      weights[idx] += weight;
      rSums[idx] += r * weight;
      gSums[idx] += g * weight;
      bSums[idx] += b * weight;
    }
  }

  // Structure metrics (Laplacian + Sobel)
  let sharpness = 0.5;
  let busyness = 0.5;
  let focalX = 0.5;
  let focalY = 0.5;

  if (w >= 3 && h >= 3) {
    const innerW = w - 2;
    const innerH = h - 2;
    const n = innerW * innerH;
    let lapSum = 0;
    let lapSqSum = 0;
    let gradSum = 0;

    const grads = new Float32Array(n);
    let idx = 0;

    for (let y = 1; y < h - 1; y++) {
      const rowAbove = (y - 1) * w;
      const rowCurr = y * w;
      const rowBelow = (y + 1) * w;
      for (let x = 1; x < w - 1; x++) {
        const tl = gray[rowAbove + x - 1];
        const t = gray[rowAbove + x];
        const tr = gray[rowAbove + x + 1];
        const l = gray[rowCurr + x - 1];
        const c = gray[rowCurr + x];
        const r = gray[rowCurr + x + 1];
        const bl = gray[rowBelow + x - 1];
        const b = gray[rowBelow + x];
        const br = gray[rowBelow + x + 1];

        const lap = t + b + l + r - 4 * c;
        lapSum += lap;
        lapSqSum += lap * lap;

        const gx = -tl + tr - 2 * l + 2 * r - bl + br;
        const gy = -tl - 2 * t - tr + bl + 2 * b + br;
        const gmag = Math.hypot(gx, gy);
        gradSum += gmag;
        grads[idx++] = gmag;
      }
    }

    const lapMean = lapSum / n;
    const lapVar = Math.max(0, lapSqSum / n - lapMean * lapMean);
    sharpness = clamp(Math.log(lapVar + 1) / 7.8, 0, 1);

    const meanGrad = gradSum / n;
    busyness = clamp(meanGrad / 160, 0, 1);

    const threshold = meanGrad * 1.5;
    let wx = 0;
    let wy = 0;
    let wsum = 0;
    idx = 0;
    for (let y = 1; y < h - 1; y++) {
      const ny = y / h;
      for (let x = 1; x < w - 1; x++) {
        const g = grads[idx++];
        if (g > threshold) {
          const wt = g * g;
          wx += (x / w) * wt;
          wy += ny * wt;
          wsum += wt;
        }
      }
    }
    if (wsum > 1e-6) {
      focalX = clamp(wx / wsum, 0, 1);
      focalY = clamp(wy / wsum, 0, 1);
    }
  }

  const brightness = clamp(lumSum / totalPx, 0, 1);
  const saturation = clamp(satSum / totalPx, 0, 1);
  const warmth =
    warmWeight > 0 ? clamp((warmSum / warmWeight) * 2.2, -1, 1) : 0;

  const ranked = Array.from({ length: 13 }, (_, i) => i)
    .filter((i) => weights[i] > 0)
    .sort((a, b) => weights[b] - weights[a]);

  const palette = ranked
    .slice(0, 3)
    .map((i) => toHex(rSums[i] / weights[i], gSums[i] / weights[i], bSums[i] / weights[i]));
  const dominantHex = palette[0] ?? "#777777";

  let dominantHue = -1;
  let colorFamily = "neutral";
  if (saturation >= 0.11 && ranked.length > 0) {
    let pick = ranked[0];
    if (pick === 12) {
      if (ranked.length > 1 && weights[ranked[1]] > weights[12] * 0.45) {
        pick = ranked[1];
      } else {
        pick = -1;
      }
    }
    if (pick >= 0 && pick < 12) {
      const [hVal] = rgbToHsv(
        rSums[pick] / weights[pick],
        gSums[pick] / weights[pick],
        bSums[pick] / weights[pick]
      );
      dominantHue = hVal;
      colorFamily = hueToFamily(hVal);
    }
  }

  return {
    dominant_hex: dominantHex,
    palette,
    dominant_hue: dominantHue,
    color_family: colorFamily,
    warmth,
    brightness,
    saturation,
    sharpness,
    busyness,
    focal_x: focalX,
    focal_y: focalY,
    phash: computeDhashFromRgba(rgba, w, h),
  };
}
