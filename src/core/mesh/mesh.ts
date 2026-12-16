/**
 * 2D mesh engine: conforming triangular mesh of an arbitrary section with holes.
 *
 * Strategy: a background grid is laid over the bounding box. Cells fully inside
 * the material become two triangles; cells crossed by the boundary are clipped
 * against the section with an exact boolean intersection and triangulated with
 * ear clipping. Nodes are welded on a tolerance so the mesh is conforming.
 */
import earcut from 'earcut';
import type { MeshType, PolySet, Vec } from '../types';
import { bboxOf, pointInPolySet, polySetArea } from '../geometry/poly';
import { intersectSets, rectPoly } from '../geometry/ops';

export interface Mesh {
  nodes: Vec[];
  /** Element topology mode used when generating the mesh */
  elementType: MeshType;
  /** 3 node indices per triangular element, counter-clockwise */
  tris: number[];
  /** 4 node indices per quadrilateral element, counter-clockwise */
  quads: number[];
  /** 1 when the node lies on the section boundary */
  boundary: Uint8Array;
  /** boundary edges as [n1, n2] with the material on the left */
  edges: [number, number][];
  size: number;
}

export interface MeshStats {
  nodeCount: number;
  elementCount: number;
  triCount: number;
  quadCount: number;
  totalArea: number;
  sectionArea: number;
  areaError: number;
  minAngle: number;
  badElements: number;
  meanAspect: number;
  maxEdge: number;
}

const KEY = (x: number, y: number) => `${Math.round(x * 1e6)}_${Math.round(y * 1e6)}`;

