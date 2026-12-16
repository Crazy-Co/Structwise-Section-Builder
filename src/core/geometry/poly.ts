/**
 * Polygon utilities: conversion to/from the polygon-clipping representation,
 * signed areas, arcs, rounding, point tests and simple offsets.
 */
import type { PolySet, Region, Ring, Vec } from '../types';

export type PCPair = [number, number];
export type PCRing = PCPair[];
export type PCPolygon = PCRing[];
export type PCMulti = PCPolygon[];

export const V = (x: number, y: number): Vec => ({ x, y });
export const vsub = (a: Vec, b: Vec): Vec => ({ x: a.x - b.x, y: a.y - b.y });
export const vadd = (a: Vec, b: Vec): Vec => ({ x: a.x + b.x, y: a.y + b.y });
export const vmul = (a: Vec, s: number): Vec => ({ x: a.x * s, y: a.y * s });
export const vlen = (a: Vec): number => Math.hypot(a.x, a.y);
export const vdist = (a: Vec, b: Vec): number => Math.hypot(a.x - b.x, a.y - b.y);
export const vdot = (a: Vec, b: Vec): number => a.x * b.x + a.y * b.y;
export const vcross = (a: Vec, b: Vec): number => a.x * b.y - a.y * b.x;

/** Signed area of a ring (positive for CCW). */
export function ringArea(r: Ring): number {
  let a = 0;
  for (let i = 0, n = r.length; i < n; i++) {
    const p = r[i];
    const q = r[(i + 1) % n];
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
}

export function ringPerimeter(r: Ring): number {
  let p = 0;
  for (let i = 0, n = r.length; i < n; i++) p += vdist(r[i], r[(i + 1) % n]);
  return p;
}

export function polySetArea(ps: PolySet): number {
  let a = 0;
  for (const reg of ps) for (const ring of reg) a += ringArea(ring);
  return a;
}

export interface BBox {
  xmin: number;
  ymin: number;
  xmax: number;
  ymax: number;
  w: number;
  h: number;
}

export function bboxOf(ps: PolySet): BBox {
  let xmin = Infinity;
  let ymin = Infinity;
  let xmax = -Infinity;
  let ymax = -Infinity;
  for (const reg of ps)
    for (const ring of reg)
      for (const p of ring) {
        if (p.x < xmin) xmin = p.x;
        if (p.y < ymin) ymin = p.y;
        if (p.x > xmax) xmax = p.x;
        if (p.y > ymax) ymax = p.y;
      }
  if (!Number.isFinite(xmin)) return { xmin: 0, ymin: 0, xmax: 0, ymax: 0, w: 0, h: 0 };
  return { xmin, ymin, xmax, ymax, w: xmax - xmin, h: ymax - ymin };
}

export function centreOf(ps: PolySet): Vec {
  const b = bboxOf(ps);
  return { x: (b.xmin + b.xmax) / 2, y: (b.ymin + b.ymax) / 2 };
}

// ---------------------------------------------------------------- conversion
export function toPC(ps: PolySet): PCMulti {
  const out: PCMulti = [];
  for (const reg of ps) {
    if (!reg.length || reg[0].length < 3) continue;
    out.push(reg.map((ring) => ring.map((p) => [p.x, p.y] as PCPair)));
  }
  return out;
}

export function fromPC(mp: PCMulti | null | undefined): PolySet {
  if (!mp) return [];
  const out: PolySet = [];
  for (const poly of mp) {
    const reg: Region = [];
    for (const ring of poly) {
      if (ring.length < 3) continue;
      const raw: Ring = ring.map((p) => ({ x: p[0], y: p[1] }));
      const r = dedupeRing(raw, 1e-9);
      if (r.length >= 3 && Math.abs(ringArea(r)) > 1e-10) reg.push(r);
    }
    if (reg.length) out.push(reg);
  }
  return out;
}

/** Normalise orientation: outer rings CCW, holes CW. */
export function normaliseOrientation(ps: PolySet): PolySet {
  return ps.map((reg) =>
    reg.map((ring, i) => {
      const ccw = ringArea(ring) > 0;
      const wantCCW = i === 0;
      return ccw === wantCCW ? ring : [...ring].reverse();
    }),
  );
}

export function clonePolySet(ps: PolySet): PolySet {
  return ps.map((reg) => reg.map((ring) => ring.map((p) => ({ x: p.x, y: p.y }))));
}

// ---------------------------------------------------------------- geometry helpers
export function arcPts(cx: number, cy: number, r: number, a0: number, a1: number, n?: number): Vec[] {
  const sweep = Math.abs(a1 - a0);
  const steps = Math.max(2, n ?? Math.max(3, Math.ceil((sweep / (Math.PI / 2)) * 6)));
  const out: Vec[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = a0 + ((a1 - a0) * i) / steps;
    out.push({ x: cx + r * Math.cos(t), y: cy + r * Math.sin(t) });
  }
  return out;
}

export function circleRing(cx: number, cy: number, r: number, seg = 64): Ring {
  const out: Ring = [];
  for (let i = 0; i < seg; i++) {
    const t = (2 * Math.PI * i) / seg;
    out.push({ x: cx + r * Math.cos(t), y: cy + r * Math.sin(t) });
  }
  return out;
}

export function rectRing(x0: number, y0: number, x1: number, y1: number): Ring {
  return [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 },
  ];
}

