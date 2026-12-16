/** Boolean operations, transforms and geometry validation. */
import polygonClipping from 'polygon-clipping';
import type { PolySet, Transform, Vec } from '../types';
import { bboxOf, clonePolySet, dedupeRing, fromPC, normaliseOrientation, ringSelfIntersects, smoothCornerPts, toPC, polySetArea, vdist } from './poly';

const PC = polygonClipping as unknown as {
  union: (...g: unknown[]) => unknown;
  intersection: (...g: unknown[]) => unknown;
  difference: (...g: unknown[]) => unknown;
  xor: (...g: unknown[]) => unknown;
};

/** Cleans duplicate vertices and enforces CCW outer / CW hole winding. */
export function cleanPolySet(ps: PolySet): PolySet {
  const cleaned = ps
    .map((reg) => reg.map((ring) => dedupeRing(ring)).filter((r) => r.length >= 3))
    .filter((reg) => reg.length > 0);
  return normaliseOrientation(cleaned);
}

function safe(fn: () => unknown): PolySet {
  try {
    const r = fn();
    return normaliseOrientation(fromPC(r as never));
  } catch {
    return [];
  }
}

export function unionSets(sets: PolySet[]): PolySet {
  const nonEmpty = sets.map(cleanPolySet).filter((s) => s.length && Math.abs(polySetArea(s)) > 1e-12);
  if (!nonEmpty.length) return [];
  if (nonEmpty.length === 1) return clonePolySet(nonEmpty[0]);
  const geoms = nonEmpty.map((s) => toPC(s));
  return safe(() => PC.union(geoms[0] as never, ...(geoms.slice(1) as never[])));
}

export function unionTwo(a: PolySet, b: PolySet): PolySet {
  const ca = cleanPolySet(a);
  const cb = cleanPolySet(b);
  if (!ca.length) return clonePolySet(cb);
  if (!cb.length) return clonePolySet(ca);
  return safe(() => PC.union(toPC(ca) as never, toPC(cb) as never));
}

export function intersectSets(a: PolySet, b: PolySet): PolySet {
  const ca = cleanPolySet(a);
  const cb = cleanPolySet(b);
  if (!ca.length || !cb.length) return [];
  return safe(() => PC.intersection(toPC(ca) as never, toPC(cb) as never));
}

export function differenceSets(a: PolySet, b: PolySet): PolySet {
  const ca = cleanPolySet(a);
  const cb = cleanPolySet(b);
  if (!ca.length) return [];
  if (!cb.length) return clonePolySet(ca);
  return safe(() => PC.difference(toPC(ca) as never, toPC(cb) as never));
}

export function xorSets(a: PolySet, b: PolySet): PolySet {
  const ca = cleanPolySet(a);
  const cb = cleanPolySet(b);
  if (!ca.length) return clonePolySet(cb);
  if (!cb.length) return clonePolySet(ca);
  return safe(() => PC.xor(toPC(ca) as never, toPC(cb) as never));
}

/** Splits a set into its disconnected regions (already how PolySet is stored). */
export function splitRegions(ps: PolySet): PolySet[] {
  return ps.map((r) => [r]);
}

/** Centres a PolySet on its bounding-box origin and returns the offset. */
export function centrePolySet(ps: PolySet): { geometry: PolySet; cx: number; cy: number } {
  const b = bboxOf(ps);
  const cx = (b.xmin + b.xmax) / 2;
  const cy = (b.ymin + b.ymax) / 2;
  const geometry = ps.map((reg) => reg.map((ring) => ring.map((p) => ({ x: p.x - cx, y: p.y - cy }))));
  return { geometry, cx, cy };
}

/** Re-centres local geometry to its bbox origin while adjusting transform so world vertices stay fixed. */
export function recenterGeometryWithTransform(ps: PolySet, t: Transform): { geometry: PolySet; transform: Transform } {
  const { geometry, cx, cy } = centrePolySet(normaliseOrientation(ps));
  const rad = (t.rot * Math.PI) / 180;
  const mx = t.mirrorX ? -cx : cx;
  const my = t.mirrorY ? -cy : cy;
  const wx = mx * Math.cos(rad) - my * Math.sin(rad);
  const wy = mx * Math.sin(rad) + my * Math.cos(rad);
  return { geometry, transform: { ...t, dx: t.dx + wx, dy: t.dy + wy } };
}