export function generateMesh(ps: PolySet, targetSize: number, boundaryRefine = false, elementType: MeshType = 'tri'): Mesh {
  const bb = bboxOf(ps);
  const span = Math.max(bb.w, bb.h);
  const effectiveTarget = boundaryRefine ? targetSize * 0.7 : targetSize;
  const base = Math.max(effectiveTarget, span / 500);
  let h = base;
  let nx = Math.ceil(bb.w / h);
  let ny = Math.ceil(bb.h / h);
  const maxCells = boundaryRefine ? 28000 : 20000;
  while (nx * ny > maxCells) {
    h *= 1.2;
    nx = Math.ceil(bb.w / h);
    ny = Math.ceil(bb.h / h);
  }
  const x0 = bb.xmin - h * 0.0013;
  const y0 = bb.ymin - h * 0.0017;
  const nodes: Vec[] = [];
  const index = new Map<string, number>();
  const tris: number[] = [];
  const quads: number[] = [];

  // boundary segments, used to decide whether a cell is clear of the outline
  const segs: { x0: number; y0: number; x1: number; y1: number; sx0: number; sy0: number; sx1: number; sy1: number }[] = [];
  for (const reg of ps)
    for (const ring of reg)
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i];
        const b = ring[(i + 1) % ring.length];
        segs.push({
          x0: a.x, y0: a.y, x1: b.x, y1: b.y,
          sx0: Math.min(a.x, b.x), sy0: Math.min(a.y, b.y),
          sx1: Math.max(a.x, b.x), sy1: Math.max(a.y, b.y),
        });
      }

  const node = (x: number, y: number): number => {
    const k = KEY(x, y);
    const found = index.get(k);
    if (found !== undefined) return found;
    const id = nodes.length;
    nodes.push({ x, y });
    index.set(k, id);
    return id;
  };
  const minArea2 = (span * 1e-7) ** 2;
  const pushTri = (a: number, b: number, c: number) => {
    const A = nodes[a];
    const B = nodes[b];
    const C = nodes[c];
    const area2 = (B.x - A.x) * (C.y - A.y) - (C.x - A.x) * (B.y - A.y);
    if (Math.abs(area2) < minArea2) return;
    if (area2 > 0) tris.push(a, b, c);
    else tris.push(a, c, b);
  };
  const pushQuad = (a: number, b: number, c: number, d: number) => {
    const pts = [nodes[a], nodes[b], nodes[c], nodes[d]];
    let area2 = 0;
    for (let i = 0; i < 4; i++) {
      const p = pts[i];
      const q = pts[(i + 1) % 4];
      area2 += p.x * q.y - q.x * p.y;
    }
    if (Math.abs(area2) < minArea2) return;
    if (area2 > 0) quads.push(a, b, c, d);
    else quads.push(a, d, c, b);
  };
  const isConvexQuadNodes = (ids: [number, number, number, number]): boolean => {
    const pts = ids.map((id) => nodes[id]);
    let pos = 0;
    let neg = 0;
    for (let i = 0; i < 4; i++) {
      const p = pts[i];
      const q = pts[(i + 1) % 4];
      const r = pts[(i + 2) % 4];
      const cr = (q.x - p.x) * (r.y - q.y) - (q.y - p.y) * (r.x - q.x);
      if (Math.abs(cr) < minArea2) return false;
      if (cr > 0) pos++;
      else neg++;
    }
    return pos === 4 || neg === 4;
  };
  const triangulateRegion = (reg: PolySet) => {
    for (const region of reg) {
      if (!region.length) continue;
      if (elementType === 'quad' && region.length === 1 && region[0].length === 4) {
        const ids = region[0].map((p) => node(p.x, p.y)) as [number, number, number, number];
        if (new Set(ids).size === 4 && isConvexQuadNodes(ids)) {
          pushQuad(ids[0], ids[1], ids[2], ids[3]);
          continue;
        }
      }
      const flat: number[] = [];
      const holes: number[] = [];
      region.forEach((ring, ri) => {
        if (ri > 0) holes.push(flat.length / 2);
        for (const p of ring) flat.push(p.x, p.y);
      });
      const idx = earcut(flat, holes.length ? holes : undefined);
      for (let i = 0; i + 2 < idx.length; i += 3) {
        const a = node(flat[idx[i] * 2], flat[idx[i] * 2 + 1]);
        const b = node(flat[idx[i + 1] * 2], flat[idx[i + 1] * 2 + 1]);
        const c = node(flat[idx[i + 2] * 2], flat[idx[i + 2] * 2 + 1]);
        if (a !== b && b !== c && a !== c) pushTri(a, b, c);
      }
    }
  };

  const insideCache = (x: number, y: number) => pointInPolySet({ x, y }, ps);
  const clearOfOutline = (ax0: number, ay0: number, ax1: number, ay1: number) => {
    for (let k = 0; k < segs.length; k++) {
      const s = segs[k];
      if (s.sx1 < ax0 || s.sx0 > ax1 || s.sy1 < ay0 || s.sy0 > ay1) continue;
      return false;
    }
    return true;
  };

  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const cx0 = x0 + i * h;
      const cy0 = y0 + j * h;
      const cx1 = cx0 + h;
      const cy1 = cy0 + h;
      if (cx1 < bb.xmin || cy1 < bb.ymin || cx0 > bb.xmax || cy0 > bb.ymax) continue;
      const pad = h * 1e-6;
      const allIn =
        insideCache(cx0 + pad, cy0 + pad) &&
        insideCache(cx1 - pad, cy0 + pad) &&
        insideCache(cx1 - pad, cy1 - pad) &&
        insideCache(cx0 + pad, cy1 - pad);
      if (allIn && clearOfOutline(cx0, cy0, cx1, cy1)) {
        const a = node(cx0, cy0);
        const b = node(cx1, cy0);
        const c = node(cx1, cy1);
        const dd = node(cx0, cy1);
        if (elementType === 'quad') {
          pushQuad(a, b, c, dd);
        } else {
          pushTri(a, b, c);
          pushTri(a, c, dd);
        }
      } else {
        const clipped = intersectSets(ps, rectPoly(cx0, cy0, cx1, cy1));
        if (polySetArea(clipped) > 1e-12) triangulateRegion(clipped);
      }
    }
  }

  // boundary edges: directed element edges used exactly once across tris & quads
  const edgeCount = new Map<string, { n1: number; n2: number; c: number }>();
  const countPoly = (ids: number[]) => {
    for (let k = 0; k < ids.length; k++) {
      const a = ids[k];
      const b = ids[(k + 1) % ids.length];
      const key = a < b ? `${a}_${b}` : `${b}_${a}`;
      const rec = edgeCount.get(key);
      if (rec) rec.c++;
      else edgeCount.set(key, { n1: a, n2: b, c: 1 });
    }
  };
  for (let t = 0; t < tris.length; t += 3) countPoly([tris[t], tris[t + 1], tris[t + 2]]);
  for (let q = 0; q < quads.length; q += 4) countPoly([quads[q], quads[q + 1], quads[q + 2], quads[q + 3]]);
  const edges: [number, number][] = [];
  for (const e of edgeCount.values()) if (e.c === 1) edges.push([e.n1, e.n2]);

  // boundary nodes come from the topology, which is exact
  const boundary = new Uint8Array(nodes.length);
  for (const [a, b] of edges) {
    boundary[a] = 1;
    boundary[b] = 1;
  }

  return { nodes, elementType, tris, quads, boundary, edges, size: h };
}

