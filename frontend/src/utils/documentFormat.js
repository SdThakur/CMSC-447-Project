/**
 * Display helpers for the Documents page: real sizes, friendly sheet names
 * and file kinds.
 */

/** 1536 → "1.5 KB". Unknown or zero sizes return "—" rather than "0 B". */
export function formatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return '—';
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v >= 10 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

const EXT_KIND = {
  pdf: 'pdf',
  png: 'image', jpg: 'image', jpeg: 'image', webp: 'image', gif: 'image', tif: 'image', tiff: 'image', svg: 'image', heic: 'image',
  xlsx: 'spreadsheet', xls: 'spreadsheet', csv: 'spreadsheet', ods: 'spreadsheet',
  dwg: 'cad', dxf: 'cad', rvt: 'cad', ifc: 'cad',
};

/** pdf | image | spreadsheet | cad | other, from a file name, path or MIME type. */
export function fileKind(nameOrType = '') {
  const s = String(nameOrType || '').toLowerCase();
  if (s.startsWith('image/')) return 'image';
  if (s === 'application/pdf') return 'pdf';
  const ext = s.split('?')[0].split('.').pop();
  return EXT_KIND[ext] || 'other';
}

/** "A-101 Engineering, Ground Floor" */
export function sheetDisplayName(sheet = {}) {
  const place = [sheet.building_name, sheet.floor_level].filter(Boolean).join(', ');
  const label = [sheet.sheet_number, place || sheet.name].filter(Boolean).join(' ');
  return label || sheet.name || 'Drawing sheet';
}

const PAPER = [
  [8.5, 11, 'Letter'],
  [11, 17, 'Tabloid'],
  [18, 24, 'ARCH C'],
  [24, 36, 'ARCH D'],
  [36, 48, 'ARCH E'],
];

/** "ARCH D, 36 × 24 in" from PDF points; "" when unknown. */
export function paperSize(widthPts, heightPts) {
  const w = Number(widthPts) / 72;
  const h = Number(heightPts) / 72;
  if (!(w > 0 && h > 0)) return '';
  const fmt = (x) => (Math.abs(x - Math.round(x)) < 0.05 ? String(Math.round(x)) : x.toFixed(1));
  const [short, long] = w < h ? [w, h] : [h, w];
  const named = PAPER.find(([a, b]) => Math.abs(a - short) < 0.3 && Math.abs(b - long) < 0.3);
  const dims = `${fmt(w)} × ${fmt(h)} in`;
  return named ? `${named[2]}, ${dims}` : dims;
}

/** Size column for a sheet: pages and paper size for PDFs, "Image" for images. */
export function sheetSizeLabel(sheet = {}) {
  const kind = fileKind(sheet.file_name || sheet.file_path);
  if (kind === 'image') return 'Image';
  const pages = Number(sheet.page_count) > 1 ? `${sheet.page_count} pages` : '';
  const paper = paperSize(sheet.width_pts, sheet.height_pts);
  return [paper, pages].filter(Boolean).join(' · ') || 'PDF';
}