/** Updates one vertex of the primary outer ring and re-centres local geometry cleanly. */
export function setRingVertex(
  ps: PolySet,
  vertexIndex: number,
  pt: Vec,
  t: Transform,
  recenter = true,
): { geometry: PolySet; transform: Transform } {
  if (!ps.length || !ps[0].length) return { geometry: ps, transform: t };
  const next = ps.map((reg, ri) =>
    ri === 0
      ? reg.map((ring, rgi) => (rgi === 0 ? ring.map((p, vi) => (vi === vertexIndex ? { x: pt.x, y: pt.y } : p)) : ring))
      : reg,
  );
  if (!recenter) return { geometry: normaliseOrientation(next), transform: t };
  return recenterGeometryWithTransform(next, t);
}

/** Adjusts the length of edge `edgeIndex` on the primary outer ring by moving its end vertex along the edge direction. */
export function setRingEdgeLength(
  ps: PolySet,
  edgeIndex: number,
  newLen: number,
  t: Transform,
): { geometry: PolySet; transform: Transform } {
  const ring = ps[0]?.[0];
  if (!ring || ring.length < 3 || !Number.isFinite(newLen) || newLen <= 0) return { geometry: ps, transform: t };
  const n = ring.length;
  const i0 = ((edgeIndex % n) + n) % n;
  const i1 = (i0 + 1) % n;
  const a = ring[i0];
  const b = ring[i1];
  const cur = vdist(a, b);
  if (cur < 1e-6) return { geometry: ps, transform: t };
  const ux = (b.x - a.x) / cur;
  const uy = (b.y - a.y) / cur;
  return setRingVertex(ps, i1, { x: a.x + ux * newLen, y: a.y + uy * newLen }, t, true);
}

/** Shifts edge `edgeIndex` along its outward normal by `normalDelta` (extending adjacent edges), useful for thickening plates/flanges. */
export function moveRingEdge(
  ps: PolySet,
  edgeIndex: number,
  normalDelta: number,
  t: Transform,
  recenter = true,
): { geometry: PolySet; transform: Transform } {
  const ring = ps[0]?.[0];
  if (!ring || ring.length < 3 || !Number.isFinite(normalDelta) || Math.abs(normalDelta) < 1e-9) {
    return { geometry: ps, transform: t };
  }
  const n = ring.length;
  const i0 = ((edgeIndex % n) + n) % n;
  const i1 = (i0 + 1) % n;
  const ip = (i0 - 1 + n) % n;
  const inxt = (i1 + 1) % n;
  const a = ring[i0];
  const b = ring[i1];
  const L = vdist(a, b);
  if (L < 1e-6) return { geometry: ps, transform: t };
  // For CCW outer ring, outward normal points to the right of directed edge (a -> b)
  const nx = (b.y - a.y) / L;
  const ny = -(b.x - a.x) / L;
  const aShift = { x: a.x + nx * normalDelta, y: a.y + ny * normalDelta };
  const bShift = { x: b.x + nx * normalDelta, y: b.y + ny * normalDelta };
  const ex = b.x - a.x;
  const ey = b.y - a.y;

  const lineHit = (p: Vec, q: Vec, fallback: Vec): Vec => {
    const rx = q.x - p.x;
    const ry = q.y - p.y;
    const den = rx * ey - ry * ex;
    if (Math.abs(den) < 1e-6) return fallback;
    const u = ((aShift.x - p.x) * ey - (aShift.y - p.y) * ex) / den;
    return { x: p.x + u * rx, y: p.y + u * ry };
  };

  const newA = lineHit(ring[ip], a, aShift);
  const newB = lineHit(b, ring[inxt], bShift);
  const nextRing = ring.map((pt, idx) => (idx === i0 ? newA : idx === i1 ? newB : pt));
  if (ringSelfIntersects(nextRing) || Math.abs(ringAreaOf(nextRing)) < 1e-4) {
    return { geometry: ps, transform: t };
  }
  const next = ps.map((reg, ri) => (ri === 0 ? reg.map((rg, rgi) => (rgi === 0 ? nextRing : rg)) : reg));
  if (!recenter) return { geometry: normaliseOrientation(next), transform: t };
  return recenterGeometryWithTransform(next, t);
}

/** Returns the shared vertex index of two adjacent ring edges, or null if they do not meet at a corner. */
export function sharedCornerOfEdges(vertexCount: number, edgeA: number, edgeB: number): number | null {
  if (vertexCount < 3 || edgeA === edgeB) return null;
  const a = ((edgeA % vertexCount) + vertexCount) % vertexCount;
  const b = ((edgeB % vertexCount) + vertexCount) % vertexCount;
  if ((a + 1) % vertexCount === b) return b;
  if ((b + 1) % vertexCount === a) return a;
  return null;
}

