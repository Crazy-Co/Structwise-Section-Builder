/**
 * Freehand stroke shape recognizer: converts hand-drawn points into
 * parametric structural templates or clean simplified polygon geometry.
 */
import type { PolySet, Ring, TemplateId, Vec } from '../types';
import { bboxOf, dedupeRing, normaliseOrientation, pointInPolySet, ringArea, strokePath, vcross, vdist, vsub } from './poly';
import { centrePolySet } from './ops';
import { buildTemplate } from './shapes';

export interface RecognizedShape {
  name: string;
  detectedLabel: string;
  template?: TemplateId;
  params?: Record<string, number>;
  geometry: PolySet;
  dx: number;
  dy: number;
  rot: number;
  customPoints?: Vec[];
  customPaths?: { points: Vec[]; thickness: number }[];
}

function roundSnap(v: number, snap: number): number {
  const s = snap > 0 ? snap : 1;
  return Math.max(1, Math.round(v / s) * s);
}

function roundSignedSnap(v: number, snap: number): number {
  const s = snap > 0 ? snap : 1;
  return Math.round(v / s) * s;
}

function snapAngle(deg: number): number {
  const norm = ((deg % 360) + 360) % 360;
  for (const target of [0, 90, 180, 270, 360]) {
    if (Math.abs(norm - target) <= 10) return target % 360;
  }
  return Math.round(norm);
}

function perpDist(p: Vec, a: Vec, b: Vec): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  if (l2 < 1e-12) return vdist(p, a);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function rdpOpen(pts: Vec[], eps: number): Vec[] {
  if (pts.length <= 2) return pts;
  let maxD = 0;
  let idx = 0;
  const a = pts[0];
  const b = pts[pts.length - 1];
  for (let i = 1; i < pts.length - 1; i++) {
    const d = perpDist(pts[i], a, b);
    if (d > maxD) {
      maxD = d;
      idx = i;
    }
  }
  if (maxD > eps) {
    const left = rdpOpen(pts.slice(0, idx + 1), eps);
    const right = rdpOpen(pts.slice(idx), eps);
    return [...left.slice(0, -1), ...right];
  }
  return [a, b];
}

function rdpClosed(pts: Vec[], eps: number): Ring {
  if (pts.length <= 3) return pts;
  // Split at the two farthest vertices so closed simplification has no seam bias.
  let ia = 0;
  let ib = 0;
  let best = -1;
  const step = Math.max(1, Math.floor(pts.length / 40));
  for (let i = 0; i < pts.length; i += step) {
    for (let j = i + 1; j < pts.length; j += step) {
      const d = vdist(pts[i], pts[j]);
      if (d > best) {
        best = d;
        ia = i;
        ib = j;
      }
    }
  }
  if (ia === ib) return pts;
  const [i0, i1] = ia < ib ? [ia, ib] : [ib, ia];
  const half1 = rdpOpen(pts.slice(i0, i1 + 1), eps);
  const half2 = rdpOpen([...pts.slice(i1), ...pts.slice(0, i0 + 1)], eps);
  const merged = [...half1.slice(0, -1), ...half2.slice(0, -1)];
  return removeNearCollinear(dedupeRing(merged, eps * 0.35), 0.22);
}

function removeNearCollinear(ring: Ring, minTurnRad: number): Ring {
  let r = [...ring];
  let changed = true;
  while (changed && r.length > 3) {
    changed = false;
    const next: Ring = [];
    const n = r.length;
    for (let i = 0; i < n; i++) {
      const a = r[(i - 1 + n) % n];
      const b = r[i];
      const c = r[(i + 1) % n];
      const u = vsub(b, a);
      const v = vsub(c, b);
      const lu = Math.hypot(u.x, u.y);
      const lv = Math.hypot(v.x, v.y);
      if (lu < 1e-6 || lv < 1e-6) {
        changed = true;
        continue;
      }
      const cosT = Math.max(-1, Math.min(1, (u.x * v.x + u.y * v.y) / (lu * lv)));
      const ang = Math.acos(cosT);
      if (ang < minTurnRad) {
        changed = true;
        continue;
      }
      next.push(b);
    }
    if (next.length >= 3) r = next;
    else break;
  }
  return r;
}

