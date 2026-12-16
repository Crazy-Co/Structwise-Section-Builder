/** Center-to-center relative and origin positioning dimensions for components and groups. */
import type { SectionComponent, Vec } from '../types';
import { applyTransform } from './ops';
import { bboxOf, type BBox } from './poly';

export interface RelDim {
  key: string;
  targetIds: string[];
  axis: 'x' | 'y';
  mode: 'origin' | 'center';
  a: Vec;
  b: Vec;
  /** Optional center points so the canvas can draw extension witness lines to each center. */
  witnessA?: Vec;
  witnessB?: Vec;
  labelPrefix: string;
  rawValue: number;
  sign: 1;
  pillOffset?: Vec;
  locked: boolean;
}

export interface Entity {
  key: string;
  memberIds: string[];
  bbox: BBox;
  center: Vec;
  locked: boolean;
}

export function unionBBox(boxes: BBox[]): BBox {
  let xmin = Infinity;
  let ymin = Infinity;
  let xmax = -Infinity;
  let ymax = -Infinity;
  for (const b of boxes) {
    if (b.xmin < xmin) xmin = b.xmin;
    if (b.ymin < ymin) ymin = b.ymin;
    if (b.xmax > xmax) xmax = b.xmax;
    if (b.ymax > ymax) ymax = b.ymax;
  }
  return { xmin, ymin, xmax, ymax, w: xmax - xmin, h: ymax - ymin };
}

export function buildEntities(visible: SectionComponent[]): { entities: Entity[]; byCompId: Map<string, Entity> } {
  const byCompId = new Map<string, Entity>();
  const entities: Entity[] = [];
  const groupBuckets = new Map<string, SectionComponent[]>();

  for (const c of visible) {
    if (c.groupId) {
      const arr = groupBuckets.get(c.groupId) ?? [];
      arr.push(c);
      groupBuckets.set(c.groupId, arr);
    } else {
      const bb = bboxOf(applyTransform(c.geometry, c.transform));
      const ent: Entity = {
        key: `c:${c.id}`,
        memberIds: [c.id],
        bbox: bb,
        center: { x: (bb.xmin + bb.xmax) / 2, y: (bb.ymin + bb.ymax) / 2 },
        locked: c.locked,
      };
      entities.push(ent);
      byCompId.set(c.id, ent);
    }
  }

  for (const [gid, members] of groupBuckets) {
    const boxes = members.map((m) => bboxOf(applyTransform(m.geometry, m.transform)));
    const bb = unionBBox(boxes);
    const ent: Entity = {
      key: `g:${gid}`,
      memberIds: members.map((m) => m.id),
      bbox: bb,
      center: { x: (bb.xmin + bb.xmax) / 2, y: (bb.ymin + bb.ymax) / 2 },
      locked: members.every((m) => m.locked),
    };
    entities.push(ent);
    for (const m of members) byCompId.set(m.id, ent);
  }

  return { entities, byCompId };
}