export function meshStats(mesh: Mesh, ps: PolySet): MeshStats {
  let totalArea = 0;
  let minAngle = 180;
  let bad = 0;
  let aspectSum = 0;
  let maxEdge = 0;
  const triCount = mesh.tris.length / 3;
  const quadCount = mesh.quads.length / 4;
  const n = triCount + quadCount;
  for (let t = 0; t < mesh.tris.length; t += 3) {
    const a = mesh.nodes[mesh.tris[t]];
    const b = mesh.nodes[mesh.tris[t + 1]];
    const c = mesh.nodes[mesh.tris[t + 2]];
    const area = ((b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y)) / 2;
    totalArea += Math.abs(area);
    const la = Math.hypot(b.x - c.x, b.y - c.y);
    const lb = Math.hypot(a.x - c.x, a.y - c.y);
    const lc = Math.hypot(a.x - b.x, a.y - b.y);
    const angA = (Math.acos(clamp((lb * lb + lc * lc - la * la) / (2 * lb * lc || 1e-12))) * 180) / Math.PI;
    const angB = (Math.acos(clamp((la * la + lc * lc - lb * lb) / (2 * la * lc || 1e-12))) * 180) / Math.PI;
    const angC = 180 - angA - angB;
    const m = Math.min(angA, angB, angC);
    if (m < minAngle) minAngle = m;
    if (m < 15) bad++;
    const longest = Math.max(la, lb, lc);
    const shortest = Math.max(1e-12, Math.min(la, lb, lc));
    aspectSum += longest / shortest;
    if (longest > maxEdge) maxEdge = longest;
  }
  for (let q = 0; q < mesh.quads.length; q += 4) {
    const pts = [
      mesh.nodes[mesh.quads[q]],
      mesh.nodes[mesh.quads[q + 1]],
      mesh.nodes[mesh.quads[q + 2]],
      mesh.nodes[mesh.quads[q + 3]],
    ];
    totalArea +=
      Math.abs((pts[1].x - pts[0].x) * (pts[2].y - pts[0].y) - (pts[2].x - pts[0].x) * (pts[1].y - pts[0].y)) / 2 +
      Math.abs((pts[2].x - pts[0].x) * (pts[3].y - pts[0].y) - (pts[3].x - pts[0].x) * (pts[2].y - pts[0].y)) / 2;
    let longest = 0;
    let shortest = Infinity;
    let qMinAng = 180;
    for (let i = 0; i < 4; i++) {
      const prev = pts[(i + 3) % 4];
      const cur = pts[i];
      const next = pts[(i + 1) % 4];
      const eLen = Math.hypot(next.x - cur.x, next.y - cur.y);
      if (eLen > longest) longest = eLen;
      if (eLen < shortest) shortest = eLen;
      const u1x = prev.x - cur.x;
      const u1y = prev.y - cur.y;
      const u2x = next.x - cur.x;
      const u2y = next.y - cur.y;
      const den = Math.hypot(u1x, u1y) * Math.hypot(u2x, u2y) || 1e-12;
      const ang = (Math.acos(clamp((u1x * u2x + u1y * u2y) / den)) * 180) / Math.PI;
      if (ang < qMinAng) qMinAng = ang;
    }
    if (qMinAng < minAngle) minAngle = qMinAng;
    if (qMinAng < 15) bad++;
    aspectSum += longest / Math.max(1e-12, shortest);
    if (longest > maxEdge) maxEdge = longest;
  }
  const sectionArea = polySetArea(ps);
  return {
    nodeCount: mesh.nodes.length,
    elementCount: n,
    triCount,
    quadCount,
    totalArea,
    sectionArea,
    areaError: sectionArea !== 0 ? (totalArea - sectionArea) / sectionArea : 0,
    minAngle: n ? minAngle : 0,
    badElements: bad,
    meanAspect: n ? aspectSum / n : 0,
    maxEdge,
  };
}

function clamp(v: number) {
  return Math.max(-1, Math.min(1, v));
}

/** Enumerate all triangular integration sub-cells across both `tris` and `quads`. */
export function meshTriView(mesh: Mesh, fn: (i0: number, i1: number, i2: number) => void) {
  for (let t = 0; t < mesh.tris.length; t += 3) fn(mesh.tris[t], mesh.tris[t + 1], mesh.tris[t + 2]);
  for (let q = 0; q < mesh.quads.length; q += 4) {
    fn(mesh.quads[q], mesh.quads[q + 1], mesh.quads[q + 2]);
    fn(mesh.quads[q], mesh.quads[q + 2], mesh.quads[q + 3]);
  }
}

/** Exact integral of a nodal field over the mesh. */
export function integrateField(mesh: Mesh, f: Float64Array): number {
  let s = 0;
  meshTriView(mesh, (i0, i1, i2) => {
    const a = mesh.nodes[i0];
    const b = mesh.nodes[i1];
    const c = mesh.nodes[i2];
    const area = Math.abs((b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y)) / 2;
    s += (area * (f[i0] + f[i1] + f[i2])) / 3;
  });
  return s;
}

/** Exact integral of the product of two linear nodal fields. */
export function integrateProduct(mesh: Mesh, f: Float64Array, g: Float64Array): number {
  let s = 0;
  meshTriView(mesh, (i0, i1, i2) => {
    const a = mesh.nodes[i0];
    const b = mesh.nodes[i1];
    const c = mesh.nodes[i2];
    const area = Math.abs((b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y)) / 2;
    const fa = [f[i0], f[i1], f[i2]];
    const ga = [g[i0], g[i1], g[i2]];
    let acc = 0;
    for (let i = 0; i < 3; i++)
      for (let j = 0; j < 3; j++) acc += (i === j ? 2 : 1) * fa[i] * ga[j];
    s += (area / 12) * acc;
  });
  return s;
}
