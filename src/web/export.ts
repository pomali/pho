import type {
  AlbumExportSummary,
  AlbumRecord,
  BatchExportOptions,
  BatchExportResult,
  ExportOptions,
  ExportProgress,
  ExportResult,
  SpreadItemRecord,
  SpreadRecord,
} from "../types";
import { emitWebEvent } from "./runtime";

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function sanitizeName(name: string): string {
  const out = name
    .replace(/[^a-zA-Z0-9._-]/g, "_")
    .replace(/^_+|_+$/g, "");
  return out || "album";
}

function sanitizeFolderName(name: string): string {
  const cleaned = name
    .replace(/[/\\:*?"<>|\x00-\x1f]/g, "_")
    .trim()
    .replace(/^\.+|\.+$/g, "")
    .trim();
  return cleaned || "Album";
}

function uniqueFolderName(name: string, usedLower: Set<string>): string {
  const base = sanitizeFolderName(name);
  if (!usedLower.has(base.toLowerCase())) {
    usedLower.add(base.toLowerCase());
    return base;
  }
  let n = 2;
  while (true) {
    const candidate = `${base} (${n})`;
    if (!usedLower.has(candidate.toLowerCase())) {
      usedLower.add(candidate.toLowerCase());
      return candidate;
    }
    n++;
  }
}

function stripExt(fileName: string): string {
  const idx = fileName.lastIndexOf(".");
  return idx > 0 ? fileName.slice(0, idx) : fileName;
}

function getFileExt(fileName: string): string {
  const idx = fileName.lastIndexOf(".");
  if (idx > 0 && idx < fileName.length - 1) {
    return fileName.slice(idx + 1);
  }
  return "jpg";
}

async function canvasToJpegBytes(
  canvas: OffscreenCanvas | HTMLCanvasElement,
  quality: number
): Promise<Uint8Array> {
  const q = clamp(quality, 50, 100) / 100;
  let blob: Blob;
  if (typeof OffscreenCanvas !== "undefined" && canvas instanceof OffscreenCanvas) {
    blob = await canvas.convertToBlob({ type: "image/jpeg", quality: q });
  } else {
    blob = await new Promise<Blob>((resolve, reject) => {
      (canvas as HTMLCanvasElement).toBlob(
        (b) => (b ? resolve(b) : reject(new Error("Canvas JPEG encoding failed"))),
        "image/jpeg",
        q
      );
    });
  }
  return new Uint8Array(await blob.arrayBuffer());
}

function createCanvas(w: number, h: number): OffscreenCanvas | HTMLCanvasElement {
  if (typeof OffscreenCanvas !== "undefined") {
    return new OffscreenCanvas(w, h);
  }
  const el = document.createElement("canvas");
  el.width = w;
  el.height = h;
  return el;
}

export async function renderPrintPhotoJpeg(
  file: File,
  item: SpreadItemRecord,
  dpi: number,
  jpegQuality: number
): Promise<{ bytes: Uint8Array; width: number; height: number }> {
  const bitmap = await createImageBitmap(file, {
    imageOrientation: "from-image",
  });
  try {
    const ow = bitmap.width;
    const oh = bitmap.height;

    let sx = 0;
    let sy = 0;
    let sw = ow;
    let sh = oh;
    let outW = ow;
    let outH = oh;

    if (item.sizing_mode === "fit_short_edge") {
      const shortTarget = Math.max(
        1,
        Math.round((item.short_edge_mm / 25.4) * dpi)
      );
      const curShort = Math.min(ow, oh);
      if (curShort > shortTarget) {
        const scale = shortTarget / curShort;
        outW = Math.max(1, Math.round(ow * scale));
        outH = Math.max(1, Math.round(oh * scale));
      }
    } else {
      const targetW = Math.max(1, Math.round((item.width_mm / 25.4) * dpi));
      const targetH = Math.max(1, Math.round((item.height_mm / 25.4) * dpi));
      const targetAr = Math.max(0.1, targetW / targetH);
      const origAr = ow / Math.max(1, oh);
      const zoom = clamp(item.crop_zoom || 1.0, 1.0, 4.0);

      let baseW = ow;
      let baseH = oh;
      if (origAr > targetAr) {
        baseW = oh * targetAr;
      } else {
        baseH = ow / targetAr;
      }

      sw = Math.max(1, Math.min(ow, Math.round(baseW / zoom)));
      sh = Math.max(1, Math.min(oh, Math.round(baseH / zoom)));
      const cx = clamp(item.crop_x, 0, 1) * ow;
      const cy = clamp(item.crop_y, 0, 1) * oh;
      sx = clamp(Math.round(cx - sw / 2), 0, Math.max(0, ow - sw));
      sy = clamp(Math.round(cy - sh / 2), 0, Math.max(0, oh - sh));

      if (sw > targetW || sh > targetH) {
        outW = targetW;
        outH = targetH;
      } else {
        outW = sw;
        outH = sh;
      }
    }

    const canvas = createCanvas(outW, outH);
    const ctx = canvas.getContext("2d") as
      | CanvasRenderingContext2D
      | OffscreenCanvasRenderingContext2D
      | null;
    if (!ctx) throw new Error("2D canvas context unavailable");
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, outW, outH);

    const bytes = await canvasToJpegBytes(canvas, jpegQuality);
    return { bytes, width: outW, height: outH };
  } finally {
    bitmap.close();
  }
}

function parseHexColorRgb01(hex: string): [number, number, number] {
  const s = hex.replace(/^#/, "");
  if (s.length !== 6) return [0.96, 0.95, 0.94];
  const r = parseInt(s.slice(0, 2), 16) / 255;
  const g = parseInt(s.slice(2, 4), 16) / 255;
  const b = parseInt(s.slice(4, 6), 16) / 255;
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) {
    return [0.96, 0.95, 0.94];
  }
  return [r, g, b];
}

function escapePdfText(s: string): string {
  return s
    .replace(/[^\x20-\x7E]/g, "?")
    .replace(/\\/g, "\\\\")
    .replace(/\(/g, "\\(")
    .replace(/\)/g, "\\)");
}

/**
 * Pure-TypeScript PDF 1.4 writer matching src-tauri/src/export.rs.
 * Embeds rendered JPEGs directly via /DCTDecode in exact millimeter coordinates.
 */
export function buildAlbumPdf(
  album: AlbumRecord,
  spreads: SpreadRecord[],
  rendered: Map<number, { bytes: Uint8Array; width: number; height: number }>,
  mode: "guide" | "print"
): Uint8Array {
  const MM_TO_PT = 72 / 25.4;
  const spreadWMm = album.page_width_mm * 2;
  const spreadHMm = album.page_height_mm;
  const pageWPt = spreadWMm * MM_TO_PT;
  const pageHPt = spreadHMm * MM_TO_PT;

  const encoder = new TextEncoder();
  const objects: Uint8Array[] = [
    new Uint8Array(0), // 1: Catalog
    new Uint8Array(0), // 2: Pages
    encoder.encode("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"), // 3: Font
  ];
  const pageObjIds: number[] = [];

  for (let sIdx = 0; sIdx < spreads.length; sIdx++) {
    const spread = spreads[sIdx];
    const [bgR, bgG, bgB] = parseHexColorRgb01(spread.background_color);
    let cs = "";
    cs += `${bgR.toFixed(3)} ${bgG.toFixed(3)} ${bgB.toFixed(3)} rg 0 0 ${pageWPt.toFixed(2)} ${pageHPt.toFixed(2)} re f\n`;

    const spineX = album.page_width_mm * MM_TO_PT;
    if (mode === "guide") {
      const m = album.margin_mm * MM_TO_PT;
      const pw = album.page_width_mm * MM_TO_PT;
      cs += `q 0.72 0.72 0.75 RG 0.5 w [3 3] 0 d `;
      cs += `${m.toFixed(2)} ${m.toFixed(2)} ${(pw - 2 * m).toFixed(2)} ${(pageHPt - 2 * m).toFixed(2)} re S `;
      cs += `${(pw + m).toFixed(2)} ${m.toFixed(2)} ${(pw - 2 * m).toFixed(2)} ${(pageHPt - 2 * m).toFixed(2)} re S Q\n`;
      cs += `q 0.45 0.45 0.48 RG 0.7 w ${spineX.toFixed(2)} 0 m ${spineX.toFixed(2)} ${pageHPt.toFixed(2)} l S Q\n`;
    } else {
      cs += `q 0.82 0.82 0.82 RG 0.25 w ${spineX.toFixed(2)} 0 m ${spineX.toFixed(2)} ${pageHPt.toFixed(2)} l S Q\n`;
    }

    const xobjEntries: string[] = [];
    for (let iIdx = 0; iIdx < spread.items.length; iIdx++) {
      const item = spread.items[iIdx];
      const img = rendered.get(item.id);
      if (!img) continue;

      const imgObjId = objects.length + 1;
      const header = encoder.encode(
        `<< /Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${img.bytes.length} >>\nstream\n`
      );
      const footer = encoder.encode("\nendstream");
      const combined = new Uint8Array(
        header.length + img.bytes.length + footer.length
      );
      combined.set(header, 0);
      combined.set(img.bytes, header.length);
      combined.set(footer, header.length + img.bytes.length);
      objects.push(combined);

      const xobjName = `/Im${iIdx + 1}`;
      xobjEntries.push(`${xobjName} ${imgObjId} 0 R`);

      const xPt = item.x_mm * MM_TO_PT;
      const wPt = item.width_mm * MM_TO_PT;
      const hPt = item.height_mm * MM_TO_PT;
      const yPt = pageHPt - (item.y_mm + item.height_mm) * MM_TO_PT;

      cs += `q ${wPt.toFixed(2)} 0 0 ${hPt.toFixed(2)} ${xPt.toFixed(2)} ${yPt.toFixed(2)} cm ${xobjName} Do Q\n`;

      if (mode === "guide") {
        cs += `q 0.25 0.25 0.28 RG 0.4 w ${xPt.toFixed(2)} ${yPt.toFixed(2)} ${wPt.toFixed(2)} ${hPt.toFixed(2)} re S Q\n`;
        const modeTag = item.sizing_mode === "fit_short_edge" ? "fit" : "exact";
        const label = escapePdfText(
          `${item.file_name}  |  ${item.width_mm.toFixed(1)}x${item.height_mm.toFixed(1)} mm (${modeTag})`
        );
        const labelY = Math.max(4, yPt - 9);
        cs += `BT /F1 6.5 Tf 0.20 0.20 0.22 rg ${xPt.toFixed(2)} ${labelY.toFixed(2)} Td (${label}) Tj ET\n`;
      }
    }

    if (mode === "guide") {
      const footerText = escapePdfText(
        `${album.name}  —  Spread ${sIdx + 1} / ${spreads.length}  (${album.page_width_mm.toFixed(0)}x${album.page_height_mm.toFixed(0)} mm per page)`
      );
      cs += `BT /F1 8 Tf 0.35 0.35 0.38 rg 14 10 Td (${footerText}) Tj ET\n`;
    }

    const csBytes = encoder.encode(cs);
    const contentObjId = objects.length + 1;
    const csHeader = encoder.encode(
      `<< /Length ${csBytes.length} >>\nstream\n`
    );
    const csFooter = encoder.encode("\nendstream");
    const csObj = new Uint8Array(
      csHeader.length + csBytes.length + csFooter.length
    );
    csObj.set(csHeader, 0);
    csObj.set(csBytes, csHeader.length);
    csObj.set(csFooter, csHeader.length + csBytes.length);
    objects.push(csObj);

    const pageObjId = objects.length + 1;
    const xobjDict = xobjEntries.join(" ");
    objects.push(
      encoder.encode(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWPt.toFixed(2)} ${pageHPt.toFixed(2)}] /Resources << /Font << /F1 3 0 R >> /XObject << ${xobjDict} >> >> /Contents ${contentObjId} 0 R >>`
      )
    );
    pageObjIds.push(pageObjId);
  }

  const kids = pageObjIds.map((id) => `${id} 0 R`).join(" ");
  objects[0] = encoder.encode("<< /Type /Catalog /Pages 2 0 R >>");
  objects[1] = encoder.encode(
    `<< /Type /Pages /Kids [${kids}] /Count ${pageObjIds.length} >>`
  );

  const chunks: Uint8Array[] = [];
  let offset = 0;
  const push = (bytes: Uint8Array) => {
    chunks.push(bytes);
    offset += bytes.length;
  };

  push(encoder.encode("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n"));
  const offsets: number[] = [0];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(offset);
    push(encoder.encode(`${i + 1} 0 obj\n`));
    push(objects[i]);
    push(encoder.encode("\nendobj\n"));
  }

  const xrefOffset = offset;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) {
    xref += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  xref += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  push(encoder.encode(xref));

  const out = new Uint8Array(offset);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}

// Tiny uncompressed ZIP builder (stored mode, CRC32) for fallback browser downloads
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildStoredZip(
  entries: Array<{ name: string; data: Uint8Array }>
): Uint8Array {
  const enc = new TextEncoder();
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = enc.encode(entry.name);
    const crc = crc32(entry.data);
    const size = entry.data.length;

    const local = new Uint8Array(30 + nameBytes.length + size);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    local.set(entry.data, 30 + nameBytes.length);
    locals.push(local);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    centrals.push(central);

    offset += local.length;
  }

  const centralSize = centrals.reduce((a, b) => a + b.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);

  const total = offset + centralSize + eocd.length;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const l of locals) {
    out.set(l, pos);
    pos += l.length;
  }
  for (const c of centrals) {
    out.set(c, pos);
    pos += c.length;
  }
  out.set(eocd, pos);
  return out;
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10000);
}

async function writeFileToDir(
  root: FileSystemDirectoryHandle,
  relPath: string,
  data: Uint8Array | Blob | string
): Promise<void> {
  const parts = relPath.split("/").filter(Boolean);
  let dir = root;
  for (let i = 0; i < parts.length - 1; i++) {
    dir = await dir.getDirectoryHandle(parts[i], { create: true });
  }
  const fh = await dir.getFileHandle(parts[parts.length - 1], { create: true });
  const writable = await fh.createWritable();
  if (typeof data === "string" || data instanceof Blob) {
    await writable.write(data);
  } else {
    const ab = data.buffer.slice(
      data.byteOffset,
      data.byteOffset + data.byteLength
    ) as ArrayBuffer;
    await writable.write(ab);
  }
  await writable.close();
}

export async function runWebExport(
  album: AlbumRecord,
  spreads: SpreadRecord[],
  resolveFile: (photoId: number) => Promise<File | null>,
  options: ExportOptions,
  targetDirHandle: FileSystemDirectoryHandle | null
): Promise<ExportResult> {
  const emit = (p: ExportProgress) => emitWebEvent("export-progress", p);

  const dpi = clamp(options.dpi || 300, 72, 600);
  const quality = clamp(options.jpeg_quality || 92, 60, 100);
  const albumSlug = sanitizeName(album.name);

  const allItems: Array<{ spreadIdx: number; item: SpreadItemRecord }> = [];
  spreads.forEach((sp, sIdx) => {
    sp.items.forEach((it) => allItems.push({ spreadIdx: sIdx, item: it }));
  });

  if (allItems.length === 0) {
    throw new Error("Album has no photos placed on spreads yet.");
  }

  const totalSteps = allItems.length + (options.export_pdf ? 1 : 0);
  const rendered = new Map<
    number,
    { bytes: Uint8Array; width: number; height: number }
  >();
  const zipEntries: Array<{ name: string; data: Uint8Array }> = [];
  const copyOriginals = Boolean(options.copy_originals);
  const manifestLines: string[] = [
    `Pho Print Manifest — ${album.name}`,
    `Page size: ${album.page_width_mm.toFixed(0)}x${album.page_height_mm.toFixed(0)} mm (margin ${album.margin_mm.toFixed(0)} mm, gutter ${album.gutter_mm.toFixed(0)} mm)`,
    copyOriginals
      ? "Photo Export Mode: Original source files (byte-for-byte copy, no re-encoding)"
      : `Target DPI: ${dpi} | JPEG Quality: ${quality}`,
    "================================================================",
    "",
  ];

  let jpegsWritten = 0;

  let exportRoot: FileSystemDirectoryHandle | null = null;
  if (targetDirHandle) {
    exportRoot = await targetDirHandle.getDirectoryHandle(
      `${albumSlug}_print_export`,
      { create: true }
    );
  }

  for (let idx = 0; idx < allItems.length; idx++) {
    const { spreadIdx, item } = allItems[idx];
    emit({
      current: idx + 1,
      total: totalSteps,
      stage: "rendering",
      message: `${copyOriginals && !options.export_pdf ? "Copying" : "Rendering"} ${item.file_name} (${item.width_mm.toFixed(0)}×${item.height_mm.toFixed(0)} mm)`,
    });

    const file = await resolveFile(item.photo_id);
    if (!file) {
      throw new Error(
        `Original file for "${item.file_name}" is unavailable. Click Rescan/Reconnect on its folder first.`
      );
    }

    const needsRender = options.export_pdf || (options.export_jpegs && !copyOriginals);
    const renderedPhoto = needsRender
      ? await renderPrintPhotoJpeg(file, item, dpi, quality)
      : null;
    if (options.export_pdf && renderedPhoto) {
      rendered.set(item.id, renderedPhoto);
    }

    const sizeTag = `${Math.round(item.width_mm)}x${Math.round(item.height_mm)}mm`;
    const modeTag = item.sizing_mode === "fit_short_edge" ? "fit" : "exact";
    const outExt = copyOriginals ? getFileExt(file.name || item.file_name) : "jpg";
    const outName = `S${String(spreadIdx + 1).padStart(2, "0")}_${item.side}_${String(idx + 1).padStart(3, "0")}_${sanitizeName(stripExt(item.file_name))}_${sizeTag}.${outExt}`;
    const relPath = options.group_jpegs_by_size
      ? `prints/${sizeTag}/${outName}`
      : `prints/${outName}`;

    if (options.export_jpegs) {
      if (copyOriginals) {
        if (exportRoot) {
          await writeFileToDir(exportRoot, relPath, file);
        } else {
          zipEntries.push({
            name: relPath,
            data: new Uint8Array(await file.arrayBuffer()),
          });
        }
      } else if (renderedPhoto) {
        if (exportRoot) {
          await writeFileToDir(exportRoot, relPath, renderedPhoto.bytes);
        } else {
          zipEntries.push({ name: relPath, data: renderedPhoto.bytes });
        }
      }
      jpegsWritten++;
    }

    const outW = copyOriginals ? item.photo_width : (renderedPhoto?.width ?? item.photo_width);
    const outH = copyOriginals ? item.photo_height : (renderedPhoto?.height ?? item.photo_height);
    manifestLines.push(
      `Spread ${String(spreadIdx + 1).padStart(2, "0")} (${item.side.padEnd(5)}) | ${item.width_mm.toFixed(1)}x${item.height_mm.toFixed(1)} mm [${modeTag}] | ${outW}x${outH} px | ${item.file_name}`
    );
  }

  const manifestText = manifestLines.join("\n") + "\n";
  if (exportRoot) {
    await writeFileToDir(exportRoot, "print_manifest.txt", manifestText);
  } else if (options.export_jpegs) {
    zipEntries.push({
      name: "print_manifest.txt",
      data: new TextEncoder().encode(manifestText),
    });
  }

  if (!exportRoot && options.export_jpegs && zipEntries.length > 0) {
    const zipBytes = buildStoredZip(zipEntries);
    triggerDownload(
      new Blob([zipBytes.buffer as ArrayBuffer], { type: "application/zip" }),
      `${albumSlug}_prints.zip`
    );
  }

  let pdfPath: string | null = null;
  if (options.export_pdf) {
    emit({
      current: totalSteps,
      total: totalSteps,
      stage: "pdf",
      message: "Generating true-scale PDF...",
    });
    const pdfBytes = buildAlbumPdf(album, spreads, rendered, options.pdf_mode);
    const pdfName = `${albumSlug}_${options.pdf_mode === "guide" ? "gluing_guide" : "print_spreads"}.pdf`;
    if (exportRoot) {
      await writeFileToDir(exportRoot, pdfName, pdfBytes);
      pdfPath = `${targetDirHandle!.name}/${albumSlug}_print_export/${pdfName}`;
    } else {
      const pdfBlob = new Blob([pdfBytes.buffer as ArrayBuffer], {
        type: "application/pdf",
      });
      triggerDownload(pdfBlob, pdfName);
      pdfPath = pdfName;
    }
  }

  emit({
    current: totalSteps,
    total: totalSteps,
    stage: "done",
    message: "Export complete",
  });

  return {
    output_dir: exportRoot
      ? `${targetDirHandle!.name}/${albumSlug}_print_export`
      : "Browser Downloads",
    jpegs_written: jpegsWritten,
    pdf_path: pdfPath,
    manifest_path: exportRoot
      ? `${targetDirHandle!.name}/${albumSlug}_print_export/print_manifest.txt`
      : "print_manifest.txt",
  };
}

export async function runWebExportAllAlbums(
  entries: Array<{ album: AlbumRecord; spreads: SpreadRecord[] }>,
  resolveFile: (photoId: number) => Promise<File | null>,
  options: BatchExportOptions,
  targetDirHandle: FileSystemDirectoryHandle | null
): Promise<BatchExportResult> {
  const emit = (p: ExportProgress) => emitWebEvent("export-progress", p);
  const dpi = clamp(options.dpi || 300, 72, 600);
  const quality = clamp(options.jpeg_quality || 92, 60, 100);

  const ready: Array<{
    album: AlbumRecord;
    spreads: SpreadRecord[];
    allItems: Array<{ spreadIdx: number; item: SpreadItemRecord }>;
  }> = [];
  const skippedAlbums: string[] = [];

  for (const { album, spreads } of entries) {
    const allItems: Array<{ spreadIdx: number; item: SpreadItemRecord }> = [];
    spreads.forEach((sp, sIdx) => {
      sp.items.forEach((it) => allItems.push({ spreadIdx: sIdx, item: it }));
    });
    if (allItems.length === 0) {
      skippedAlbums.push(album.name);
    } else {
      ready.push({ album, spreads, allItems });
    }
  }

  if (ready.length === 0) {
    throw new Error("No albums have placed photos on spreads yet.");
  }

  const totalSteps = ready.reduce(
    (sum, r) => sum + r.allItems.length + (options.export_pdf ? 1 : 0),
    0
  );
  let step = 0;

  emit({
    current: 0,
    total: Math.max(1, totalSteps),
    stage: "preparing",
    message: `Preparing batch export of ${ready.length} albums...`,
  });

  const usedFolders = new Set<string>();
  const zipEntries: Array<{ name: string; data: Uint8Array }> = [];
  const albumsExported: AlbumExportSummary[] = [];
  let totalJpegsWritten = 0;

  for (let aIdx = 0; aIdx < ready.length; aIdx++) {
    const { album, spreads, allItems } = ready[aIdx];
    const folderName = uniqueFolderName(album.name, usedFolders);
    const albumSlug = sanitizeName(album.name);
    const prefix = `[${aIdx + 1}/${ready.length} · ${album.name}] `;

    const albumDir = targetDirHandle
      ? await targetDirHandle.getDirectoryHandle(folderName, { create: true })
      : null;

    const rendered = new Map<
      number,
      { bytes: Uint8Array; width: number; height: number }
    >();
    const copyOriginals = Boolean(options.copy_originals);
    const manifestLines: string[] = [
      `Pho Print Manifest — ${album.name}`,
      `Page size: ${album.page_width_mm.toFixed(0)}x${album.page_height_mm.toFixed(0)} mm (margin ${album.margin_mm.toFixed(0)} mm, gutter ${album.gutter_mm.toFixed(0)} mm)`,
      copyOriginals
        ? "Photo Export Mode: Original source files (byte-for-byte copy, no re-encoding)"
        : `Target DPI: ${dpi} | JPEG Quality: ${quality}`,
      "================================================================",
      "",
    ];

    let jpegsWritten = 0;

    for (let idx = 0; idx < allItems.length; idx++) {
      const { spreadIdx, item } = allItems[idx];
      step++;
      emit({
        current: step,
        total: Math.max(1, totalSteps),
        stage: "rendering",
        message: `${prefix}${copyOriginals && !options.export_pdf ? "Copying" : "Rendering"} ${item.file_name} (${item.width_mm.toFixed(0)}×${item.height_mm.toFixed(0)} mm)`,
      });

      const file = await resolveFile(item.photo_id);
      if (!file) {
        throw new Error(
          `Original file for "${item.file_name}" is unavailable. Click Rescan/Reconnect on its folder first.`
        );
      }

      const needsRender = options.export_pdf || (options.export_jpegs && !copyOriginals);
      const renderedPhoto = needsRender
        ? await renderPrintPhotoJpeg(file, item, dpi, quality)
        : null;
      if (options.export_pdf && renderedPhoto) {
        rendered.set(item.id, renderedPhoto);
      }

      const sizeTag = `${Math.round(item.width_mm)}x${Math.round(item.height_mm)}mm`;
      const modeTag = item.sizing_mode === "fit_short_edge" ? "fit" : "exact";
      const outExt = copyOriginals ? getFileExt(file.name || item.file_name) : "jpg";
      const outName = `S${String(spreadIdx + 1).padStart(2, "0")}_${item.side}_${String(idx + 1).padStart(3, "0")}_${sanitizeName(stripExt(item.file_name))}_${sizeTag}.${outExt}`;
      const relPath = options.group_jpegs_by_size
        ? `prints/${sizeTag}/${outName}`
        : `prints/${outName}`;

      if (options.export_jpegs) {
        if (copyOriginals) {
          if (albumDir) {
            await writeFileToDir(albumDir, relPath, file);
          } else {
            zipEntries.push({
              name: `${folderName}/${relPath}`,
              data: new Uint8Array(await file.arrayBuffer()),
            });
          }
        } else if (renderedPhoto) {
          if (albumDir) {
            await writeFileToDir(albumDir, relPath, renderedPhoto.bytes);
          } else {
            zipEntries.push({
              name: `${folderName}/${relPath}`,
              data: renderedPhoto.bytes,
            });
          }
        }
        jpegsWritten++;
      }

      const outW = copyOriginals ? item.photo_width : (renderedPhoto?.width ?? item.photo_width);
      const outH = copyOriginals ? item.photo_height : (renderedPhoto?.height ?? item.photo_height);
      manifestLines.push(
        `Spread ${String(spreadIdx + 1).padStart(2, "0")} (${item.side.padEnd(5)}) | ${item.width_mm.toFixed(1)}x${item.height_mm.toFixed(1)} mm [${modeTag}] | ${outW}x${outH} px | ${item.file_name}`
      );
    }

    const manifestText = manifestLines.join("\n") + "\n";
    if (albumDir) {
      await writeFileToDir(albumDir, "print_manifest.txt", manifestText);
    } else {
      zipEntries.push({
        name: `${folderName}/print_manifest.txt`,
        data: new TextEncoder().encode(manifestText),
      });
    }

    let pdfPath: string | null = null;
    if (options.export_pdf) {
      step++;
      emit({
        current: step,
        total: Math.max(1, totalSteps),
        stage: "pdf",
        message: `${prefix}Generating true-scale PDF...`,
      });
      const pdfBytes = buildAlbumPdf(album, spreads, rendered, options.pdf_mode);
      const pdfName = `${albumSlug}_${options.pdf_mode === "guide" ? "gluing_guide" : "print_spreads"}.pdf`;
      if (albumDir) {
        await writeFileToDir(albumDir, pdfName, pdfBytes);
        pdfPath = `${targetDirHandle!.name}/${folderName}/${pdfName}`;
      } else {
        zipEntries.push({ name: `${folderName}/${pdfName}`, data: pdfBytes });
        pdfPath = `${folderName}/${pdfName}`;
      }
    }

    totalJpegsWritten += jpegsWritten;
    albumsExported.push({
      album_id: album.id,
      album_name: album.name,
      output_dir: albumDir
        ? `${targetDirHandle!.name}/${folderName}`
        : `${folderName}/`,
      jpegs_written: jpegsWritten,
      pdf_path: pdfPath,
      manifest_path: albumDir
        ? `${targetDirHandle!.name}/${folderName}/print_manifest.txt`
        : `${folderName}/print_manifest.txt`,
    });
  }

  if (!targetDirHandle && zipEntries.length > 0) {
    const zipBytes = buildStoredZip(zipEntries);
    triggerDownload(
      new Blob([zipBytes.buffer as ArrayBuffer], { type: "application/zip" }),
      "pho_all_albums_export.zip"
    );
  }

  emit({
    current: Math.max(1, totalSteps),
    total: Math.max(1, totalSteps),
    stage: "done",
    message: "Batch export complete",
  });

  return {
    output_dir: targetDirHandle ? targetDirHandle.name : "Browser Downloads (pho_all_albums_export.zip)",
    total_jpegs_written: totalJpegsWritten,
    albums_exported: albumsExported,
    skipped_albums: skippedAlbums,
  };
}