/** Applies a fillet (radius) or chamfer (setback) at a single vertex of the primary outer ring. */
export function smoothRingCorner(
  ps: PolySet,
  vertexIndex: number,
  mode: 'fillet' | 'chamfer',
  size: number,
  t: Transform,
  recenter = true,
  segments = 6,
): { geometry: PolySet; transform: Transform; applied: boolean } {
  const ring = ps[0]?.[0];
  if (!ring || ring.length < 3 || !Number.isFinite(size) || size <= 0) {
    return { geometry: ps, transform: t, applied: false };
  }
  const n = ring.length;
  const idx = ((vertexIndex % n) + n) % n;
  const repl = smoothCornerPts(ring[(idx - 1 + n) % n], ring[idx], ring[(idx + 1) % n], mode, size, segments, 0.98);
  const nextRing = dedupeRing([...ring.slice(0, idx), ...repl, ...ring.slice(idx + 1)]);
  if (nextRing.length < 3 || ringSelfIntersects(nextRing) || Math.abs(ringAreaOf(nextRing)) < 1e-4) {
    return { geometry: ps, transform: t, applied: false };
  }
  const next = ps.map((reg, ri) => (ri === 0 ? reg.map((rg, rgi) => (rgi === 0 ? nextRing : rg)) : reg));
  const res = recenter ? recenterGeometryWithTransform(next, t) : { geometry: normaliseOrientation(next), transform: t };
  return { ...res, applied: true };
}

export interface SnapAnchorOpts {
  endpoints?: boolean;
  midpoints?: boolean;
  centroid?: boolean;
}

/** Exact geometric centroid of a PolySet (accounting for holes), or null if degenerate. */
export function polySetCentroid(ps: PolySet): Vec | null {
  let A = 0;
  let cxSum = 0;
  let cySum = 0;
  for (const reg of ps) {
    for (const ring of reg) {
      const n = ring.length;
      for (let i = 0; i < n; i++) {
        const p = ring[i];
        const q = ring[(i + 1) % n];
        const c = p.x * q.y - q.x * p.y;
        A += c;
        cxSum += (p.x + q.x) * c;
        cySum += (p.y + q.y) * c;
      }
    }
  }
  if (Math.abs(A) < 1e-9) return null;
  return { x: cxSum / (3 * A), y: cySum / (3 * A) };
}

export type SnapTargetKind = 'origin' | 'centroid' | 'endpoint' | 'midpoint' | 'edge' | 'grid';

export interface SnapNode {
  pt: Vec;
  kind: 'origin' | 'centroid' | 'endpoint' | 'midpoint';
}

export interface SnapEdge {
  a: Vec;
  b: Vec;
}

export interface SnapPointHit {
  pt: Vec;
  kind: SnapTargetKind;
  edge?: SnapEdge;
  label: string;
}

const SNAP_PRIORITY: Record<SnapNode['kind'], number> = {
  origin: 4,
  centroid: 3,
  endpoint: 2,
  midpoint: 1,
};

const SNAP_KIND_LABEL: Record<SnapTargetKind, string> = {
  origin: 'Origin',
  centroid: 'Centroid',
  endpoint: 'Node',
  midpoint: 'Midpoint',
  edge: 'Edge',
  grid: 'Grid',
};

/** Returns the visible subdivided grid step matching what the canvas renders at `scale`. */
export function visibleGridStep(gridStep: number, scale: number): number {
  let step = gridStep > 0 ? gridStep : 25;
  if (scale <= 0) return step;
  while (step * scale < 12) step *= 5;
  while (step * scale > 220) step /= 5;
  return step;
}

/** Closest point to `p` on segment `(a, b)`. */
export function closestPointOnSegment(p: Vec, a: Vec, b: Vec): Vec {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  if (l2 < 1e-12) return a;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
  return { x: a.x + t * dx, y: a.y + t * dy };
}

