/**
 * Minimal but real DXF reader/writer.
 * Reads ASCII DXF entities LINE, LWPOLYLINE, POLYLINE/VERTEX, ARC, CIRCLE, SPLINE(skipped)
 * and assembles closed profiles (with holes detected by containment).
 */
import type { PolySet, Ring, Vec } from '../types';
import { arcPts, bboxOf, dedupeRing, pointInRing, ringArea, vdist } from './poly';

export interface DxfLayer {
  name: string;
  count: number;
}

export interface DxfParseResult {
  loops: { points: Vec[]; closed: boolean; layer: string }[];
  layers: DxfLayer[];
  units: string;
  unitScale: number; // to mm
  skipped: string[];
  openCount: number;
}

interface Pair {
  code: number;
  value: string;
}

function pairs(text: string): Pair[] {
  const lines = text.split(/\r\n|\r|\n/);
  const out: Pair[] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = Number(lines[i].trim());
    if (!Number.isFinite(code)) continue;
    out.push({ code, value: lines[i + 1] });
  }
  return out;
}

const UNITS: Record<number, { name: string; scale: number }> = {
  0: { name: 'unitless (assumed mm)', scale: 1 },
  1: { name: 'inch', scale: 25.4 },
  2: { name: 'foot', scale: 304.8 },
  4: { name: 'mm', scale: 1 },
  5: { name: 'cm', scale: 10 },
  6: { name: 'm', scale: 1000 },
};

export function parseDxf(text: string): DxfParseResult {
  const ps = pairs(text);
  const skipped: string[] = [];
  let unitScale = 1;
  let units = 'unitless (assumed mm)';
  for (let i = 0; i < ps.length - 1; i++) {
    if (ps[i].code === 9 && ps[i].value.trim() === '$INSUNITS') {
      const v = Number(ps[i + 1].value.trim());
      const u = UNITS[v];
      if (u) {
        unitScale = u.scale;
        units = u.name;
      }
    }
  }
  const loops: DxfParseResult['loops'] = [];
  const layerCount = new Map<string, number>();
  const bump = (l: string) => layerCount.set(l, (layerCount.get(l) ?? 0) + 1);

  let i = 0;
  let inEntities = false;
  while (i < ps.length) {
    const p = ps[i];
    if (p.code === 0 && p.value.trim() === 'SECTION') {
      const nxt = ps[i + 1];
      inEntities = !!nxt && nxt.code === 2 && nxt.value.trim() === 'ENTITIES';
      i += 2;
      continue;
    }
    if (p.code === 0 && p.value.trim() === 'ENDSEC') {
      inEntities = false;
      i++;
      continue;
    }
    if (!inEntities || p.code !== 0) {
      i++;
      continue;
    }
    const type = p.value.trim();
    // collect the entity's group pairs
    let j = i + 1;
    const fields: Pair[] = [];
    while (j < ps.length && ps[j].code !== 0) {
      fields.push(ps[j]);
      j++;
    }
    const get = (code: number) => fields.filter((f) => f.code === code).map((f) => f.value);
    const first = (code: number, d = 0) => {
      const v = get(code)[0];
      const n = v === undefined ? NaN : Number(v);
      return Number.isFinite(n) ? n : d;
    };
    const layer = get(8)[0] ?? '0';
    if (type === 'LINE') {
      loops.push({ points: [{ x: first(10), y: first(20) }, { x: first(11), y: first(21) }], closed: false, layer });
      bump(layer);
    } else if (type === 'LWPOLYLINE') {
      const xs = get(10).map(Number);
      const ys = get(20).map(Number);
      const flags = first(70);
      const pts: Vec[] = [];
      for (let k = 0; k < Math.min(xs.length, ys.length); k++) pts.push({ x: xs[k], y: ys[k] });
      if (pts.length >= 2) {
        loops.push({ points: pts, closed: (flags & 1) === 1, layer });
        bump(layer);
      }
    } else if (type === 'POLYLINE') {
      const flags = first(70);
      const pts: Vec[] = [];
      let k = j;
      while (k < ps.length) {
        if (ps[k].code === 0 && ps[k].value.trim() === 'VERTEX') {
          let m = k + 1;
          const vf: Pair[] = [];
          while (m < ps.length && ps[m].code !== 0) {
            vf.push(ps[m]);
            m++;
          }
          const gx = vf.find((f) => f.code === 10);
          const gy = vf.find((f) => f.code === 20);
          if (gx && gy) pts.push({ x: Number(gx.value), y: Number(gy.value) });
          k = m;
        } else if (ps[k].code === 0 && ps[k].value.trim() === 'SEQEND') {
          k++;
          break;
        } else break;
      }
      if (pts.length >= 2) {
        loops.push({ points: pts, closed: (flags & 1) === 1, layer });
        bump(layer);
      }
      j = k;
    } else if (type === 'CIRCLE') {
      const cx = first(10);
      const cy = first(20);
      const r = first(40);
      if (r > 0) {
        loops.push({ points: arcPts(cx, cy, r, 0, 2 * Math.PI, 48), closed: true, layer });
        bump(layer);
      }
    } else if (type === 'ARC') {
      const cx = first(10);
      const cy = first(20);
      const r = first(40);
      const a0 = (first(50) * Math.PI) / 180;
      const a1 = (first(51) * Math.PI) / 180;
      if (r > 0) {
        const sweep = a1 < a0 ? a1 + 2 * Math.PI : a1;
        loops.push({ points: arcPts(cx, cy, r, a0, sweep, 24), closed: false, layer });
        bump(layer);
      }
    } else if (type === 'SPLINE' || type === 'ELLIPSE') {
      skipped.push(`${type} on layer ${layer} was skipped (convert it to a polyline first).`);
    } else if (type === 'HATCH' || type === 'INSERT' || type === 'TEXT' || type === 'MTEXT' || type === 'DIMENSION') {
      // ignored silently — not geometry we use
    } else if (type !== 'ENDBLK' && type !== 'BLOCK') {
      skipped.push(`${type} is not supported and was skipped.`);
    }
    i = j;
  }

  const scale = (pts: Vec[]) => pts.map((p) => ({ x: p.x * unitScale, y: p.y * unitScale }));
  return {
    loops: loops.map((l) => ({ ...l, points: scale(l.points) })),
    layers: [...layerCount.entries()].map(([name, count]) => ({ name, count })),
    units,
    unitScale,
    skipped: [...new Set(skipped)],
    openCount: 0,
  };
}

