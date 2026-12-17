import { describe, it, expect } from 'vitest';
import { formatBytes, fileKind, sheetDisplayName, paperSize, sheetSizeLabel } from '../utils/documentFormat';

describe('documentFormat', () => {
  it('formats real sizes and hides unknown ones', () => {
    expect(formatBytes(0)).toBe('—');
    expect(formatBytes(undefined)).toBe('—');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(430080)).toBe('420 KB');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 MB');
  });
  it('tells PDFs from images', () => {
    expect(fileKind('A101.PDF')).toBe('pdf');
    expect(fileKind('site.jpeg')).toBe('image');
    expect(fileKind('image/png')).toBe('image');
    expect(fileKind('notes')).toBe('other');
  });
  it('names sheets by number and place', () => {
    expect(sheetDisplayName({ sheet_number: 'A-101', building_name: 'Engineering', floor_level: 'Ground Floor' }))
      .toBe('A-101 Engineering, Ground Floor');
    expect(sheetDisplayName({ name: 'Roof plan' })).toBe('Roof plan');
  });
  it('describes sheet paper size and pages', () => {
    expect(paperSize(2592, 1728)).toBe('ARCH D, 36 × 24 in');
    expect(sheetSizeLabel({ file_name: 'a.pdf', width_pts: 2592, height_pts: 1728, page_count: 3 })).toBe('ARCH D, 36 × 24 in · 3 pages');
    expect(sheetSizeLabel({ file_name: 'scan.png' })).toBe('Image');
  });
});