/** Extracts typed snap nodes and edges from world geometries without dropping curved/filleted midpoints. */
export function extractSnapData(
  polys: PolySet[],
  opts: SnapAnchorOpts = {},
  maxVertsPerRing = 256,
): { nodes: SnapNode[]; edges: SnapEdge[] } {
  const endpoints = opts.endpoints ?? true;
  const midpoints = opts.midpoints ?? true;
  const centroid = opts.centroid ?? true;
  const nodeMap = new Map<string, SnapNode>();
  const addNode = (pt: Vec, kind: SnapNode['kind']) => {
    const key = `${Math.round(pt.x * 1e4)},${Math.round(pt.y * 1e4)}`;
    const prev = nodeMap.get(key);
    if (!prev || SNAP_PRIORITY[kind] > SNAP_PRIORITY[prev.kind]) {
      nodeMap.set(key, { pt, kind });
    }
  };
  const edges: SnapEdge[] = [];
  for (const ps of polys) {
    if (!ps.length) continue;
    const bb = bboxOf(ps);
    if (endpoints) {
      addNode({ x: bb.xmin, y: bb.ymin }, 'endpoint');
      addNode({ x: bb.xmax, y: bb.ymin }, 'endpoint');
      addNode({ x: bb.xmax, y: bb.ymax }, 'endpoint');
      addNode({ x: bb.xmin, y: bb.ymax }, 'endpoint');
    }
    if (midpoints) {
      addNode({ x: (bb.xmin + bb.xmax) / 2, y: bb.ymin }, 'midpoint');
      addNode({ x: (bb.xmin + bb.xmax) / 2, y: bb.ymax }, 'midpoint');
      addNode({ x: bb.xmin, y: (bb.ymin + bb.ymax) / 2 }, 'midpoint');
      addNode({ x: bb.xmax, y: (bb.ymin + bb.ymax) / 2 }, 'midpoint');
    }
    if (centroid) {
      addNode(polySetCentroid(ps) ?? { x: (bb.xmin + bb.xmax) / 2, y: (bb.ymin + bb.ymax) / 2 }, 'centroid');
    }
    for (const reg of ps) {
      for (const ring of reg) {
        const stride = ring.length > maxVertsPerRing ? Math.ceil(ring.length / maxVertsPerRing) : 1;
        for (let i = 0; i < ring.length; i += stride) {
          const p = ring[i];
          const q = ring[(i + 1) % ring.length];
          if (vdist(p, q) > 1e-6) edges.push({ a: p, b: q });
          if (endpoints) addNode(p, 'endpoint');
          if (midpoints && vdist(p, q) > 1e-6) addNode({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 }, 'midpoint');
        }
      }
    }
  }
  return { nodes: [...nodeMap.values()], edges };
}

/** Collects key snap anchors (vertices, edge midpoints, bbox corners/midpoints, centroid) from world geometries. */
export function extractSnapAnchors(
  polys: PolySet[],
  maxVertsPerRing = 256,
  opts: SnapAnchorOpts = {},
): Vec[] {
  return extractSnapData(polys, opts, maxVertsPerRing).nodes.map((n) => n.pt);
}

/** Auto-detects nearest snap target (Origin -> Centroid -> Node -> Midpoint -> Edge -> Grid) for a cursor/point. */
export function snapPointAuto(
  pt: Vec,
  ctx: {
    nodes: SnapNode[];
    edges: SnapEdge[];
    tol: number;
    allowEdges: boolean;
    gridStep?: number;
  },
): SnapPointHit | null {
  let bestNode: SnapNode | null = null;
  let bestNodeD = ctx.tol;
  for (const n of ctx.nodes) {
    const d = Math.hypot(n.pt.x - pt.x, n.pt.y - pt.y);
    if (
      d < bestNodeD - 1e-5 ||
      (bestNode && Math.abs(d - bestNodeD) <= 1e-5 && SNAP_PRIORITY[n.kind] > SNAP_PRIORITY[bestNode.kind])
    ) {
      bestNodeD = d;
      bestNode = n;
    }
  }
  if (bestNode) {
    return { pt: bestNode.pt, kind: bestNode.kind, label: SNAP_KIND_LABEL[bestNode.kind] };
  }
  if (ctx.allowEdges) {
    let bestEdge: SnapEdge | null = null;
    let bestEdgePt: Vec | null = null;
    let bestEdgeD = ctx.tol;
    for (const ed of ctx.edges) {
      const cp = closestPointOnSegment(pt, ed.a, ed.b);
      const d = Math.hypot(cp.x - pt.x, cp.y - pt.y);
      if (d <= bestEdgeD) {
        bestEdgeD = d;
        bestEdge = ed;
        bestEdgePt = cp;
      }
    }
    if (bestEdge && bestEdgePt) {
      return { pt: bestEdgePt, kind: 'edge', edge: bestEdge, label: 'Edge' };
    }
  }
  if (ctx.gridStep && ctx.gridStep > 0) {
    const gx = Math.round(pt.x / ctx.gridStep) * ctx.gridStep;
    const gy = Math.round(pt.y / ctx.gridStep) * ctx.gridStep;
    if (Math.hypot(gx - pt.x, gy - pt.y) <= ctx.tol) {
      return { pt: { x: gx, y: gy }, kind: 'grid', label: 'Grid' };
    }
  }
  return null;
}