/** Chains open loops end-to-end and returns closed rings. */
export function assembleRings(loops: DxfParseResult['loops'], tol = 0.5): { rings: Ring[]; open: number } {
  const rings: Ring[] = [];
  const openChains: Vec[][] = [];
  const tolAbs = tol;
  for (const l of loops) {
    if (l.closed && l.points.length >= 3) rings.push(dedupeRing(l.points));
    else openChains.push(l.points.map((p) => ({ ...p })));
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 0; i < openChains.length; i++) {
      for (let j = i + 1; j < openChains.length; j++) {
        const a = openChains[i];
        const b = openChains[j];
        const aS = a[0];
        const aE = a[a.length - 1];
        const bS = b[0];
        const bE = b[b.length - 1];
        let merged: Vec[] | null = null;
        if (vdist(aE, bS) <= tolAbs) merged = [...a, ...b.slice(1)];
        else if (vdist(aE, bE) <= tolAbs) merged = [...a, ...[...b].reverse().slice(1)];
        else if (vdist(aS, bE) <= tolAbs) merged = [...b, ...a.slice(1)];
        else if (vdist(aS, bS) <= tolAbs) merged = [...[...b].reverse(), ...a.slice(1)];
        if (merged) {
          openChains.splice(j, 1);
          openChains[i] = merged;
          changed = true;
          break;
        }
      }
      if (changed) break;
    }
  }
  let open = 0;
  for (const c of openChains) {
    if (c.length >= 3 && vdist(c[0], c[c.length - 1]) <= tolAbs) rings.push(dedupeRing(c));
    else open++;
  }
  return { rings, open };
}

/** Nests rings into regions: an even number of enclosing rings means a hole. */
export function ringsToPolySet(rings: Ring[]): PolySet {
  const info = rings.map((r) => ({ r, a: Math.abs(ringArea(r)), depth: 0 }));
  for (let i = 0; i < info.length; i++) {
    for (let j = 0; j < info.length; j++) {
      if (i === j) continue;
      if (info[j].a > info[i].a && pointInRing(info[i].r[0], info[j].r)) info[i].depth++;
    }
  }
  const out: PolySet = [];
  const byDepth = info.filter((x) => x.depth % 2 === 0);
  for (const outer of byDepth) {
    const reg: Ring[] = [ringArea(outer.r) > 0 ? outer.r : [...outer.r].reverse()];
    for (const inner of info) {
      if (inner.depth === outer.depth + 1 && pointInRing(inner.r[0], outer.r)) {
        reg.push(ringArea(inner.r) < 0 ? inner.r : [...inner.r].reverse());
      }
    }
    out.push(reg);
  }
  return out;
}

export function dxfPreviewBounds(loops: DxfParseResult['loops']) {
  const pts = loops.flatMap((l) => l.points);
  return bboxOf(pts.length ? [[pts]] : []);
}

// ------------------------------------------------------------------ export
export function exportDxf(sets: { name: string; color: string; geometry: PolySet }[], unitScale = 1): string {
  const lines: string[] = [];
  const w = (code: number, value: string | number) => {
    lines.push(String(code));
    lines.push(String(value));
  };
  w(0, 'SECTION');
  w(2, 'HEADER');
  w(9, '$ACADVER');
  w(1, 'AC1009');
  w(9, '$INSUNITS');
  w(70, 4);
  w(0, 'ENDSEC');
  w(0, 'SECTION');
  w(2, 'TABLES');
  w(0, 'TABLE');
  w(2, 'LAYER');
  w(70, sets.length || 1);
  const layerNames = sets.length ? sets.map((s) => s.name.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 30)) : ['0'];
  for (const n of layerNames) {
    w(0, 'LAYER');
    w(2, n);
    w(70, 0);
    w(62, 7);
    w(6, 'CONTINUOUS');
  }
  w(0, 'ENDTAB');
  w(0, 'ENDSEC');
  w(0, 'SECTION');
  w(2, 'ENTITIES');
  sets.forEach((s, idx) => {
    const layer = layerNames[idx] ?? '0';
    for (const reg of s.geometry) {
      for (const ring of reg) {
        const pts = ring.map((p) => ({ x: p.x / unitScale, y: p.y / unitScale }));
        if (pts.length < 3) continue;
        w(0, 'POLYLINE');
        w(8, layer);
        w(66, 1);
        w(70, 1);
        w(10, 0);
        w(20, 0);
        w(30, 0);
        for (const p of pts) {
          w(0, 'VERTEX');
          w(8, layer);
          w(10, p.x.toFixed(6));
          w(20, p.y.toFixed(6));
          w(30, 0);
          w(70, 0);
        }
        w(0, 'SEQEND');
        w(8, layer);
      }
    }
  });
  w(0, 'ENDSEC');
  w(0, 'EOF');
  return lines.join('\n');
}
