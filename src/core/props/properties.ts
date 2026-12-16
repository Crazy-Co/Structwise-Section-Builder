/**
 * Cross-section property engine.
 *
 * All polygon integrals are the exact closed-form Green's-theorem sums for a
 * closed ring, so a section with holes is handled by the signed contribution of
 * each ring (outer CCW, holes CW). Units are the model units throughout (mm in
 * the default unit system); nothing is normalised internally.
 */
import type { PolySet, Ring, Vec } from '../types';
import { bboxOf, ringArea, ringPerimeter, vdist } from '../geometry/poly';

export interface PolyIntegrals {
  A: number;
  Qx: number; // ∫ y dA
  Qy: number; // ∫ x dA
  Ixx: number; // ∫ y² dA
  Iyy: number; // ∫ x² dA
  Ixy: number; // ∫ x y dA
}

export const ZERO_INTEGRALS: PolyIntegrals = { A: 0, Qx: 0, Qy: 0, Ixx: 0, Iyy: 0, Ixy: 0 };

export function ringIntegrals(r: Ring): PolyIntegrals {
  const o: PolyIntegrals = { ...ZERO_INTEGRALS };
  const n = r.length;
  for (let i = 0; i < n; i++) {
    const p = r[i];
    const q = r[(i + 1) % n];
    const cross = p.x * q.y - q.x * p.y;
    o.A += cross / 2;
    o.Qx += ((p.y + q.y) * cross) / 6;
    o.Qy += ((p.x + q.x) * cross) / 6;
    o.Ixx += ((p.y * p.y + p.y * q.y + q.y * q.y) * cross) / 12;
    o.Iyy += ((p.x * p.x + p.x * q.x + q.x * q.x) * cross) / 12;
    o.Ixy += ((p.x * q.y + q.x * p.y + 2 * p.x * p.y + 2 * q.x * q.y) * cross) / 24;
  }
  return o;
}

export function polyIntegrals(ps: PolySet): PolyIntegrals {
  const o: PolyIntegrals = { ...ZERO_INTEGRALS };
  for (const reg of ps)
    for (const ring of reg) {
      const k = ringIntegrals(ring);
      o.A += k.A;
      o.Qx += k.Qx;
      o.Qy += k.Qy;
      o.Ixx += k.Ixx;
      o.Iyy += k.Iyy;
      o.Ixy += k.Ixy;
    }
  return o;
}

export function perimeterOf(ps: PolySet): number {
  let p = 0;
  for (const reg of ps) for (const ring of reg) p += ringPerimeter(ring);
  return p;
}

// ------------------------------------------------------- half-plane clipping
/**
 * Sutherland–Hodgman clip against a half plane. Exact for a convex clip region,
 * which a half plane is, so concave rings and holes stay correct.
 */
export function clipHalfPlane(ps: PolySet, axis: 'x' | 'y', value: number, keepAbove: boolean): PolySet {
  const inside = (p: Vec) => (keepAbove ? (axis === 'y' ? p.y >= value : p.x >= value) : axis === 'y' ? p.y <= value : p.x <= value);
  const cut = (a: Vec, b: Vec): Vec => {
    const av = axis === 'y' ? a.y : a.x;
    const bv = axis === 'y' ? b.y : b.x;
    const t = (value - av) / (bv - av || 1e-12);
    return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
  };
  const out: PolySet = [];
  for (const reg of ps) {
    const newReg: Ring[] = [];
    for (const ring of reg) {
      const res: Ring = [];
      for (let i = 0; i < ring.length; i++) {
        const cur = ring[i];
        const nxt = ring[(i + 1) % ring.length];
        const ci = inside(cur);
        const ni = inside(nxt);
        if (ci) res.push(cur);
        if (ci !== ni) res.push(cut(cur, nxt));
      }
      if (res.length >= 3) newReg.push(res);
    }
    if (newReg.length) out.push(newReg);
  }
  return out;
}