/** Move-drag snap: point-to-point (Origin/Centroid/Node/Midpoint), anchor-to-edge, orthogonal alignment, and grid. */
export function snapMoveAuto(ctx: {
  movingNodes: SnapNode[];
  targetNodes: SnapNode[];
  targetEdges: SnapEdge[];
  tol: number;
  allowEdges: boolean;
  allowAlign: boolean;
  gridStep?: number;
  forceGridStep?: boolean;
  gridRef?: Vec;
}): {
  dx: number;
  dy: number;
  pt?: Vec;
  edge?: SnapEdge;
  xLine?: number;
  yLine?: number;
  kind: SnapTargetKind | 'align';
  label: string;
} | null {
  const { movingNodes, targetNodes, targetEdges, tol, allowEdges, allowAlign, gridStep, forceGridStep, gridRef } = ctx;
  // 1. Node-to-node / centroid-to-origin / midpoint-to-midpoint
  if (movingNodes.length && targetNodes.length) {
    let bestD = tol;
    let best: { dx: number; dy: number; pt: Vec; kind: SnapTargetKind; prio: number } | null = null;
    for (const m of movingNodes) {
      for (const t of targetNodes) {
        const d = Math.hypot(t.pt.x - m.pt.x, t.pt.y - m.pt.y);
        const prio = SNAP_PRIORITY[t.kind] + (m.kind === t.kind ? 1 : 0);
        if (d < bestD - 1e-4 || (best && Math.abs(d - bestD) <= 1e-4 && prio > best.prio)) {
          bestD = d;
          best = { dx: t.pt.x - m.pt.x, dy: t.pt.y - m.pt.y, pt: t.pt, kind: t.kind, prio };
        }
      }
    }
    if (best) return { dx: best.dx, dy: best.dy, pt: best.pt, kind: best.kind, label: `Snap: ${SNAP_KIND_LABEL[best.kind]}` };
  }

  // 2. Moving anchor onto target edge segment
  if (allowEdges && movingNodes.length && targetEdges.length) {
    let bestD = tol;
    let bestEdgeHit: { dx: number; dy: number; pt: Vec; edge: SnapEdge } | null = null;
    for (const m of movingNodes) {
      for (const ed of targetEdges) {
        const cp = closestPointOnSegment(m.pt, ed.a, ed.b);
        const d = Math.hypot(cp.x - m.pt.x, cp.y - m.pt.y);
        if (d <= bestD) {
          bestD = d;
          bestEdgeHit = { dx: cp.x - m.pt.x, dy: cp.y - m.pt.y, pt: cp, edge: ed };
        }
      }
    }
    if (bestEdgeHit) return { ...bestEdgeHit, kind: 'edge', label: 'Snap: Edge' };
  }

  // 3. Orthogonal X / Y alignment
  if (allowAlign && movingNodes.length && targetNodes.length) {
    const axisTol = tol * 0.7;
    let bestDxAbs = axisTol;
    let bestDx = 0;
    let xLine: number | undefined;
    let bestDyAbs = axisTol;
    let bestDy = 0;
    let yLine: number | undefined;
    for (const m of movingNodes) {
      for (const t of targetNodes) {
        const gx = Math.abs(t.pt.x - m.pt.x);
        if (gx < bestDxAbs) {
          bestDxAbs = gx;
          bestDx = t.pt.x - m.pt.x;
          xLine = t.pt.x;
        }
        const gy = Math.abs(t.pt.y - m.pt.y);
        if (gy < bestDyAbs) {
          bestDyAbs = gy;
          bestDy = t.pt.y - m.pt.y;
          yLine = t.pt.y;
        }
      }
    }
    if (xLine !== undefined || yLine !== undefined) {
      return { dx: bestDx, dy: bestDy, xLine, yLine, kind: 'align', label: 'Snap: Align' };
    }
  }

  // 4. Visible grid snap (step-snap gridRef when dense on screen, otherwise magnetic within tol on moving anchors)
  if (gridStep && gridStep > 0) {
    if (forceGridStep && gridRef) {
      const gx = Math.round(gridRef.x / gridStep) * gridStep;
      const gy = Math.round(gridRef.y / gridStep) * gridStep;
      return { dx: gx - gridRef.x, dy: gy - gridRef.y, pt: { x: gx, y: gy }, kind: 'grid', label: 'Snap: Grid' };
    }
    const candidates = movingNodes.length ? movingNodes.map((n) => n.pt) : gridRef ? [gridRef] : [];
    let bestD = tol;
    let bestGrid: { dx: number; dy: number; pt: Vec } | null = null;
    for (const p of candidates) {
      const gx = Math.round(p.x / gridStep) * gridStep;
      const gy = Math.round(p.y / gridStep) * gridStep;
      const d = Math.hypot(gx - p.x, gy - p.y);
      if (d <= bestD) {
        bestD = d;
        bestGrid = { dx: gx - p.x, dy: gy - p.y, pt: { x: gx, y: gy } };
      }
    }
    if (bestGrid) return { ...bestGrid, kind: 'grid', label: 'Snap: Grid' };
  }
  return null;
}

