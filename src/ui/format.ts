/** Number and unit formatting helpers. Geometry is always stored in millimetres. */
export type UnitKey = 'mm' | 'cm' | 'm' | 'in';

export const UNIT_LABEL: Record<UnitKey, string> = { mm: 'mm', cm: 'cm', m: 'm', in: 'in' };

/** mm -> display unit */
export const UNIT_FACTOR: Record<UnitKey, number> = {
  mm: 1,
  cm: 0.1,
  m: 0.001,
  in: 1 / 25.4,
};

export const len = (v: number, u: UnitKey) => v * UNIT_FACTOR[u];
export const area = (v: number, u: UnitKey) => v * UNIT_FACTOR[u] ** 2;
export const inertia = (v: number, u: UnitKey) => v * UNIT_FACTOR[u] ** 4;
export const modulus = (v: number, u: UnitKey) => v * UNIT_FACTOR[u] ** 3;
export const warp = (v: number, u: UnitKey) => v * UNIT_FACTOR[u] ** 6;

export const unitLen = (u: UnitKey) => UNIT_LABEL[u];
export const unitArea = (u: UnitKey) => `${UNIT_LABEL[u]}²`;
export const unitInertia = (u: UnitKey) => `${UNIT_LABEL[u]}⁴`;
export const unitModulus = (u: UnitKey) => `${UNIT_LABEL[u]}³`;
export const unitWarp = (u: UnitKey) => `${UNIT_LABEL[u]}⁶`;

/** Convert a value typed in the display unit into millimetres. */
export const toMm = (v: number, u: UnitKey) => v / UNIT_FACTOR[u];

export function fmt(v: number, digits = 3): string {
  if (!Number.isFinite(v)) return '—';
  if (v === 0) return '0';
  const a = Math.abs(v);
  if (a >= 1e7 || a < 1e-4) return v.toExponential(Math.max(2, digits));
  return v.toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: digits });
}

export function fmtLen(v: number, u: UnitKey, digits = 2) {
  return fmt(len(v, u), digits);
}

export function pct(v: number, digits = 1) {
  return `${v >= 0 ? '+' : ''}${v.toFixed(digits)}%`;
}

export function sig(v: number, digits = 4): string {
  if (!Number.isFinite(v) || v === 0) return '0';
  const a = Math.abs(v);
  const e = Math.floor(Math.log10(a));
  if (e >= -2 && e <= 5) return v.toLocaleString('en-IN', { maximumFractionDigits: Math.max(0, digits - 1 - e) });
  return v.toExponential(digits - 1);
}