/** Rounded rectangle centred at (cx,cy), width w (x), height h (y), corner radius r. */
export function roundedRectRing(cx: number, cy: number, w: number, h: number, r: number): Ring {
  const hw = w / 2;
  const hh = h / 2;
  const rr = Math.max(0, Math.min(r, Math.min(hw, hh) - 1e-9));
  if (rr <= 1e-9) return rectRing(cx - hw, cy - hh, cx + hw, cy + hh);
  const out: Ring = [];
  out.push({ x: cx - hw + rr, y: cy - hh });
  out.push({ x: cx + hw - rr, y: cy - hh });
  out.push(...arcPts(cx + hw - rr, cy - hh + rr, rr, -Math.PI / 2, 0));
  out.push({ x: cx + hw, y: cy + hh - rr });
  out.push(...arcPts(cx + hw - rr, cy + hh - rr, rr, 0, Math.PI / 2));
  out.push({ x: cx - hw + rr, y: cy + hh });
  out.push(...arcPts(cx - hw + rr, cy + hh - rr, rr, Math.PI / 2, Math.PI));
  out.push({ x: cx - hw, y: cy - hh + rr });
  out.push(...arcPts(cx - hw + rr, cy - hh + rr, rr, Math.PI, (3 * Math.PI) / 2));
  return dedupeRing(out);
}

export function dedupeRing(r: Ring, tol = 1e-9): Ring {
  const out: Ring = [];
  for (const p of r) {
    const last = out[out.length - 1];
    if (!last || vdist(last, p) > tol) out.push(p);
  }
  while (out.length > 2 && vdist(out[0], out[out.length - 1]) <= tol) out.pop();
  return out;
}

export function pointInRing(pt: Vec, ring: Ring): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i].x;
    const yi = ring[i].y;
    const xj = ring[j].x;
    const yj = ring[j].y;
    if (yi > pt.y !== yj > pt.y && pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function pointInPolySet(pt: Vec, ps: PolySet): boolean {
  for (const reg of ps) {
    if (!reg.length) continue;
    if (!pointInRing(pt, reg[0])) continue;
    let inHole = false;
    for (let i = 1; i < reg.length; i++) if (pointInRing(pt, reg[i])) inHole = true;
    if (!inHole) return true;
  }
  return false;
}

/** Distance from a point to the nearest boundary segment of the set. */
export function distToBoundary(pt: Vec, ps: PolySet): number {
  let best = Infinity;
  for (const reg of ps)
    for (const ring of reg)
      for (let i = 0, n = ring.length; i < n; i++) {
        const a = ring[i];
        const b = ring[(i + 1) % n];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const L2 = dx * dx + dy * dy;
        let t = L2 > 0 ? ((pt.x - a.x) * dx + (pt.y - a.y) * dy) / L2 : 0;
        t = Math.max(0, Math.min(1, t));
        const d = Math.hypot(pt.x - (a.x + t * dx), pt.y - (a.y + t * dy));
        if (d < best) best = d;
      }
  return best;
}

/** True when the ring has any pair of non-adjacent edges that intersect. */
export function ringSelfIntersects(ring: Ring): boolean {
  const n = ring.length;
  const seg = (i: number) => [ring[i % n], ring[(i + 1) % n]] as [Vec, Vec];
  for (let i = 0; i < n; i++) {
    const [a, b] = seg(i);
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const [c, d] = seg(j);
      if (segIntersect(a, b, c, d)) return true;
    }
  }
  return false;
}