export function snapPointToTargets(pt: Vec, targets: Vec[], tol: number): { pt: Vec; snapped: boolean; target?: Vec } {
  let best: Vec | null = null;
  let bestD = tol;
  for (const t of targets) {
    const d = Math.hypot(t.x - pt.x, t.y - pt.y);
    if (d <= bestD) {
      bestD = d;
      best = t;
    }
  }
  return best ? { pt: best, snapped: true, target: best } : { pt, snapped: false };
}

export function snapMoveToTargets(
  movingAnchors: Vec[],
  targets: Vec[],
  tol: number,
  allowAlign = true,
): { dx: number; dy: number; pt?: Vec; xLine?: number; yLine?: number; label: string } | null {
  if (!movingAnchors.length || !targets.length) return null;
  // 1. Exact endpoint / midpoint / centroid snap
  let bestPairD = tol;
  let bestPt: { dx: number; dy: number; pt: Vec } | null = null;
  for (const m of movingAnchors) {
    for (const t of targets) {
      const d = Math.hypot(t.x - m.x, t.y - m.y);
      if (d <= bestPairD) {
        bestPairD = d;
        bestPt = { dx: t.x - m.x, dy: t.y - m.y, pt: t };
      }
    }
  }
  if (bestPt) return { ...bestPt, label: 'Snap: Pt' };
  if (!allowAlign) return null;

  // 2. Orthogonal X / Y edge alignment
  const axisTol = tol * 0.7;
  let bestDxAbs = axisTol;
  let bestDx = 0;
  let xLine: number | undefined;
  let bestDyAbs = axisTol;
  let bestDy = 0;
  let yLine: number | undefined;
  for (const m of movingAnchors) {
    for (const t of targets) {
      const gx = Math.abs(t.x - m.x);
      if (gx < bestDxAbs) {
        bestDxAbs = gx;
        bestDx = t.x - m.x;
        xLine = t.x;
      }
      const gy = Math.abs(t.y - m.y);
      if (gy < bestDyAbs) {
        bestDyAbs = gy;
        bestDy = t.y - m.y;
        yLine = t.y;
      }
    }
  }
  if (xLine !== undefined || yLine !== undefined) {
    return { dx: bestDx, dy: bestDy, xLine, yLine, label: 'Snap: Align' };
  }
  return null;
}

/** Maps a point from component-local coordinates to world coordinates. */
export function localToWorldPoint(p: Vec, t: Transform): Vec {
  const rad = (t.rot * Math.PI) / 180;
  const x0 = t.mirrorX ? -p.x : p.x;
  const y0 = t.mirrorY ? -p.y : p.y;
  return {
    x: x0 * Math.cos(rad) - y0 * Math.sin(rad) + t.dx,
    y: x0 * Math.sin(rad) + y0 * Math.cos(rad) + t.dy,
  };
}

/** Maps a point from world coordinates into component-local coordinates. */
export function worldToLocalPoint(p: Vec, t: Transform): Vec {
  const dx = p.x - t.dx;
  const dy = p.y - t.dy;
  const rad = (-t.rot * Math.PI) / 180;
  const rx = dx * Math.cos(rad) - dy * Math.sin(rad);
  const ry = dx * Math.sin(rad) + dy * Math.cos(rad);
  return { x: t.mirrorX ? -rx : rx, y: t.mirrorY ? -ry : ry };
}

/** Scales a PolySet about its local origin. */
export function scalePolySet(ps: PolySet, sx: number, sy: number): PolySet {
  const scaled = ps.map((reg) => reg.map((ring) => ring.map((p) => ({ x: p.x * sx, y: p.y * sy }))));
  return normaliseOrientation(scaled);
}

export function applyTransform(ps: PolySet, t: Transform): PolySet {
  const a = (t.rot * Math.PI) / 180;
  const ca = Math.cos(a);
  const sa = Math.sin(a);
  const transformed = ps.map((reg) =>
    reg.map((ring) =>
      ring.map((p) => {
        let x = t.mirrorX ? -p.x : p.x;
        let y = t.mirrorY ? -p.y : p.y;
        const rx = x * ca - y * sa;
        const ry = x * sa + y * ca;
        x = rx + t.dx;
        y = ry + t.dy;
        return { x, y };
      }),
    ),
  );
  // Mirroring along one axis reverses winding; normalise so Green's-theorem integrals stay positive.
  return normaliseOrientation(transformed);
}

export function identityTransform(): Transform {
  return { dx: 0, dy: 0, rot: 0, mirrorX: false, mirrorY: false };
}

export interface GeoIssue {
  level: 'error' | 'warning';
  message: string;
}