export function computeRelativeDims(
  components: SectionComponent[],
  selection: string[],
  scale: number,
  coordMode: 'relative' | 'global' = 'relative',
): RelDim[] {
  const visible = components.filter((c) => c.visible);
  if (!visible.length || !selection.length) return [];

  const { entities, byCompId } = buildEntities(visible);

  // Deduplicate selected entities in selection order (so a selected group counts as 1 entity).
  const selectedEntities: Entity[] = [];
  const seenKeys = new Set<string>();
  for (const id of selection) {
    const ent = byCompId.get(id);
    if (ent && !seenKeys.has(ent.key)) {
      seenKeys.add(ent.key);
      selectedEntities.push(ent);
    }
  }
  if (!selectedEntities.length) return [];

  const out: RelDim[] = [];
  const s = Math.max(scale, 0.05);

  // Global mode (or 1 selected entity in relative mode): show global origin coordinates x0, y0 outside entity bbox
  if (coordMode === 'global' || selectedEntities.length === 1) {
    const target = selectedEntities[selectedEntities.length - 1];
    const tc = target.center;
    const tb = target.bbox;
    const yOx = Math.max(tb.ymax, 0) + 52 / s;
    const xOy = Math.min(tb.xmin, 0) - 56 / s;

    out.push({
      key: `rel-ox-${target.key}`,
      targetIds: target.memberIds,
      axis: 'x',
      mode: 'origin',
      a: { x: 0, y: yOx },
      b: { x: tc.x, y: yOx },
      witnessA: { x: 0, y: 0 },
      witnessB: tc,
      labelPrefix: 'x₀',
      rawValue: tc.x,
      sign: 1,
      pillOffset: Math.abs(tc.x) * s < 32 ? { x: 28 / s, y: 0 } : undefined,
      locked: target.locked,
    });
    out.push({
      key: `rel-oy-${target.key}`,
      targetIds: target.memberIds,
      axis: 'y',
      mode: 'origin',
      a: { x: xOy, y: 0 },
      b: { x: xOy, y: tc.y },
      witnessA: { x: 0, y: 0 },
      witnessB: tc,
      labelPrefix: 'y₀',
      rawValue: tc.y,
      sign: 1,
      pillOffset: Math.abs(tc.y) * s < 32 ? { x: 0, y: -22 / s } : undefined,
      locked: target.locked,
    });
  }

  if (coordMode === 'global') return out;

  // Pairwise center-to-center relative dimensions between reference entity and target entity
  let ref: Entity | null = null;
  let target: Entity | null = null;

  if (selectedEntities.length >= 2) {
    ref = selectedEntities[0];
    target = selectedEntities[selectedEntities.length - 1];
  } else {
    target = selectedEntities[0];
    let bestD = Infinity;
    for (const other of entities) {
      if (other.key === target.key) continue;
      const d = Math.hypot(other.center.x - target.center.x, other.center.y - target.center.y);
      if (d < bestD) {
        bestD = d;
        ref = other;
      }
    }
  }

  if (ref && target && ref.key !== target.key) {
    const rb = ref.bbox;
    const tb = target.bbox;
    const rc = ref.center;
    const tc = target.center;

    const dx = tc.x - rc.x;
    const yLine = Math.max(rb.ymax, tb.ymax) + 54 / s;
    out.push({
      key: `rel-dx-${ref.key}-${target.key}`,
      targetIds: target.memberIds,
      axis: 'x',
      mode: 'center',
      a: { x: rc.x, y: yLine },
      b: { x: tc.x, y: yLine },
      witnessA: rc,
      witnessB: tc,
      labelPrefix: 'Δx',
      rawValue: dx,
      sign: 1,
      pillOffset: Math.abs(dx) * s < 28 ? { x: 0, y: 12 / s } : undefined,
      locked: target.locked,
    });

    const dy = tc.y - rc.y;
    const xLine = Math.min(rb.xmin, tb.xmin) - 58 / s;
    out.push({
      key: `rel-dy-${ref.key}-${target.key}`,
      targetIds: target.memberIds,
      axis: 'y',
      mode: 'center',
      a: { x: xLine, y: rc.y },
      b: { x: xLine, y: tc.y },
      witnessA: rc,
      witnessB: tc,
      labelPrefix: 'Δy',
      rawValue: dy,
      sign: 1,
      pillOffset: Math.abs(dy) * s < 28 ? { x: -22 / s, y: 0 } : undefined,
      locked: target.locked,
    });
  }

  return out;
}

export interface ScreenBadgeInput {
  key: string;
  x: number;
  y: number;
  text: string;
  priority: number;
  estH?: number;
}

export interface ScreenBadgePlaced {
  key: string;
  x: number;
  y: number;
  anchorX: number;
  anchorY: number;
  shifted: boolean;
}