function resampleClosed(pts: Vec[], n: number): Vec[] {
  const closed = [...pts, pts[0]];
  const cum: number[] = [0];
  for (let i = 1; i < closed.length; i++) cum.push(cum[i - 1] + vdist(closed[i - 1], closed[i]));
  const total = cum[cum.length - 1] || 1;
  const out: Vec[] = [];
  let seg = 0;
  for (let k = 0; k < n; k++) {
    const target = (k / n) * total;
    while (seg < cum.length - 2 && cum[seg + 1] < target) seg++;
    const segLen = cum[seg + 1] - cum[seg] || 1;
    const t = (target - cum[seg]) / segLen;
    out.push({
      x: closed[seg].x + (closed[seg + 1].x - closed[seg].x) * t,
      y: closed[seg].y + (closed[seg + 1].y - closed[seg].y) * t,
    });
  }
  return out;
}

function polyIoU(a: PolySet, b: PolySet, samples = 14): number {
  const ba = bboxOf(a);
  const bb = bboxOf(b);
  const xmin = Math.min(ba.xmin, bb.xmin);
  const ymin = Math.min(ba.ymin, bb.ymin);
  const xmax = Math.max(ba.xmax, bb.xmax);
  const ymax = Math.max(ba.ymax, bb.ymax);
  const w = xmax - xmin || 1;
  const h = ymax - ymin || 1;
  let inter = 0;
  let uni = 0;
  for (let ix = 0; ix < samples; ix++) {
    for (let iy = 0; iy < samples; iy++) {
      const p = { x: xmin + ((ix + 0.5) / samples) * w, y: ymin + ((iy + 0.5) / samples) * h };
      const inA = pointInPolySet(p, a);
      const inB = pointInPolySet(p, b);
      if (inA && inB) inter++;
      if (inA || inB) uni++;
    }
  }
  return uni > 0 ? inter / uni : 0;
}

function rotatePoly(ps: PolySet, deg: number): PolySet {
  const rad = (deg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return ps.map((reg) => reg.map((ring) => ring.map((p) => ({ x: p.x * c - p.y * s, y: p.x * s + p.y * c }))));
}

function dominantAngleDeg(ring: Ring): number {
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    const len = vdist(a, b);
    const ang = Math.atan2(b.y - a.y, b.x - a.x) * 4;
    sx += len * Math.cos(ang);
    sy += len * Math.sin(ang);
  }
  return ((Math.atan2(sy, sx) / 4) * 180) / Math.PI;
}