export function validatePolySet(ps: PolySet): GeoIssue[] {
  const issues: GeoIssue[] = [];
  if (!ps.length) {
    issues.push({ level: 'error', message: 'No geometry: the section is empty.' });
    return issues;
  }
  if (polySetArea(ps) <= 1e-9) issues.push({ level: 'error', message: 'Section area is zero — the outline may be degenerate.' });
  let openish = 0;
  ps.forEach((reg, ri) => {
    if (!reg.length) return;
    const outer = reg[0];
    if (outer.length < 3) issues.push({ level: 'error', message: `Region ${ri + 1}: fewer than three vertices.` });
    if (ringSelfIntersects(outer)) issues.push({ level: 'error', message: `Region ${ri + 1}: the outer boundary intersects itself.` });
    for (let h = 1; h < reg.length; h++) {
      if (ringSelfIntersects(reg[h])) issues.push({ level: 'error', message: `Region ${ri + 1}: hole ${h} intersects itself.` });
      // hole must sit inside the outer ring: compare areas
      const holeA = Math.abs(ringAreaOf(reg[h]));
      const outerA = Math.abs(ringAreaOf(outer));
      if (holeA >= outerA) issues.push({ level: 'error', message: `Region ${ri + 1}: hole ${h} is larger than its outer boundary.` });
    }
    for (const ring of reg) {
      for (let i = 0; i < ring.length; i++) {
        if (vdist(ring[i], ring[(i + 1) % ring.length]) < 1e-9) openish++;
      }
    }
  });
  if (openish) issues.push({ level: 'warning', message: `${openish} zero-length edge(s) were removed automatically.` });
  return issues;
}

function ringAreaOf(r: { x: number; y: number }[]): number {
  let a = 0;
  for (let i = 0, n = r.length; i < n; i++) a += r[i].x * r[(i + 1) % n].y - r[(i + 1) % n].x * r[i].y;
  return a / 2;
}

/** Bounding rectangle of the whole set as a PolySet (used by trim/extend). */
export function rectPoly(x0: number, y0: number, x1: number, y1: number): PolySet {
  return [
    [
      [
        { x: x0, y: y0 },
        { x: x1, y: y0 },
        { x: x1, y: y1 },
        { x: x0, y: y1 },
      ],
    ],
  ];
}

/** Measures signed/unsigned X, Y offsets, Euclidean length, and angle between two points. */
export function measurePoints(a: Vec, b: Vec): {
  dx: number;
  dy: number;
  absDx: number;
  absDy: number;
  length: number;
  angleDeg: number;
} {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  return {
    dx,
    dy,
    absDx: Math.abs(dx),
    absDy: Math.abs(dy),
    length: Math.hypot(dx, dy),
    angleDeg: (Math.atan2(dy, dx) * 180) / Math.PI,
  };
}

/** Measures perpendicular distance (and X/Y components) between two parallel line segments. */
export function measureParallelEdges(
  e1a: Vec,
  e1b: Vec,
  e2a: Vec,
  e2b: Vec,
  angleTolDeg = 1,
):
  | { parallel: true; distance: number; dx: number; dy: number; p1: Vec; p2: Vec }
  | { parallel: false; angleDeg: number } {
  const l1 = vdist(e1a, e1b);
  const l2 = vdist(e2a, e2b);
  if (l1 < 1e-9 || l2 < 1e-9) return { parallel: false, angleDeg: 0 };
  const u1 = { x: (e1b.x - e1a.x) / l1, y: (e1b.y - e1a.y) / l1 };
  const u2 = { x: (e2b.x - e2a.x) / l2, y: (e2b.y - e2a.y) / l2 };
  const cross = Math.abs(u1.x * u2.y - u1.y * u2.x);
  const dot = Math.max(-1, Math.min(1, Math.abs(u1.x * u2.x + u1.y * u2.y)));
  const angleDeg = (Math.acos(dot) * 180) / Math.PI;
  if (cross > Math.sin((angleTolDeg * Math.PI) / 180)) {
    return { parallel: false, angleDeg };
  }
  const n = { x: -u1.y, y: u1.x };
  const s2a = (e2a.x - e1a.x) * u1.x + (e2a.y - e1a.y) * u1.y;
  const s2b = (e2b.x - e1a.x) * u1.x + (e2b.y - e1a.y) * u1.y;
  const s2Min = Math.min(s2a, s2b);
  const s2Max = Math.max(s2a, s2b);
  const ovMin = Math.max(0, s2Min);
  const ovMax = Math.min(l1, s2Max);
  const sMid = ovMax >= ovMin ? (ovMin + ovMax) / 2 : (s2Min + s2Max) / 2;
  const p1 = { x: e1a.x + u1.x * sMid, y: e1a.y + u1.y * sMid };
  const signedPerp = (e2a.x - e1a.x) * n.x + (e2a.y - e1a.y) * n.y;
  const p2 = { x: p1.x + n.x * signedPerp, y: p1.y + n.y * signedPerp };
  return {
    parallel: true,
    distance: Math.abs(signedPerp),
    dx: Math.abs(p2.x - p1.x),
    dy: Math.abs(p2.y - p1.y),
    p1,
    p2,
  };
}

