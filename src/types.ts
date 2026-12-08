export interface LibraryFolder {
  id: number;
  path: string;
  added_at: number;
  last_scanned_at: number | null;
  photo_count: number;
}

export interface PhotoRecord {
  id: number;
  folder_id: number;
  path: string;
  file_name: string;
  file_ext: string;
  file_size: number;
  mtime_sec: number;
  thumb_key: string;
  width: number;
  height: number;
  orientation: "landscape" | "portrait" | "square" | string;
  aspect_ratio: number;
  taken_at: number;
  taken_at_source: "exif" | "mtime" | string;
  camera_make: string | null;
  camera_model: string | null;
  lens_model: string | null;
  iso: number | null;
  focal_length: number | null;
  f_number: number | null;
  exposure_time: string | null;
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
  phash?: string;
  event_id: number | null;
  is_hidden: boolean;
  rating: number;
  album_ids: number[];
  tag_ids: number[];
}

export interface EventRecord {
  id: number;
  title: string;
  custom_title: boolean;
  start_ts: number;
  end_ts: number;
  photo_count: number;
}

export interface TagRecord {
  id: number;
  name: string;
  color: string;
  photo_count: number;
}

export interface AlbumRecord {
  id: number;
  name: string;
  description: string;
  accent_color: string;
  page_width_mm: number;
  page_height_mm: number;
  margin_mm: number;
  gutter_mm: number;
  default_sizing_mode: "exact" | "fit_short_edge" | string;
  default_print_short_mm: number;
  default_print_long_mm: number;
  target_photo_count: number;
  created_at: number;
  updated_at: number;
  photo_count: number;
  placed_count: number;
}

export interface FacetCount {
  key: string;
  count: number;
}

export interface LibrarySummary {
  total_photos: number;
  hidden_photos: number;
  unassigned_photos: number;
  orientations: FacetCount[];
  color_families: FacetCount[];
  folders: LibraryFolder[];
  albums: AlbumRecord[];
  events: EventRecord[];
  tags: TagRecord[];
}

export interface PhotoFilter {
  folder_id?: number;
  album_id?: number;
  exclude_album_id?: number;
  unassigned_only?: boolean;
  event_id?: number;
  tag_ids?: number[];
  orientation?: string;
  color_family?: string;
  print_quality?: string;
  warmth_min?: number;
  warmth_max?: number;
  sharpness_min?: number;
  busyness_min?: number;
  busyness_max?: number;
  focal_zone?: string;
  date_from?: number;
  date_to?: number;
  search?: string;
  include_hidden?: boolean;
  sort_by?: string;
}

export interface ScanProgress {
  folder_id: number;
  phase: "discovering" | "indexing" | "clustering" | "done" | string;
  scanned: number;
  total: number;
  skipped: number;
  indexed: number;
  errors: number;
}

export interface CreateAlbumInput {
  name: string;
  description?: string;
  accent_color?: string;
  page_width_mm?: number;
  page_height_mm?: number;
  margin_mm?: number;
  gutter_mm?: number;
  default_sizing_mode?: "exact" | "fit_short_edge";
  default_print_short_mm?: number;
  default_print_long_mm?: number;
  target_photo_count?: number;
}

export interface SpreadItemRecord {
  id: number;
  spread_id: number;
  photo_id: number;
  side: "left" | "right" | "full" | string;
  x_mm: number;
  y_mm: number;
  width_mm: number;
  height_mm: number;
  sizing_mode: "exact" | "fit_short_edge" | string;
  short_edge_mm: number;
  crop_x: number;
  crop_y: number;
  crop_zoom: number;
  caption: string;
  z_index: number;
  thumb_key: string;
  file_name: string;
  photo_width: number;
  photo_height: number;
  aspect_ratio: number;
  dominant_hex: string;
  focal_x: number;
  focal_y: number;
}

export interface SpreadRecord {
  id: number;
  album_id: number;
  position: number;
  title: string;
  left_template: string;
  right_template: string;
  background_color: string;
  items: SpreadItemRecord[];
}

export interface PhotoAlbumSpreadContext {
  album_id: number;
  album_name: string;
  accent_color: string;
  page_width_mm: number;
  page_height_mm: number;
  current_spread: SpreadRecord;
  prev_spread: SpreadRecord | null;
  next_spread: SpreadRecord | null;
}

export interface ExportOptions {
  album_id: number;
  output_dir: string;
  export_jpegs: boolean;
  copy_originals?: boolean;
  group_jpegs_by_size: boolean;
  export_pdf: boolean;
  pdf_mode: "guide" | "print";
  dpi: number;
  jpeg_quality: number;
}

export interface ExportProgress {
  current: number;
  total: number;
  stage: string;
  message: string;
}

export interface ExportResult {
  output_dir: string;
  jpegs_written: number;
  pdf_path: string | null;
  manifest_path: string;
}

