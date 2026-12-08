export type PrintQualityTier = "high" | "good" | "fair" | "low";

export type PrintQualityFilter = PrintQualityTier | "print_ready";

export interface PrintSizeVerdict {
  label: string;
  shortMm: number;
  longMm: number;
  dpi: number;
  status: "great" | "ok" | "poor";
}

export interface PrintQualityInfo {
  tier: PrintQualityTier;
  label: string;
  shortLabel: string;
  summary: string;
  megapixels: number;
  megapixelsLabel: string;
  /** Max crisp print dimensions in cm at 300 DPI (long × short or W × H matching source) */
  maxWidthCm300: number;
  maxHeightCm300: number;
  maxPrint300Label: string;
  /** Effective DPI when printed at standard 10×15 cm (cover fit) */
  standardDpi: number;
  color: string;
  bgColor: string;
  borderColor: string;
  sizeVerdicts: PrintSizeVerdict[];
}

export const PRINT_QUALITY_FILTER_OPTIONS: ReadonlyArray<{
  value: PrintQualityFilter | "";
  label: string;
  shortLabel: string;
}> = [
  { value: "", label: "All print resolutions", shortLabel: "All" },
  { value: "print_ready", label: "Print-ready (Good+)", shortLabel: "Print-Ready" },
  { value: "high", label: "High · Full page (8+ MP)", shortLabel: "High (Full Page)" },
  { value: "good", label: "Good · Standard 10×15 (1.8+ MP)", shortLabel: "Good (Standard)" },
  { value: "fair", label: "Small prints only (0.7–1.8 MP)", shortLabel: "Small Only" },
  { value: "low", label: "Low res · Avoid print (< 0.7 MP)", shortLabel: "Low Res" },
];

const REFERENCE_SIZES: ReadonlyArray<{
  label: string;
  shortMm: number;
  longMm: number;
}> = [
  { label: "9×13", shortMm: 90, longMm: 130 },
  { label: "10×15", shortMm: 100, longMm: 150 },
  { label: "13×18", shortMm: 130, longMm: 180 },
  { label: "15×20", shortMm: 150, longMm: 200 },
  { label: "21×21", shortMm: 210, longMm: 210 },
];

const MM_PER_INCH = 25.4;

/**
 * Effective DPI for a source photo printed on a target rectangle (cover fit,
 * automatically matching photo orientation to the print's long/short edges).
 */
export function effectiveDpiForSize(
  width: number,
  height: number,
  shortMm: number,
  longMm: number
): number {
  if (width <= 0 || height <= 0 || shortMm <= 0 || longMm <= 0) return 0;
  const shortPx = Math.min(width, height);
  const longPx = Math.max(width, height);
  const dpiShort = shortPx / (shortMm / MM_PER_INCH);
  const dpiLong = longPx / (longMm / MM_PER_INCH);
  return Math.round(Math.min(dpiShort, dpiLong));
}

/**
 * Classify a source photo's print resolution tier.
 * Thresholds MUST stay in sync with `src-tauri/src/db.rs` and `src/web/store.ts`.
 */
export function getPrintQualityTier(width: number, height: number): PrintQualityTier {
  if (width <= 0 || height <= 0) return "low";
  const pixels = width * height;
  const shortEdge = Math.min(width, height);

  if (pixels >= 8_000_000 && shortEdge >= 2000) return "high";
  if (pixels >= 1_800_000 && shortEdge >= 1050) return "good";
  if (pixels >= 700_000 && shortEdge >= 650) return "fair";
  return "low";
}

export function matchesPrintQualityFilter(
  width: number,
  height: number,
  filter: PrintQualityFilter | string | undefined
): boolean {
  if (!filter) return true;
  const tier = getPrintQualityTier(width, height);
  if (filter === "print_ready") {
    return tier === "high" || tier === "good";
  }
  return tier === filter;
}

export function evaluatePrintQuality(width: number, height: number): PrintQualityInfo {
  const safeW = Math.max(0, width || 0);
  const safeH = Math.max(0, height || 0);
  const megapixels = (safeW * safeH) / 1_000_000;
  const megapixelsLabel =
    megapixels >= 10
      ? `${megapixels.toFixed(1)} MP`
      : megapixels >= 0.1
        ? `${megapixels.toFixed(1)} MP`
        : `${safeW}×${safeH}`;

  const maxWidthCm300 = (safeW / 300) * 2.54;
  const maxHeightCm300 = (safeH / 300) * 2.54;
  const maxPrint300Label =
    safeW > 0 && safeH > 0
      ? `${maxWidthCm300.toFixed(1)} × ${maxHeightCm300.toFixed(1)} cm`
      : "Unknown";

  const standardDpi = effectiveDpiForSize(safeW, safeH, 100, 150);
  const tier = getPrintQualityTier(safeW, safeH);

  const sizeVerdicts: PrintSizeVerdict[] = REFERENCE_SIZES.map((s) => {
    const dpi = effectiveDpiForSize(safeW, safeH, s.shortMm, s.longMm);
    const status: PrintSizeVerdict["status"] =
      dpi >= 240 ? "great" : dpi >= 170 ? "ok" : "poor";
    return {
      label: s.label,
      shortMm: s.shortMm,
      longMm: s.longMm,
      dpi,
      status,
    };
  });

  switch (tier) {
    case "high":
      return {
        tier,
        label: "High · Full Page",
        shortLabel: "High",
        summary: "Sharp for full album pages and enlargements at 300 DPI.",
        megapixels,
        megapixelsLabel,
        maxWidthCm300,
        maxHeightCm300,
        maxPrint300Label,
        standardDpi,
        color: "#7dd394",
        bgColor: "rgba(90, 164, 105, 0.16)",
        borderColor: "rgba(90, 164, 105, 0.42)",
        sizeVerdicts,
      };
    case "good":
      return {
        tier,
        label: "Good · Standard Print",
        shortLabel: "Good",
        summary: "Looks crisp on standard 10×15 cm and 13×18 cm prints.",
        megapixels,
        megapixelsLabel,
        maxWidthCm300,
        maxHeightCm300,
        maxPrint300Label,
        standardDpi,
        color: "#6bc5d2",
        bgColor: "rgba(61, 159, 168, 0.16)",
        borderColor: "rgba(61, 159, 168, 0.42)",
        sizeVerdicts,
      };
    case "fair":
      return {
        tier,
        label: "Small Prints Only",
        shortLabel: "Small",
        summary: "Best kept to 9×13 cm or collage slots; larger prints may look soft.",
        megapixels,
        megapixelsLabel,
        maxWidthCm300,
        maxHeightCm300,
        maxPrint300Label,
        standardDpi,
        color: "#f0b254",
        bgColor: "rgba(229, 147, 82, 0.16)",
        borderColor: "rgba(229, 147, 82, 0.42)",
        sizeVerdicts,
      };
    default:
      return {
        tier: "low",
        label: "Low Res · Avoid Print",
        shortLabel: "Low Res",
        summary: "Too low resolution for clean prints; will look pixelated.",
        megapixels,
        megapixelsLabel,
        maxWidthCm300,
        maxHeightCm300,
        maxPrint300Label,
        standardDpi,
        color: "#e28080",
        bgColor: "rgba(217, 93, 93, 0.16)",
        borderColor: "rgba(217, 93, 93, 0.42)",
        sizeVerdicts,
      };
  }
}

export function printQualityFilterLabel(filter: string | undefined): string {
  return (
    PRINT_QUALITY_FILTER_OPTIONS.find((o) => o.value === filter)?.shortLabel ??
    filter ??
    ""
  );
}
