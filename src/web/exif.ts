export interface WebExifInfo {
  taken_at: number | null;
  camera_make: string | null;
  camera_model: string | null;
  lens_model: string | null;
  iso: number | null;
  focal_length: number | null;
  f_number: number | null;
  exposure_time: string | null;
}

const EMPTY_EXIF: WebExifInfo = {
  taken_at: null,
  camera_make: null,
  camera_model: null,
  lens_model: null,
  iso: null,
  focal_length: null,
  f_number: null,
  exposure_time: null,
};

function cleanExifStr(raw: string): string | null {
  const cleaned = raw
    .replace(/\0/g, " ")
    .replace(/"/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned || /^[,;\-\s]+$/.test(cleaned)) return null;
  return cleaned;
}

function parseExifDate(s: string): number | null {
  const m = s.match(/(\d{4})[:\-](\d{2})[:\-](\d{2})\s+(\d{2}):(\d{2}):(\d{2})/);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]) - 1;
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const min = Number(m[5]);
  const sec = Number(m[6]);
  if (year < 1970 || year > 2100) return null;
  const dt = new Date(year, month, day, hour, min, sec);
  const ts = Math.floor(dt.getTime() / 1000);
  return Number.isFinite(ts) ? ts : null;
}

function readAscii(view: DataView, offset: number, count: number): string {
  const end = Math.min(view.byteLength, offset + count);
  let out = "";
  for (let i = offset; i < end; i++) {
    const ch = view.getUint8(i);
    if (ch === 0) break;
    if (ch >= 32 && ch < 127) out += String.fromCharCode(ch);
  }
  return out;
}

function readTagValue(
  view: DataView,
  tiffStart: number,
  entryOffset: number,
  littleEndian: boolean
): { type: number; count: number; valueOffset: number } {
  const type = view.getUint16(entryOffset + 2, littleEndian);
  const count = view.getUint32(entryOffset + 4, littleEndian);
  const typeSizes: Record<number, number> = {
    1: 1,
    2: 1,
    3: 2,
    4: 4,
    5: 8,
    7: 1,
    9: 4,
    10: 8,
  };
  const byteSize = (typeSizes[type] ?? 1) * count;
  const valueOffset =
    byteSize <= 4
      ? entryOffset + 8
      : tiffStart + view.getUint32(entryOffset + 8, littleEndian);
  return { type, count, valueOffset };
}

function readRational(
  view: DataView,
  offset: number,
  littleEndian: boolean,
  signed: boolean
): [number, number] | null {
  if (offset + 8 > view.byteLength) return null;
  const num = signed
    ? view.getInt32(offset, littleEndian)
    : view.getUint32(offset, littleEndian);
  const den = signed
    ? view.getInt32(offset + 4, littleEndian)
    : view.getUint32(offset + 4, littleEndian);
  if (den === 0) return null;
  return [num, den];
}