export function segIntersect(a: Vec, b: Vec, c: Vec, d: Vec): boolean {
  const d1 = vcross(vsub(b, a), vsub(c, a));
  const d2 = vcross(vsub(b, a), vsub(d, a));
  const d3 = vcross(vsub(d, c), vsub(a, c));
  const d4 = vcross(vsub(d, c), vsub(b, c));
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

/**
 * Simple polygon offset by moving each vertex along the angle bisector.
 * Positive = outward for a CCW ring. Adequate for CAD-style editing;
 * not a full mitre/round offset algorithm.
 */
export function offsetRing(ring: Ring, d: number): Ring {
  const n = ring.length;
  if (n < 3) return ring.map((p) => ({ ...p }));
  const ccw = ringArea(ring) > 0;
  const s = ccw ? d : -d;
  const out: Ring = [];
  for (let i = 0; i < n; i++) {
    const p0 = ring[(i - 1 + n) % n];
    const p1 = ring[i];
    const p2 = ring[(i + 1) % n];
    const e1 = vsub(p1, p0);
    const e2 = vsub(p2, p1);
    const l1 = vlen(e1) || 1;
    const l2 = vlen(e2) || 1;
    // outward normals for CCW ring
    const n1 = { x: e1.y / l1, y: -e1.x / l1 };
    const n2 = { x: e2.y / l2, y: -e2.x / l2 };
    let bx = n1.x + n2.x;
    let by = n1.y + n2.y;
    const bl = Math.hypot(bx, by);
    if (bl < 1e-9) {
      out.push({ x: p1.x + n1.x * s, y: p1.y + n1.y * s });
      continue;
    }
    bx /= bl;
    by /= bl;
    const cosHalf = Math.max(0.25, vdot({ x: bx, y: by }, n1));
    const dist = s / cosHalf;
    out.push({ x: p1.x + bx * dist, y: p1.y + by * dist });
  }
  return out;
}

/** Remove collinear vertices, keeping the ring shape. */
export function simplifyRing(ring: Ring, tol = 1e-7): Ring {
  const out: Ring = [];
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const a = ring[(i - 1 + n) % n];
    const b = ring[i];
    const c = ring[(i + 1) % n];
    const cross = Math.abs(vcross(vsub(b, a), vsub(c, b)));
    const len = vlen(vsub(c, a)) || 1;
    if (cross / len > tol) out.push(b);
  }
  return out.length >= 3 ? out : ring;
}

/** Rectangle ring from two opposite corners (CCW). */
export function rectFromCorners(a: Vec, b: Vec): Ring {
  const x0 = Math.min(a.x, b.x);
  const x1 = Math.max(a.x, b.x);
  const y0 = Math.min(a.y, b.y);
  const y1 = Math.max(a.y, b.y);
  return rectRing(x0, y0, x1, y1);
}