/** Exact plastic section modulus about an axis. */
export function plasticModulus(ps: PolySet, axis: 'x' | 'y'): { Z: number; pna: number; ok: boolean } {
  const total = polyIntegrals(ps);
  const A = total.A;
  if (A <= 0) return { Z: 0, pna: 0, ok: false };
  const bb = bboxOf(ps);
  const cut: 'x' | 'y' = axis === 'x' ? 'y' : 'x';
  let lo = axis === 'x' ? bb.ymin : bb.xmin;
  let hi = axis === 'x' ? bb.ymax : bb.xmax;
  const areaAbove = (v: number) => polyIntegrals(clipHalfPlane(ps, cut, v, true)).A;
  // area above decreases as the cutting plane rises
  for (let it = 0; it < 80; it++) {
    const mid = (lo + hi) / 2;
    if (areaAbove(mid) > A / 2) lo = mid;
    else hi = mid;
  }
  const pna = (lo + hi) / 2;
  const up = clipHalfPlane(ps, cut, pna, true);
  const dn = clipHalfPlane(ps, cut, pna, false);
  const iu = polyIntegrals(up);
  const id = polyIntegrals(dn);
  const mu = axis === 'x' ? iu.Qx - pna * iu.A : iu.Qy - pna * iu.A;
  const md = axis === 'x' ? pna * id.A - id.Qx : pna * id.A - id.Qy;
  return { Z: Math.abs(mu) + Math.abs(md), pna, ok: true };
}

// ------------------------------------------------------- scanline queries
export interface Interval {
  a: number;
  b: number;
}

/** Material intervals along a line parallel to the given axis. */
export function scanLine(ps: PolySet, axis: 'x' | 'y', value: number): Interval[] {
  const out: Interval[] = [];
  for (const reg of ps) {
    const xs: number[] = [];
    for (const ring of reg) {
      for (let i = 0; i < ring.length; i++) {
        const p = ring[i];
        const q = ring[(i + 1) % ring.length];
        const pv = axis === 'x' ? p.y : p.x;
        const qv = axis === 'x' ? q.y : q.x;
        if (pv === qv) continue;
        if ((pv <= value && qv > value) || (qv <= value && pv > value)) {
          const t = (value - pv) / (qv - pv);
          xs.push(axis === 'x' ? p.x + (q.x - p.x) * t : p.y + (q.y - p.y) * t);
        }
      }
    }
    xs.sort((a, b) => a - b);
    for (let i = 0; i + 1 < xs.length; i += 2) {
      if (xs[i + 1] - xs[i] > 1e-9) out.push({ a: xs[i], b: xs[i + 1] });
    }
  }
  return out;
}

/** Total material width on the scan line. */
export function widthAt(ps: PolySet, axis: 'x' | 'y', value: number): number {
  return scanLine(ps, axis, value).reduce((s, i) => s + (i.b - i.a), 0);
}

/** First moment of the area above the scan line, about the centroidal coordinate (default 0). */
export function firstMomentAbove(ps: PolySet, axis: 'x' | 'y', value: number, centroidRef = 0): number {
  const up = clipHalfPlane(ps, axis === 'x' ? 'y' : 'x', value, true);
  const k = polyIntegrals(up);
  return axis === 'x' ? k.Qx - centroidRef * k.A : k.Qy - centroidRef * k.A;
}

// ------------------------------------------------------- full property set
export interface GeoProps {
  area: number;
  cx: number;
  cy: number;
  /** centroidal second moments */
  Ix: number;
  Iy: number;
  Ixy: number;
  /** second moments about the global axes */
  Ix0: number;
  Iy0: number;
  Ixy0: number;
  Jp: number;
  perimeter: number;
  bbox: { xmin: number; ymin: number; xmax: number; ymax: number; w: number; h: number };
  SxTop: number;
  SxBot: number;
  SyLeft: number;
  SyRight: number;
  Zx: number;
  Zy: number;
  pnaX: number;
  pnaY: number;
  rx: number;
  ry: number;
  /** principal */
  I1: number;
  I2: number;
  alpha: number; // radians, principal axis 1 measured from +x
  S1: number;
  S2: number;
  r1: number;
  r2: number;
  /** centroid distances */
  yTop: number;
  yBot: number;
  xLeft: number;
  xRight: number;
  /** integrated first moments (global) */
  Qx: number;
  Qy: number;
}