/** Measures distance (perpendicular if parallel, shortest segment distance otherwise) and acute angle between any two line segments. */
export function measureEdges(
  e1a: Vec,
  e1b: Vec,
  e2a: Vec,
  e2b: Vec,
  angleTolDeg = 0.5,
): {
  parallel: boolean;
  angleDeg: number;
  distance: number;
  dx: number;
  dy: number;
  p1: Vec;
  p2: Vec;
  intersection?: Vec;
} {
  const l1 = vdist(e1a, e1b);
  const l2 = vdist(e2a, e2b);
  if (l1 < 1e-9 || l2 < 1e-9) {
    return { parallel: true, angleDeg: 0, distance: vdist(e1a, e2a), dx: Math.abs(e2a.x - e1a.x), dy: Math.abs(e2a.y - e1a.y), p1: e1a, p2: e2a };
  }
  const par = measureParallelEdges(e1a, e1b, e2a, e2b, angleTolDeg);
  if (par.parallel) {
    return { parallel: true, angleDeg: 0, distance: par.distance, dx: par.dx, dy: par.dy, p1: par.p1, p2: par.p2 };
  }
  // Infinite-line intersection (if cross != 0)
  const dx1 = e1b.x - e1a.x;
  const dy1 = e1b.y - e1a.y;
  const dx2 = e2b.x - e2a.x;
  const dy2 = e2b.y - e2a.y;
  const denom = dx1 * dy2 - dy1 * dx2;
  let intersection: Vec | undefined;
  let segIntersect: Vec | undefined;
  if (Math.abs(denom) > 1e-12) {
    const rx = e2a.x - e1a.x;
    const ry = e2a.y - e1a.y;
    const t = (rx * dy2 - ry * dx2) / denom;
    const u = (rx * dy1 - ry * dx1) / denom;
    intersection = { x: e1a.x + t * dx1, y: e1a.y + t * dy1 };
    if (t >= -1e-6 && t <= 1 + 1e-6 && u >= -1e-6 && u <= 1 + 1e-6) {
      segIntersect = intersection;
    }
  }
  if (segIntersect) {
    return { parallel: false, angleDeg: par.angleDeg, distance: 0, dx: 0, dy: 0, p1: segIntersect, p2: segIntersect, intersection };
  }
  // Shortest pair among endpoint-to-opposite-segment projections
  const cands: { a: Vec; b: Vec }[] = [
    { a: e1a, b: closestPointOnSegment(e1a, e2a, e2b) },
    { a: e1b, b: closestPointOnSegment(e1b, e2a, e2b) },
    { a: closestPointOnSegment(e2a, e1a, e1b), b: e2a },
    { a: closestPointOnSegment(e2b, e1a, e1b), b: e2b },
  ];
  let best = cands[0];
  let bestD = vdist(best.a, best.b);
  for (let i = 1; i < cands.length; i++) {
    const d = vdist(cands[i].a, cands[i].b);
    if (d < bestD) {
      bestD = d;
      best = cands[i];
    }
  }
  return {
    parallel: false,
    angleDeg: par.angleDeg,
    distance: bestD,
    dx: Math.abs(best.b.x - best.a.x),
    dy: Math.abs(best.b.y - best.a.y),
    p1: best.a,
    p2: best.b,
    intersection,
  };
}

/** Liang-Barsky test: returns true if line segment (a, b) intersects axis-aligned viewport rect. */
export function segmentInRect(
  a: Vec,
  b: Vec,
  r: { xmin: number; xmax: number; ymin: number; ymax: number },
): boolean {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  let t0 = 0;
  let t1 = 1;
  const checks: [number, number][] = [
    [-dx, a.x - r.xmin],
    [dx, r.xmax - a.x],
    [-dy, a.y - r.ymin],
    [dy, r.ymax - a.y],
  ];
  for (const [p, q] of checks) {
    if (Math.abs(p) < 1e-12) {
      if (q < 0) return false;
    } else {
      const t = q / p;
      if (p < 0) {
        if (t > t1) return false;
        if (t > t0) t0 = t;
      } else {
        if (t < t0) return false;
        if (t < t1) t1 = t;
      }
    }
  }
  return t0 <= t1;
}