/** Converts a line path into a closed stroke outline of the given thickness. */
export function strokePath(points: Vec[], thickness: number, closed = false): PolySet {
  const h = thickness / 2;
  if (points.length < 2) return [];
  const left: Vec[] = [];
  const right: Vec[] = [];
  const pts = closed ? [...points, points[0]] : points;
  for (let i = 0; i < pts.length; i++) {
    const prev = i > 0 ? pts[i - 1] : null;
    const next = i < pts.length - 1 ? pts[i + 1] : null;
    const p = pts[i];
    const dirIn = prev ? vsub(p, prev) : null;
    const dirOut = next ? vsub(next, p) : null;
    let nx: number;
    let ny: number;
    if (dirIn && dirOut) {
      const a = vmul(dirIn, 1 / (vlen(dirIn) || 1));
      const b = vmul(dirOut, 1 / (vlen(dirOut) || 1));
      const an = { x: a.y, y: -a.x };
      const bn = { x: b.y, y: -b.x };
      let mx = an.x + bn.x;
      let my = an.y + bn.y;
      const ml = Math.hypot(mx, my) || 1;
      mx /= ml;
      my /= ml;
      const cosHalf = Math.max(0.3, vdot({ x: mx, y: my }, an));
      nx = mx / cosHalf;
      ny = my / cosHalf;
    } else {
      const d = (dirIn ?? dirOut)!;
      const l = vlen(d) || 1;
      nx = d.y / l;
      ny = -d.x / l;
    }
    left.push({ x: p.x + nx * h, y: p.y + ny * h });
    right.push({ x: p.x - nx * h, y: p.y - ny * h });
  }
  const outer: Ring = [...left, ...right.reverse()];
  return [[dedupeRing(outer)]];
}

/** Smooths corner `b` between `a -> b -> c` with either a circular fillet (`size` = radius) or equal-leg chamfer (`size` = setback). */
export function smoothCornerPts(
  a: Vec,
  b: Vec,
  c: Vec,
  mode: 'fillet' | 'chamfer',
  size: number,
  segments = 6,
  maxFrac = 0.49,
): Vec[] {
  if (!Number.isFinite(size) || size <= 0) return [b];
  const u = vsub(a, b);
  const w = vsub(c, b);
  const lu = vlen(u);
  const lw = vlen(w);
  if (lu < 1e-9 || lw < 1e-9) return [b];
  const ux = u.x / lu;
  const uy = u.y / lu;
  const wx = w.x / lw;
  const wy = w.y / lw;
  const cosT = Math.max(-1, Math.min(1, ux * wx + uy * wy));
  const theta = Math.acos(cosT);
  if (theta < 1e-6 || Math.PI - theta < 1e-6) return [b];
  if (mode === 'chamfer') {
    const t = Math.min(size, lu * maxFrac, lw * maxFrac);
    if (t <= 1e-9) return [b];
    return [{ x: b.x + ux * t, y: b.y + uy * t }, { x: b.x + wx * t, y: b.y + wy * t }];
  }
  const tanHalf = Math.tan(theta / 2);
  const t = Math.min(size / tanHalf, lu * maxFrac, lw * maxFrac);
  const rEff = t * tanHalf;
  if (rEff <= 1e-9) return [b];
  const p1 = { x: b.x + ux * t, y: b.y + uy * t };
  const p2 = { x: b.x + wx * t, y: b.y + wy * t };
  const bis = { x: ux + wx, y: uy + wy };
  const bl = Math.hypot(bis.x, bis.y) || 1;
  const distC = rEff / Math.sin(theta / 2);
  const cx = b.x + (bis.x / bl) * distC;
  const cy = b.y + (bis.y / bl) * distC;
  const a0 = Math.atan2(p1.y - cy, p1.x - cx);
  const a1 = Math.atan2(p2.y - cy, p2.x - cx);
  let sweep = a1 - a0;
  while (sweep > Math.PI) sweep -= 2 * Math.PI;
  while (sweep < -Math.PI) sweep += 2 * Math.PI;
  const steps = Math.max(2, segments);
  const pts: Vec[] = [];
  for (let k = 0; k <= steps; k++) {
    const ang = a0 + (sweep * k) / steps;
    pts.push({ x: cx + rEff * Math.cos(ang), y: cy + rEff * Math.sin(ang) });
  }
  return pts;
}

/** Fillet the vertices of a closed ring with the given radius. */
export function filletRing(ring: Ring, radius: number, segments = 6): Ring {
  const n = ring.length;
  if (radius <= 0 || n < 3) return ring;
  const out: Ring = [];
  for (let i = 0; i < n; i++) {
    out.push(...smoothCornerPts(ring[(i - 1 + n) % n], ring[i], ring[(i + 1) % n], 'fillet', radius, segments, 0.49));
  }
  return dedupeRing(out);
}