function parseIfd(
  view: DataView,
  tiffStart: number,
  ifdOffset: number,
  littleEndian: boolean,
  out: WebExifInfo,
  dateCandidates: { original?: number; digitized?: number; modify?: number }
): number | null {
  if (ifdOffset + 2 > view.byteLength) return null;
  const entries = view.getUint16(ifdOffset, littleEndian);
  let exifIfdPointer: number | null = null;

  for (let i = 0; i < entries; i++) {
    const entryOffset = ifdOffset + 2 + i * 12;
    if (entryOffset + 12 > view.byteLength) break;
    const tag = view.getUint16(entryOffset, littleEndian);
    const { type, count, valueOffset } = readTagValue(
      view,
      tiffStart,
      entryOffset,
      littleEndian
    );
    if (valueOffset < 0 || valueOffset >= view.byteLength) continue;

    switch (tag) {
      case 0x010f: // Make
        if (type === 2) out.camera_make = cleanExifStr(readAscii(view, valueOffset, count));
        break;
      case 0x0110: // Model
        if (type === 2) out.camera_model = cleanExifStr(readAscii(view, valueOffset, count));
        break;
      case 0x0132: // DateTime
        if (type === 2) {
          const ts = parseExifDate(readAscii(view, valueOffset, count));
          if (ts) dateCandidates.modify = ts;
        }
        break;
      case 0x8769: // ExifIFDPointer
        if (type === 4 && valueOffset + 4 <= view.byteLength) {
          exifIfdPointer = tiffStart + view.getUint32(valueOffset, littleEndian);
        }
        break;
      case 0x9003: // DateTimeOriginal
        if (type === 2) {
          const ts = parseExifDate(readAscii(view, valueOffset, count));
          if (ts) dateCandidates.original = ts;
        }
        break;
      case 0x9004: // DateTimeDigitized
        if (type === 2) {
          const ts = parseExifDate(readAscii(view, valueOffset, count));
          if (ts) dateCandidates.digitized = ts;
        }
        break;
      case 0xa434: // LensModel
        if (type === 2) out.lens_model = cleanExifStr(readAscii(view, valueOffset, count));
        break;
      case 0x8827: // ISOSpeedRatings
        if (type === 3 && valueOffset + 2 <= view.byteLength) {
          const iso = view.getUint16(valueOffset, littleEndian);
          if (iso > 0) out.iso = iso;
        } else if (type === 4 && valueOffset + 4 <= view.byteLength) {
          const iso = view.getUint32(valueOffset, littleEndian);
          if (iso > 0) out.iso = iso;
        }
        break;
      case 0x920a: // FocalLength
        if (type === 5 || type === 10) {
          const r = readRational(view, valueOffset, littleEndian, type === 10);
          if (r && r[0] > 0) out.focal_length = Math.round((r[0] / r[1]) * 10) / 10;
        }
        break;
      case 0x829d: // FNumber
        if (type === 5 || type === 10) {
          const r = readRational(view, valueOffset, littleEndian, type === 10);
          if (r && r[0] > 0) out.f_number = Math.round((r[0] / r[1]) * 10) / 10;
        }
        break;
      case 0x829a: // ExposureTime
        if (type === 5 || type === 10) {
          const r = readRational(view, valueOffset, littleEndian, type === 10);
          if (r && r[0] > 0) {
            const secs = r[0] / r[1];
            if (secs >= 1) {
              out.exposure_time = `${Math.round(secs * 10) / 10}s`;
            } else {
              const inv = Math.round(1 / secs);
              out.exposure_time = `1/${inv}s`;
            }
          }
        }
        break;
    }
  }

  return exifIfdPointer;
}

/**
 * Lightweight, dependency-free EXIF reader for JPEG files.
 * Reads only the first 128 KB slice of the file.
 */
export async function parseJpegExif(file: Blob): Promise<WebExifInfo> {
  try {
    const slice = file.slice(0, 131072);
    const buf = await slice.arrayBuffer();
    const view = new DataView(buf);
    if (view.byteLength < 12) return { ...EMPTY_EXIF };
    // Check JPEG SOI marker 0xFFD8
    if (view.getUint16(0, false) !== 0xffd8) return { ...EMPTY_EXIF };

    let offset = 2;
    while (offset + 4 < view.byteLength) {
      const marker = view.getUint16(offset, false);
      offset += 2;
      if (marker === 0xffda || marker === 0xffd9) break;
      if ((marker & 0xff00) !== 0xff00) break;
      const segLen = view.getUint16(offset, false);
      if (segLen < 2) break;

      if (marker === 0xffe1 && offset + 8 < view.byteLength) {
        // Check "Exif\0\0"
        if (
          view.getUint8(offset + 2) === 0x45 &&
          view.getUint8(offset + 3) === 0x78 &&
          view.getUint8(offset + 4) === 0x69 &&
          view.getUint8(offset + 5) === 0x66 &&
          view.getUint8(offset + 6) === 0x00 &&
          view.getUint8(offset + 7) === 0x00
        ) {
          const tiffStart = offset + 8;
          if (tiffStart + 8 > view.byteLength) break;
          const byteOrder = view.getUint16(tiffStart, false);
          const littleEndian = byteOrder === 0x4949;
          if (!littleEndian && byteOrder !== 0x4d4d) break;
          const firstIfdOffset =
            tiffStart + view.getUint32(tiffStart + 4, littleEndian);

          const out: WebExifInfo = { ...EMPTY_EXIF };
          const dateCandidates: {
            original?: number;
            digitized?: number;
            modify?: number;
          } = {};

          const exifPtr = parseIfd(
            view,
            tiffStart,
            firstIfdOffset,
            littleEndian,
            out,
            dateCandidates
          );
          if (exifPtr) {
            parseIfd(
              view,
              tiffStart,
              exifPtr,
              littleEndian,
              out,
              dateCandidates
            );
          }
          out.taken_at =
            dateCandidates.original ??
            dateCandidates.digitized ??
            dateCandidates.modify ??
            null;
          return out;
        }
      }
      offset += segLen;
    }
  } catch {
    // Ignore malformed EXIF
  }
  return { ...EMPTY_EXIF };
}