function rotatedBounds(ring: Ring, deg: number) {
  const rad = (-deg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  let xmin = Infinity;
  let ymin = Infinity;
  let xmax = -Infinity;
  let ymax = -Infinity;
  for (const p of ring) {
    const rx = p.x * c - p.y * s;
    const ry = p.x * s + p.y * c;
    if (rx < xmin) xmin = rx;
    if (ry < ymin) ymin = ry;
    if (rx > xmax) xmax = rx;
    if (ry > ymax) ymax = ry;
  }
  const cxLocal = (xmin + xmax) / 2;
  const cyLocal = (ymin + ymax) / 2;
  const r2 = (deg * Math.PI) / 180;
  const cx = cxLocal * Math.cos(r2) - cyLocal * Math.sin(r2);
  const cy = cxLocal * Math.sin(r2) + cyLocal * Math.cos(r2);
  return { w: xmax - xmin, h: ymax - ymin, cx, cy };
}

function collapseShortestEdge(ring: Ring): Ring {
  let minLen = Infinity;
  let minIdx = 0;
  for (let i = 0; i < ring.length; i++) {
    const l = vdist(ring[i], ring[(i + 1) % ring.length]);
    if (l < minLen) {
      minLen = l;
      minIdx = i;
    }
  }
  const j = (minIdx + 1) % ring.length;
  const mid = { x: (ring[minIdx].x + ring[j].x) / 2, y: (ring[minIdx].y + ring[j].y) / 2 };
  const out: Ring = [];
  for (let i = 0; i < ring.length; i++) {
    if (i === minIdx) out.push(mid);
    else if (i !== j) out.push(ring[i]);
  }
  return out;
}

function makeRectOrSquare(quad: Ring, domDeg: number, snapStep: number): RecognizedShape {
  const rb = rotatedBounds(quad, domDeg);
  const bw = roundSnap(rb.w, snapStep);
  const bh = roundSnap(rb.h, snapStep);
  if (Math.abs(bw - bh) / Math.max(bw, bh) < 0.12) {
    const a = roundSnap((bw + bh) / 2, snapStep);
    const params = { a };
    return {
      name: `Square ${a}`,
      detectedLabel: `Square (${a} × ${a})`,
      template: 'square',
      params,
      geometry: buildTemplate('square', params),
      dx: rb.cx,
      dy: rb.cy,
      rot: domDeg % 90 === 0 ? 0 : domDeg,
    };
  }
  const useSwap = domDeg === 90 || domDeg === 270;
  const bFinal = useSwap ? bh : bw;
  const hFinal = useSwap ? bw : bh;
  const rotFinal = domDeg % 90 === 0 ? 0 : domDeg;
  const params = { b: bFinal, h: hFinal };
  return {
    name: `Rectangle ${bFinal}×${hFinal}`,
    detectedLabel: `Rectangle (${bFinal} × ${hFinal})`,
    template: 'rect',
    params,
    geometry: buildTemplate('rect', params),
    dx: rb.cx,
    dy: rb.cy,
    rot: rotFinal,
  };
}

function classifyQuad(quad: Ring, snapStep: number): RecognizedShape | null {
  if (quad.length !== 4) return null;
  const edges = [0, 1, 2, 3].map((i) => vsub(quad[(i + 1) % 4], quad[i]));
  const lens = edges.map((e) => Math.hypot(e.x, e.y));
  if (lens.some((l) => l < 1e-6)) return null;

  const para02 = Math.abs(vcross(edges[0], edges[2])) / (lens[0] * lens[2]);
  const para13 = Math.abs(vcross(edges[1], edges[3])) / (lens[1] * lens[3]);
  const lenRatio02 = Math.min(lens[0], lens[2]) / Math.max(lens[0], lens[2]);
  const lenRatio13 = Math.min(lens[1], lens[3]) / Math.max(lens[1], lens[3]);
  const minL = Math.min(...lens);
  const maxL = Math.max(...lens);

  // Corner right-angle errors (in degrees)
  const cornerErrs = [0, 1, 2, 3].map((i) => {
    const u = edges[(i + 3) % 4];
    const v = edges[i];
    const cosT = (-u.x * v.x - u.y * v.y) / (lens[(i + 3) % 4] * lens[i]);
    const deg = (Math.acos(Math.max(-1, Math.min(1, cosT))) * 180) / Math.PI;
    return Math.abs(deg - 90);
  });
  const maxRightErr = Math.max(...cornerErrs);
  const avgRightErr = cornerErrs.reduce((a, b) => a + b, 0) / 4;

  // Diagonals
  const dA = vsub(quad[2], quad[0]);
  const dB = vsub(quad[3], quad[1]);
  const ldA = Math.hypot(dA.x, dA.y);
  const ldB = Math.hypot(dB.x, dB.y);
  const diagPerp = ldA > 1e-6 && ldB > 1e-6 ? Math.abs(dA.x * dB.x + dA.y * dB.y) / (ldA * ldB) : 1;

  // Check if edges are axis-aligned (within 14 deg of 0/90)
  const edgesAxisAligned = edges.every((e) => {
    const a = (Math.abs(Math.atan2(e.y, e.x)) * 180) / Math.PI;
    return a < 14 || Math.abs(a - 90) < 14 || Math.abs(a - 180) < 14;
  });

  // Check if diagonals are axis-aligned (classic diamond orientation)
  const diagAngA = Math.abs((Math.atan2(dA.y, dA.x) * 180) / Math.PI);
  const diagsAxisAligned =
    diagAngA < 18 || Math.abs(diagAngA - 90) < 18 || Math.abs(diagAngA - 180) < 18;

  const cx = quad.reduce((s, p) => s + p.x, 0) / 4;
  const cy = quad.reduce((s, p) => s + p.y, 0) / 4;

  // 1. Rhombus: equal-ish sides + perpendicular diagonals, NOT an axis-aligned square
  if (minL / maxL > 0.7 && diagPerp < 0.28 && (!edgesAxisAligned && (diagsAxisAligned || maxRightErr > 16))) {
    // Pick whichever diagonal is closer to horizontal as d1
    const cosA = Math.abs(dA.x) / (ldA || 1);
    const cosB = Math.abs(dB.x) / (ldB || 1);
    const horizDiag = cosA >= cosB ? dA : dB;
    const vertDiag = cosA >= cosB ? dB : dA;
    const d1 = roundSnap(Math.hypot(horizDiag.x, horizDiag.y), snapStep);
    const d2 = roundSnap(Math.hypot(vertDiag.x, vertDiag.y), snapStep);
    let ang = (Math.atan2(horizDiag.y, horizDiag.x) * 180) / Math.PI;
    if (ang > 90) ang -= 180;
    if (ang < -90) ang += 180;
    const rot = Math.abs(ang) <= 14 ? 0 : Math.round(ang);
    const params = { d1, d2 };
    return {
      name: `Rhombus ${d1}×${d2}`,
      detectedLabel: `Rhombus (d1 = ${d1}, d2 = ${d2})`,
      template: 'rhombus',
      params,
      geometry: buildTemplate('rhombus', params),
      dx: cx,
      dy: cy,
      rot,
    };
  }

  // 2. Rectangle / Square: ~90 deg corners
  if (maxRightErr < 22 && avgRightErr < 14) {
    const domDeg = snapAngle(dominantAngleDeg(quad));
    return makeRectOrSquare(quad, domDeg, snapStep);
  }

  // 3. Parallelogram: opposite sides parallel & comparable in length
  if (para02 < 0.36 && para13 < 0.36 && lenRatio02 > 0.68 && lenRatio13 > 0.68) {
    // Use the edge pair closer to horizontal as the base
    const horiz02 = Math.abs(edges[0].y) / lens[0] <= Math.abs(edges[1].y) / lens[1];
    const baseEdge = horiz02 ? edges[0] : edges[1];
    let baseAng = (Math.atan2(baseEdge.y, baseEdge.x) * 180) / Math.PI;
    if (baseAng > 90) baseAng -= 180;
    if (baseAng < -90) baseAng += 180;
    const rot = Math.abs(baseAng) <= 14 ? 0 : Math.round(baseAng);

    // Rotate quad into base-horizontal frame
    const rad = (-rot * Math.PI) / 180;
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    const rPts = quad.map((p) => ({ x: (p.x - cx) * c - (p.y - cy) * s, y: (p.x - cx) * s + (p.y - cy) * c }));
    const sortedY = [...rPts].sort((p, q) => p.y - q.y);
    const bot = [sortedY[0], sortedY[1]].sort((p, q) => p.x - q.x);
    const top = [sortedY[2], sortedY[3]].sort((p, q) => p.x - q.x);
    const bBot = bot[1].x - bot[0].x;
    const bTop = top[1].x - top[0].x;
    const b = roundSnap((bBot + bTop) / 2, snapStep);
    const yBot = (bot[0].y + bot[1].y) / 2;
    const yTop = (top[0].y + top[1].y) / 2;
    const h = roundSnap(Math.abs(yTop - yBot), snapStep);
    const skewRaw = (top[0].x + top[1].x) / 2 - (bot[0].x + bot[1].x) / 2;
    const skew = roundSignedSnap(skewRaw, snapStep);

    if (Math.abs(skew) <= Math.max(4, b * 0.05)) {
      const params = { b, h };
      return {
        name: `Rectangle ${b}×${h}`,
        detectedLabel: `Rectangle (${b} × ${h})`,
        template: 'rect',
        params,
        geometry: buildTemplate('rect', params),
        dx: cx,
        dy: cy,
        rot,
      };
    }

    const params = { b, h, skew };
    return {
      name: `Parallelogram ${b}×${h}`,
      detectedLabel: `Parallelogram (b = ${b}, h = ${h}, skew = ${skew})`,
      template: 'parallelogram',
      params,
      geometry: buildTemplate('parallelogram', params),
      dx: cx,
      dy: cy,
      rot,
    };
  }

  return null;
}
function countReflex(ccwRing: Ring): number {
  let c = 0;
  const n = ccwRing.length;
  for (let i = 0; i < n; i++) {
    const a = ccwRing[(i - 1 + n) % n];
    const b = ccwRing[i];
    const d = ccwRing[(i + 1) % n];
    if (vcross(vsub(b, a), vsub(d, b)) < -1e-6) c++;
  }
  return c;
}

export function recognizeFreehand(rawPoints: Vec[], snapStep = 5): RecognizedShape | null {
  const pts = rawPoints.filter((p, i) => i === 0 || vdist(p, rawPoints[i - 1]) > 0.5);
  if (pts.length < 2) return null;

  const rawPoly: PolySet = [[pts]];
  const bb = bboxOf(rawPoly);
  const diag = Math.hypot(bb.w, bb.h);
  if (diag < 6) return null;

  let pathLen = 0;
  for (let i = 1; i < pts.length; i++) pathLen += vdist(pts[i - 1], pts[i]);
  const endDist = vdist(pts[0], pts[pts.length - 1]);
  const isClosed = pts.length >= 6 && (endDist <= Math.max(diag * 0.35, pathLen * 0.2) || pathLen > diag * 2.2);

  if (!isClosed) {
    const simp = rdpOpen(pts, Math.max(2, diag * 0.045));
    const thickness = Math.max(6, Math.min(20, Math.round(diag * 0.08)));
    if (simp.length === 2) {
      const a = simp[0];
      const b = simp[1];
      const length = roundSnap(vdist(a, b), snapStep);
      const rawAngle = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
      const rot = snapAngle(rawAngle);
      const params = { b: length, h: thickness };
      return {
        name: `Plate ${length}×${thickness}`,
        detectedLabel: `Bar / Plate (${length} × ${thickness})`,
        template: 'rect',
        params,
        geometry: buildTemplate('rect', params),
        dx: (a.x + b.x) / 2,
        dy: (a.y + b.y) / 2,
        rot,
      };
    }
    const stroked = normaliseOrientation(strokePath(simp, thickness, false));
    const { geometry, cx, cy } = centrePolySet(stroked);
    const localPts = simp.map((p) => ({ x: p.x - cx, y: p.y - cy }));
    return {
      name: `Open profile (${simp.length} pts)`,
      detectedLabel: `Path profile (${simp.length} pts)`,
      geometry,
      dx: cx,
      dy: cy,
      rot: 0,
      customPoints: localPts,
      customPaths: [{ points: localPts, thickness }],
    };
  }

  // 1. Circle check on uniformly resampled loop
  const rs = resampleClosed(pts, 48);
  const mx = rs.reduce((s, p) => s + p.x, 0) / rs.length;
  const my = rs.reduce((s, p) => s + p.y, 0) / rs.length;
  const radii = rs.map((p) => Math.hypot(p.x - mx, p.y - my));
  const meanR = radii.reduce((s, r) => s + r, 0) / radii.length;
  const stdR = Math.sqrt(radii.reduce((s, r) => s + (r - meanR) ** 2, 0) / radii.length);
  const polyA = Math.abs(ringArea(rs));
  const aspect = Math.min(bb.w, bb.h) / Math.max(bb.w, bb.h, 1e-6);
  const bboxFill = polyA / Math.max(bb.w * bb.h, 1e-6);

  if (meanR > 2 && aspect > 0.72 && (stdR / meanR < 0.11 || (bboxFill < 0.87 && stdR / meanR < 0.16)) && polyA / (Math.PI * meanR * meanR) > 0.72) {
    const d = roundSnap(2 * meanR, snapStep);
    const params = { d };
    return {
      name: `Circle Ø${d}`,
      detectedLabel: `Circle (d = ${d})`,
      template: 'circle',
      params,
      geometry: buildTemplate('circle', params),
      dx: mx,
      dy: my,
      rot: 0,
    };
  }

  // 2. Simplify closed outline
  let verts = rdpClosed(pts, Math.max(2, diag * 0.045));
  if (verts.length < 3) return null;
  if (ringArea(verts) < 0) verts = [...verts].reverse();
  const area = Math.abs(ringArea(verts));
  if (area < 4) return null;

  // 3. Quad classification: Rhombus, Rectangle, Square, Parallelogram
  const quadCandidate = verts.length === 4 ? verts : verts.length === 5 ? collapseShortestEdge(verts) : null;
  if (quadCandidate) {
    const qRes = classifyQuad(quadCandidate, snapStep);
    if (qRes) return qRes;
  }

  // Fallback for noisy >4-vertex rectangular outlines (e.g. rounded hand-drawn corners)
  const domDeg = snapAngle(dominantAngleDeg(verts));
  const rb = rotatedBounds(verts, domDeg);
  const rotFill = area / Math.max(rb.w * rb.h, 1e-6);
  if (rotFill > 0.86) return makeRectOrSquare(verts, domDeg, snapStep);

  // 4. Triangle
  if (verts.length === 3) {
    const bw = roundSnap(bb.w, snapStep);
    const bh = roundSnap(bb.h, snapStep);
    const cx = (bb.xmin + bb.xmax) / 2;
    const cy = (bb.ymin + bb.ymax) / 2;
    const sortedY = [...verts].sort((p, q) => p.y - q.y);
    const flatBase = Math.abs(sortedY[0].y - sortedY[1].y) < bb.h * 0.18 && Math.abs(sortedY[2].x - cx) < bb.w * 0.22;
    if (flatBase) {
      const params = { b: bw, h: bh };
      return {
        name: `Triangle ${bw}×${bh}`,
        detectedLabel: `Triangle (${bw} × ${bh})`,
        template: 'triangle',
        params,
        geometry: buildTemplate('triangle', params),
        dx: cx,
        dy: cy,
        rot: 0,
      };
    }
    const { geometry } = centrePolySet([[verts]]);
    return {
      name: `Triangle`,
      detectedLabel: `Triangle (3 vertices)`,
      geometry,
      dx: cx,
      dy: cy,
      rot: 0,
      customPoints: verts,
    };
  }

  // 5. Structural sections via reflex count + best IoU match (L-angle, T-beam, Channel, I-beam)
  const localCentered = centrePolySet([[verts]]);
  const bw = roundSnap(bb.w, snapStep);
  const bh = roundSnap(bb.h, snapStep);
  const reflex = countReflex(verts);

  if (bboxFill < 0.78 && verts.length >= 5 && verts.length <= 16 && reflex >= 1) {
    const estT = Math.max(4, Math.min(Math.min(bw, bh) * 0.35, roundSnap(((bw + bh) - Math.sqrt(Math.max(0, (bw + bh) ** 2 - 4 * area))) / 2, 1)));
    const candidates: { template: TemplateId; label: string; params: Record<string, number>; rot: number; iou: number }[] = [];

    if (reflex <= 2) {
      for (const rot of [0, 90, 180, 270]) {
        const legA = rot === 90 || rot === 270 ? bw : bh;
        const legB = rot === 90 || rot === 270 ? bh : bw;
        const pL = { a: legA, b: legB, t: Math.min(estT, Math.min(legA, legB) * 0.45), r1: 0, r2: 0 };
        const gL = rotatePoly(buildTemplate('angle_uneq', pL), rot);
        candidates.push({ template: 'angle_uneq', label: `Angle (${legA}×${legB}×${pL.t})`, params: pL, rot, iou: polyIoU(localCentered.geometry, gL) });
      }
    }
    if (reflex >= 1 && reflex <= 3) {
      for (const rot of [0, 90, 180, 270]) {
        const hDim = rot === 90 || rot === 270 ? bw : bh;
        const bDim = rot === 90 || rot === 270 ? bh : bw;
        const tEst = Math.max(4, Math.min(bDim * 0.3, hDim * 0.22, roundSnap(area / (bDim + hDim), 1)));
        const pT = { h: hDim, b: bDim, tw: tEst, tf: tEst };
        const gT = rotatePoly(buildTemplate('tbeam', pT), rot);
        candidates.push({ template: 'tbeam', label: `T-Beam (${hDim}×${bDim})`, params: pT, rot, iou: polyIoU(localCentered.geometry, gT) });

        const pC = { h: hDim, b: bDim, tw: tEst, tf: tEst, r1: 0 };
        const gC = rotatePoly(buildTemplate('channel', pC), rot);
        candidates.push({ template: 'channel', label: `Channel (${hDim}×${bDim})`, params: pC, rot, iou: polyIoU(localCentered.geometry, gC) });
      }
    }
    if (reflex >= 2) {
      for (const rot of [0, 90]) {
        const hDim = rot === 90 ? bw : bh;
        const bDim = rot === 90 ? bh : bw;
        const tEst = Math.max(4, Math.min(bDim * 0.25, hDim * 0.18, roundSnap(area / (2 * bDim + hDim), 1)));
        const pI = { h: hDim, b: bDim, tw: tEst, tf: tEst, r1: 0, r2: 0, alpha: 0 };
        const gI = rotatePoly(buildTemplate('ibeam', pI), rot);
        candidates.push({ template: 'ibeam', label: `I-Beam (${hDim}×${bDim})`, params: pI, rot, iou: polyIoU(localCentered.geometry, gI) });
      }
    }

    candidates.sort((a, b) => b.iou - a.iou);
    const best = candidates[0];
    if (best && best.iou >= 0.68) {
      return {
        name: best.label,
        detectedLabel: best.label,
        template: best.template,
        params: best.params,
        geometry: buildTemplate(best.template, best.params),
        dx: localCentered.cx,
        dy: localCentered.cy,
        rot: best.rot,
      };
    }
  }

  // 6. General clean polygon fallback
  return {
    name: `Freehand (${verts.length} vertices)`,
    detectedLabel: `Polygon (${verts.length} vertices)`,
    geometry: normaliseOrientation(localCentered.geometry),
    dx: localCentered.cx,
    dy: localCentered.cy,
    rot: 0,
    customPoints: verts,
  };
}