const BADGE_OFFSETS: [number, number][] = (() => {
  const pts: [number, number][] = [[0, 0]];
  for (let ring = 1; ring <= 10; ring++) {
    const d = ring * 20;
    const h = ring * 34;
    pts.push([0, -d], [0, d], [h, 0], [-h, 0]);
    for (const sx of [-1, 1]) {
      for (const sy of [-1, 1]) {
        pts.push([sx * h, sy * d]);
        if (ring >= 2) pts.push([sx * (h + 26), sy * (d - 10)]);
      }
    }
  }
  return pts.sort((a, b) => a[0] * a[0] + a[1] * a[1] - (b[0] * b[0] + b[1] * b[1]));
})();

export interface ScreenRectBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Reposition screen-space labels/pills greedily so text badges never overlap each other or section geometry. */
export function layoutScreenBadges(
  items: ScreenBadgeInput[],
  bounds?: { w: number; h: number },
  obstacles: ScreenRectBox[] = [],
): Map<string, ScreenBadgePlaced> {
  const placed: ScreenRectBox[] = [];
  const result = new Map<string, ScreenBadgePlaced>();
  const ordered = [...items].sort((a, b) => b.priority - a.priority);
  const pad = 6;

  const overlapsList = (list: ScreenRectBox[], x0: number, y0: number, x1: number, y1: number) => {
    for (const b of list) {
      if (x0 < b.x1 && x1 > b.x0 && y0 < b.y1 && y1 > b.y0) return true;
    }
    return false;
  };

  for (const item of ordered) {
    const w = Math.max(38, item.text.length * 6.4 + 14) + pad;
    const h = (item.estH ?? 18) + pad;
    const inView = !bounds || (item.x >= -20 && item.x <= bounds.w + 20 && item.y >= -20 && item.y <= bounds.h + 20);
    let bestX = item.x;
    let bestY = item.y;
    let found = false;

    // Pass 1: avoid both other badges and component geometry inside viewport
    for (const [dx, dy] of BADGE_OFFSETS) {
      const cx = item.x + dx;
      const cy = item.y + dy;
      const x0 = cx - w / 2;
      const y0 = cy - h / 2;
      const x1 = cx + w / 2;
      const y1 = cy + h / 2;
      if (inView && bounds && (x0 < 4 || x1 > bounds.w - 4 || y0 < 4 || y1 > bounds.h - 4)) continue;
      if (!overlapsList(placed, x0, y0, x1, y1) && !overlapsList(obstacles, x0, y0, x1, y1)) {
        bestX = cx;
        bestY = cy;
        found = true;
        break;
      }
    }

    // Pass 2: if geometry fills viewport, avoid badge-to-badge overlap cleanly
    if (!found) {
      for (const [dx, dy] of BADGE_OFFSETS) {
        const cx = item.x + dx;
        const cy = item.y + dy;
        const x0 = cx - w / 2;
        const y0 = cy - h / 2;
        const x1 = cx + w / 2;
        const y1 = cy + h / 2;
        if (inView && bounds && (x0 < 4 || x1 > bounds.w - 4 || y0 < 4 || y1 > bounds.h - 4)) continue;
        if (!overlapsList(placed, x0, y0, x1, y1)) {
          bestX = cx;
          bestY = cy;
          found = true;
          break;
        }
      }
    }

    if (!found) {
      for (const [dx, dy] of BADGE_OFFSETS) {
        const cx = item.x + dx;
        const cy = item.y + dy;
        if (!overlapsList(placed, cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2)) {
          bestX = cx;
          bestY = cy;
          found = true;
          break;
        }
      }
    }

    placed.push({ x0: bestX - w / 2, y0: bestY - h / 2, x1: bestX + w / 2, y1: bestY + h / 2 });
    result.set(item.key, {
      key: item.key,
      x: bestX,
      y: bestY,
      anchorX: item.x,
      anchorY: item.y,
      shifted: Math.hypot(bestX - item.x, bestY - item.y) > 10,
    });
  }

  return result;
}