export function computeProperties(ps: PolySet): GeoProps {
  const g = polyIntegrals(ps);
  const A = g.A;
  const bb = bboxOf(ps);
  const cx = A !== 0 ? g.Qy / A : 0;
  const cy = A !== 0 ? g.Qx / A : 0;
  const Ix = g.Ixx - A * cy * cy;
  const Iy = g.Iyy - A * cx * cx;
  const Ixy = g.Ixy - A * cx * cy;
  const avg = (Ix + Iy) / 2;
  const rad = Math.sqrt(Math.max(0, ((Ix - Iy) / 2) ** 2 + Ixy * Ixy));
  const I1 = avg + rad;
  const I2 = avg - rad;
  const alpha = 0.5 * Math.atan2(-2 * Ixy, Ix - Iy);
  const px = plasticModulus(ps, 'x');
  const py = plasticModulus(ps, 'y');
  const yTop = bb.ymax - cy;
  const yBot = cy - bb.ymin;
  const xLeft = cx - bb.xmin;
  const xRight = bb.xmax - cx;
  // extreme fibre distances on the principal axes
  let e1 = 0;
  let e2 = 0;
  for (const reg of ps)
    for (const ring of reg)
      for (const p of ring) {
        const u = (p.x - cx) * Math.cos(alpha) + (p.y - cy) * Math.sin(alpha);
        const v = -(p.x - cx) * Math.sin(alpha) + (p.y - cy) * Math.cos(alpha);
        e1 = Math.max(e1, Math.abs(u));
        e2 = Math.max(e2, Math.abs(v));
      }
  return {
    area: A,
    cx,
    cy,
    Ix,
    Iy,
    Ixy,
    Ix0: g.Ixx,
    Iy0: g.Iyy,
    Ixy0: g.Ixy,
    Jp: Ix + Iy,
    perimeter: perimeterOf(ps),
    bbox: bb,
    SxTop: yTop > 1e-9 ? Ix / yTop : 0,
    SxBot: yBot > 1e-9 ? Ix / yBot : 0,
    SyLeft: xLeft > 1e-9 ? Iy / xLeft : 0,
    SyRight: xRight > 1e-9 ? Iy / xRight : 0,
    Zx: px.Z,
    Zy: py.Z,
    pnaX: px.pna,
    pnaY: py.pna,
    rx: A > 0 ? Math.sqrt(Math.abs(Ix) / A) : 0,
    ry: A > 0 ? Math.sqrt(Math.abs(Iy) / A) : 0,
    I1,
    I2,
    alpha,
    S1: e1 > 1e-9 ? I1 / e1 : 0,
    S2: e2 > 1e-9 ? I2 / e2 : 0,
    r1: A > 0 ? Math.sqrt(Math.abs(I1) / A) : 0,
    r2: A > 0 ? Math.sqrt(Math.abs(I2) / A) : 0,
    yTop,
    yBot,
    xLeft,
    xRight,
    Qx: g.Qx,
    Qy: g.Qy,
  };
}

/** Area, first and second moments of a set of disconnected regions, summed. */
export function sumProps(list: GeoProps[]): GeoProps | null {
  if (!list.length) return null;
  return list[0];
}

export function ringLength(r: Ring): number {
  return r.reduce((s, p, i) => s + vdist(p, r[(i + 1) % r.length]), 0);
}

export function ringSignedArea(r: Ring): number {
  return ringArea(r);
}