export interface BatchExportOptions {
  output_dir: string;
  export_jpegs: boolean;
  copy_originals?: boolean;
  group_jpegs_by_size: boolean;
  export_pdf: boolean;
  pdf_mode: "guide" | "print";
  dpi: number;
  jpeg_quality: number;
}

export interface AlbumExportSummary {
  album_id: number;
  album_name: string;
  output_dir: string;
  jpegs_written: number;
  pdf_path: string | null;
  manifest_path: string;
}

export interface BatchExportResult {
  output_dir: string;
  total_jpegs_written: number;
  albums_exported: AlbumExportSummary[];
  skipped_albums: string[];
}

export interface DatabaseExportResult {
  path: string;
  size_bytes: number;
  library_id: string;
}

export interface LibraryInfo {
  id: string;
  name: string;
}

export interface LibraryList {
  active: string;
  libraries: LibraryInfo[];
}

export interface LanServerStatus {
  running: boolean;
  url: string | null;
  local_url: string | null;
  port: number | null;
  pin: string | null;
  connected_clients: number;
}

export interface SyncEvent {
  kind: "library" | "photos" | "album" | "spreads" | "library_switched";
  album_id: number | null;
  source: "host" | "client";
}

export interface UpdateSpreadItemInput {
  side?: string;
  x_mm?: number;
  y_mm?: number;
  width_mm?: number;
  height_mm?: number;
  sizing_mode?: "exact" | "fit_short_edge";
  short_edge_mm?: number;
  crop_x?: number;
  crop_y?: number;
  crop_zoom?: number;
  caption?: string;
  z_index?: number;
}

export const PAGE_TEMPLATES = [
  { key: "uniform_prints", label: "Prints" },
  { key: "single", label: "1-Up" },
  { key: "two_stack", label: "2-Stack" },
  { key: "two_side", label: "2-Side" },
  { key: "three_hero_left", label: "3-Left" },
  { key: "three_hero_top", label: "3-Top" },
  { key: "four_grid", label: "4-Grid" },
  { key: "print_pair", label: "2 Prints" },
] as const;

export const PAPER_TONES = [
  { hex: "#f6f4ef", label: "Warm Paper" },
  { hex: "#ffffff", label: "Crisp White" },
  { hex: "#e8dcc8", label: "Kraft" },
  { hex: "#d9dce2", label: "Cool Gray" },
  { hex: "#1b1d21", label: "Charcoal" },
] as const;

export const PRINT_SIZE_PRESETS = [
  { label: "9×13 cm", short: 90, long: 130 },
  { label: "10×15 cm", short: 100, long: 150 },
  { label: "13×18 cm", short: 130, long: 180 },
  { label: "10×10 cm", short: 100, long: 100 },
  { label: "15×20 cm", short: 150, long: 200 },
] as const;

export const COLOR_FAMILIES = [
  { key: "warm_red", label: "Red", hex: "#d9534f" },
  { key: "orange_amber", label: "Amber", hex: "#e58a3c" },
  { key: "yellow_gold", label: "Gold", hex: "#dfb942" },
  { key: "green", label: "Green", hex: "#5aa469" },
  { key: "teal_cyan", label: "Teal", hex: "#3d9fa8" },
  { key: "blue", label: "Blue", hex: "#4a7ec7" },
  { key: "purple", label: "Purple", hex: "#8e62b8" },
  { key: "neutral", label: "Neutral", hex: "#8a8f9b" },
] as const;

export const ALBUM_COLORS = [
  "#e59352",
  "#d95d5d",
  "#5aa469",
  "#4a8ec7",
  "#9b6bc7",
  "#d9b24c",
  "#47a8a3",
  "#c9729b",
];

import { isRemote, isTauri } from "./web/runtime";
import { getWebPreviewUrl, getWebThumbUrl } from "./web/media";

const IS_WINDOWS =
  typeof navigator !== "undefined" && navigator.userAgent.includes("Windows");

export function thumbUrl(thumbKey: string): string {
  if (isRemote()) return `/media/thumb/${thumbKey}`;
  if (!isTauri()) return getWebThumbUrl(thumbKey);
  return IS_WINDOWS
    ? `http://phomedia.localhost/thumb/${thumbKey}`
    : `phomedia://localhost/thumb/${thumbKey}`;
}

export function previewUrl(photoId: number): string {
  if (isRemote()) return `/media/preview/${photoId}`;
  if (!isTauri()) return getWebPreviewUrl(photoId);
  return IS_WINDOWS
    ? `http://phomedia.localhost/preview/${photoId}`
    : `phomedia://localhost/preview/${photoId}`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatDateTime(tsSec: number): string {
  if (!tsSec) return "Unknown date";
  const d = new Date(tsSec * 1000);
  return d.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function folderBasename(path: string): string {
  const parts = path.replace(/\/+$/, "").split(/[\\/]/);
  return parts[parts.length - 1] || path;
}
