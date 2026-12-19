import { TRADES } from '../data/constants';

const DISCIPLINE_TO_TRADE = {
  architectural: 'AC',
  mechanical: 'MP',
  plumbing: 'MP',
  electrical: 'EL',
  fire: 'FP',
  'fire protection': 'FP',
  structural: 'ST',
  glazing: 'GL',
  drywall: 'DW',
  flooring: 'FL',
};

/** The trade record (code, name, color) for a pin, from its trade code or discipline. */
export function resolveTradeInfo(pin) {
  const raw = (pin?.trade || pin?.stamp_initials || '').toString().trim().toUpperCase();
  if (raw && TRADES[raw]) return TRADES[raw];
  const disc = (pin?.discipline || '').toString().trim().toLowerCase();
  const mappedCode = DISCIPLINE_TO_TRADE[disc];
  if (mappedCode && TRADES[mappedCode]) return TRADES[mappedCode];
  if (raw) return { code: raw.slice(0, 2), name: raw, color: 'var(--amber)' };
  return TRADES.AC || { code: 'AC', name: 'Architectural', color: '#4F46E5' };
}

/** True when a pin belongs to the given sheet (by id or sheet number). */
export function pinIsOnSheet(pin, sheet) {
  if (!pin || !sheet) return false;
  return Boolean(
    (pin.sheetId && pin.sheetId === sheet.id)
    || (pin.sheet_id && pin.sheet_id === sheet.id)
    || (pin.sheetNumber && pin.sheetNumber === sheet.number)
    || (pin.sheet_number && pin.sheet_number === sheet.sheet_number)
  );
}
