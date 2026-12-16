/** Interactive CAD canvas: canvas layer for grid/mesh/contours, SVG layer for geometry, freehand draw, dimensions & handles. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useStore, type SelectionMode } from '../store';
import {
  applyTransform,
  centrePolySet,
  extractSnapData,
  measureEdges,
  measurePoints,
  moveRingEdge,
  polySetCentroid,
  recenterGeometryWithTransform,
  scalePolySet,
  segmentInRect,
  setRingEdgeLength,
  setRingVertex,
  sharedCornerOfEdges,
  snapMoveAuto,
  snapPointAuto,
  unionSets,
  visibleGridStep,
  type SnapEdge,
  type SnapNode,
  type SnapTargetKind,
} from '../../core/geometry/ops';
import { bboxOf, distToBoundary, pointInPolySet, vdist } from '../../core/geometry/poly';
import { templateById } from '../../core/geometry/shapes';
import { recognizeFreehand } from '../../core/geometry/recognize';
import { computeRelativeDims, layoutScreenBadges, type RelDim, type ScreenBadgeInput, type ScreenRectBox } from '../../core/geometry/relativeDims';
import { len, toMm, UNIT_LABEL, fmt } from '../format';
import { evalMathExpr, isExpressionText } from '../mathExpr';
import { stressFieldValues } from '../../core/stress/stress';
import { JET_LEGEND_GRADIENT, jetCss, paintMeshElements } from '../../core/stress/contourPlot';
import type { PolySet, ProjectState, SectionComponent, Vec } from '../../core/types';

export { JET_LEGEND_GRADIENT as legendGradient, jetCss as colourFor, paintMeshElements };

const DRAW_CURSOR =
  `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24' fill='none' stroke='%23022B3A' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z' fill='%23BFDBF7'/%3E%3C/svg%3E") 2 22, crosshair`;

const COLOURS = ['#1F7A8C', '#3F8FBF', '#7B6BB0', '#C08457', '#4E9F6B', '#B25C6B', '#5C7A99', '#8E7B3F'];

interface DimItem {
  key: string;
  compId: string;
  a: Vec;
  b: Vec;
  wa?: Vec;
  wb?: Vec;
  text: string;
  rawValue: number;
  paramKey?: string;
  isSelected: boolean;
  locked: boolean;
}

interface EditingDim {
  compId: string;
  paramKey: string;
  sx: number;
  sy: number;
  valueText: string;
  error: string | null;
  rel?: { targetIds: string[]; axis: 'x' | 'y'; sign: 1 | -1; curVal: number };
}

type DragState =
  | { mode: 'pan'; start: Vec; last: Vec; button: number; moved: boolean }
  | {
      mode: 'move';
      start: Vec;
      startWorld: Vec;
      ids: string[];
      primaryId: string;
      origins: Record<string, { dx: number; dy: number }>;
      movingRelNodes: SnapNode[];
      targetNodes: SnapNode[];
      targetEdges: SnapEdge[];
      prevProject: ProjectState;
      moved: boolean;
    }
  | { mode: 'marquee'; start: Vec; current: Vec; additive: boolean }
  | { mode: 'draw'; pts: Vec[] }
  | { mode: 'rotate'; compId: string; center: Vec; startAngle: number; origRot: number; prevProject: ProjectState; moved: boolean }
  | {
      mode: 'resize';
      compId: string;
      corner: 'nw' | 'ne' | 'se' | 'sw';
      startWorld: Vec;
      origGeom: PolySet;
      origTransform: SectionComponent['transform'];
      origParams?: Record<string, number>;
      origW: number;
      origH: number;
      prevProject: ProjectState;
      moved: boolean;
    }
  | {
      mode: 'vertex';
      compId: string;
      vertexIndex: number;
      worldPt: Vec;
      origTransform: SectionComponent['transform'];
      targetNodes: SnapNode[];
      targetEdges: SnapEdge[];
      prevProject: ProjectState;
      moved: boolean;
    }
  | {
      mode: 'edge';
      compId: string;
      edgeIndex: number;
      shiftKey: boolean;
      origGeom: PolySet;
      origTransform: SectionComponent['transform'];
      startWorld: Vec;
      worldNormal: Vec;
      midWorld: Vec;
      prevProject: ProjectState;
      moved: boolean;
    };

function distToSegment(p: Vec, a: Vec, b: Vec): number {
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const l2 = vx * vx + vy * vy;
  if (l2 < 1e-12) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * vx + (p.y - a.y) * vy) / l2));
  return Math.hypot(p.x - (a.x + t * vx), p.y - (a.y + t * vy));
}

function extOvershoot(origin: Vec, tip: Vec, extraWorld: number): Vec {
  const L = Math.hypot(tip.x - origin.x, tip.y - origin.y);
  if (L < 1e-6) return tip;
  return { x: tip.x + ((tip.x - origin.x) / L) * extraWorld, y: tip.y + ((tip.y - origin.y) / L) * extraWorld };
}

function nearestEndpoint(seg: { a: Vec; b: Vec }, pt: Vec): Vec {
  return Math.hypot(seg.a.x - pt.x, seg.a.y - pt.y) <= Math.hypot(seg.b.x - pt.x, seg.b.y - pt.y) ? seg.a : seg.b;
}

function mapLocalToWorld(p: Vec, t: SectionComponent['transform']): Vec {
  const rad = (t.rot * Math.PI) / 180;
  const x0 = t.mirrorX ? -p.x : p.x;
  const y0 = t.mirrorY ? -p.y : p.y;
  return {
    x: x0 * Math.cos(rad) - y0 * Math.sin(rad) + t.dx,
    y: x0 * Math.sin(rad) + y0 * Math.cos(rad) + t.dy,
  };
}

function mapWorldToLocal(p: Vec, t: SectionComponent['transform']): Vec {
  const dx = p.x - t.dx;
  const dy = p.y - t.dy;
  const rad = (-t.rot * Math.PI) / 180;
  const rx = dx * Math.cos(rad) - dy * Math.sin(rad);
  const ry = dx * Math.sin(rad) + dy * Math.cos(rad);
  return { x: t.mirrorX ? -rx : rx, y: t.mirrorY ? -ry : ry };
}

export function Canvas() {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 800, h: 600 });
  const [cursor, setCursor] = useState<Vec | null>(null);
  const [probe, setProbe] = useState<{ x: number; y: number; rows: [string, string][] } | null>(null);
  const [hoverCursor, setHoverCursor] = useState<string>('default');
  const [activeCursor, setActiveCursor] = useState<string | null>(null);
  const [spaceDown, setSpaceDown] = useState(false);
  const [altDown, setAltDown] = useState(false);
  const [drawPreview, setDrawPreview] = useState<Vec[] | null>(null);
  const [marquee, setMarquee] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const [editingDim, setEditingDim] = useState<EditingDim | null>(null);
  const [editingEdge, setEditingEdge] = useState<{ compId: string; edgeIdx: number; sx: number; sy: number; valueText: string; error: string | null } | null>(null);
  const [editingCorner, setEditingCorner] = useState<{
    compId: string;
    vertexIndex: number;
    sx: number;
    sy: number;
    mode: 'fillet' | 'chamfer';
    valueText: string;
    label: string;
    error: string | null;
  } | null>(null);
  const [snapGuide, setSnapGuide] = useState<{
    pt?: Vec;
    edge?: SnapEdge;
    xLine?: number;
    yLine?: number;
    kind?: SnapTargetKind | 'align';
    label?: string;
  } | null>(null);
  const [hoverEdgeIdx, setHoverEdgeIdx] = useState<number | null>(null);
  const [ctxMenu, setCtxMenu] = useState<{ sx: number; sy: number } | null>(null);
  const [liveBadge, setLiveBadge] = useState<string | null>(null);
  const [measureMode, setMeasureMode] = useState<'auto' | 'nodes' | 'lines'>('auto');
  const [measureStart, setMeasureStart] = useState<{ kind: 'node'; pt: Vec } | { kind: 'edge'; a: Vec; b: Vec } | null>(null);
  const [measureHover, setMeasureHover] = useState<{ kind: 'node'; pt: Vec } | { kind: 'edge'; a: Vec; b: Vec } | null>(null);
  const [measureResult, setMeasureResult] = useState<
    | { kind: 'nodes'; a: Vec; b: Vec; dx: number; dy: number; absDx: number; absDy: number; length: number; angleDeg: number }
    | {
        kind: 'lines';
        e1: { a: Vec; b: Vec };
        e2: { a: Vec; b: Vec };
        parallel: boolean;
        angleDeg: number;
        p1: Vec;
        p2: Vec;
        distance: number;
        dx: number;
        dy: number;
        intersection?: Vec;
      }
    | null
  >(null);

  const drag = useRef<DragState | null>(null);

  const project = useStore((s) => s.project);
  const derived = useStore((s) => s.derived);
  const selection = useStore((s) => s.selection);
  const canvas = useStore((s) => s.canvas);
  const show = useStore((s) => s.show);
  const snapOptions = useStore((s) => s.snapOptions);
  const view = useStore((s) => s.view);
  const tool = useStore((s) => s.tool);
  const selectionMode = useStore((s) => s.selectionMode);
  const selectedCorner = useStore((s) => s.selectedCorner);
  const selectedEdges = useStore((s) => s.selectedEdges);
  const coordMode = useStore((s) => s.coordMode);
  const opNotice = useStore((s) => s.opNotice);
  const gridStep = useStore((s) => s.gridStep);
  const lineScale = useStore((s) => s.lineScale);
  const setLineScale = useStore((s) => s.setLineScale);
  const analysis = useStore((s) => s.analysis);
  const stressField = useStore((s) => s.stressField);
  const setCanvas = useStore((s) => s.setCanvas);
  const select = useStore((s) => s.select);
  const toggleSelect = useStore((s) => s.toggleSelect);
  const toggleShow = useStore((s) => s.toggleShow);
  const addComponent = useStore((s) => s.addComponent);
  const updateComponent = useStore((s) => s.updateComponent);
  const updateComponentParams = useStore((s) => s.updateComponentParams);
  const duplicateComponents = useStore((s) => s.duplicateComponents);
  const mirrorComponents = useStore((s) => s.mirrorComponents);
  const removeComponents = useStore((s) => s.removeComponents);
  const pushHistory = useStore((s) => s.pushHistory);
  const setTool = useStore((s) => s.setTool);
  const setSelectionMode = useStore((s) => s.setSelectionMode);
  const setSelectedCorner = useStore((s) => s.setSelectedCorner);
  const setSelectedEdges = useStore((s) => s.setSelectedEdges);
  const applyCornerSmooth = useStore((s) => s.applyCornerSmooth);
  const setOpNotice = useStore((s) => s.setOpNotice);

  const units = project.units;
  const { scale, tx, ty } = canvas;
  const toScreen = useCallback((p: Vec) => ({ x: tx + p.x * scale, y: ty - p.y * scale }), [tx, ty, scale]);
  const toWorld = useCallback((sx: number, sy: number) => ({ x: (sx - tx) / scale, y: (ty - sy) / scale }), [tx, ty, scale]);
  const viewBounds = useMemo(() => {
    const w0 = toWorld(0, 0);
    const w1 = toWorld(size.w, size.h);
    return { xmin: Math.min(w0.x, w1.x), xmax: Math.max(w0.x, w1.x), ymin: Math.min(w0.y, w1.y), ymax: Math.max(w0.y, w1.y) };
  }, [toWorld, size.w, size.h]);
  const ptInView = useCallback(
    (p: Vec, b = viewBounds) => size.w <= 0 || size.h <= 0 || (p.x >= b.xmin && p.x <= b.xmax && p.y >= b.ymin && p.y <= b.ymax),
    [viewBounds, size.w, size.h],
  );
  const visGridStep = useMemo(() => visibleGridStep(gridStep, scale), [gridStep, scale]);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.code === 'Space') {
        e.preventDefault();
        setSpaceDown(true);
      } else if (e.key === 'Alt') {
        e.preventDefault();
        setAltDown(true);
      } else if (e.key === 'Escape') {
        setEditingDim(null);
        setEditingEdge(null);
        setEditingCorner(null);
        setCtxMenu(null);
        if (measureStart || measureResult) {
          setMeasureStart(null);
          setMeasureResult(null);
          setMeasureHover(null);
        } else if (tool !== 'select') {
          setTool('select');
        }
      } else if (!e.ctrlKey && !e.metaKey && !e.altKey) {
        const k = e.key.toLowerCase();
        if (k === 'v') setTool('select');
        else if (k === 'd') setTool('draw');
        else if (k === 'm') setTool('measure');
        else if (k === 'h') setTool('pan');
        else if (k === '1') setSelectionMode('object');
        else if (k === '2') setSelectionMode('vertex');
        else if (k === '3') setSelectionMode('edge');
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpaceDown(false);
      else if (e.key === 'Alt') setAltDown(false);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [tool, setTool, setSelectionMode]);

  useEffect(() => {
    if (!opNotice) return;
    const t = setTimeout(() => setOpNotice(null), 4000);
    return () => clearTimeout(t);
  }, [opNotice, setOpNotice]);

  // fit to the current geometry when it first appears or when the user asks
  const fit = useCallback(() => {
    const bb = derived.world.length ? bboxOf(derived.world) : { xmin: -150, ymin: -150, xmax: 150, ymax: 150, w: 300, h: 300 };
    const pad = 70;
    const sx = (size.w - pad * 2) / Math.max(bb.w, 1);
    const sy = (size.h - pad * 2) / Math.max(bb.h, 1);
    const s = Math.min(sx, sy);
    setCanvas({ scale: s, tx: size.w / 2 - ((bb.xmin + bb.xmax) / 2) * s, ty: size.h / 2 + ((bb.ymin + bb.ymax) / 2) * s });
  }, [derived.world, size.w, size.h, setCanvas]);

  useEffect(() => {
    if (derived.world.length) fit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [derived.world.length === 0]);

  useEffect(() => {
    const handler = () => fit();
    window.addEventListener('sw:fit', handler);
    return () => window.removeEventListener('sw:fit', handler);
  }, [fit]);

  // ------------------------------------------------------------ canvas layer
  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv) return;
    const dpr = window.devicePixelRatio || 1;
    cv.width = size.w * dpr;
    cv.height = size.h * dpr;
    cv.style.width = `${size.w}px`;
    cv.style.height = `${size.h}px`;
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size.w, size.h);
    ctx.fillStyle = '#FBFCFE';
    ctx.fillRect(0, 0, size.w, size.h);

    const step = visGridStep;
    const w0 = toWorld(0, 0);
    const w1 = toWorld(size.w, size.h);
    if (show.grid) {
      ctx.lineWidth = 1;
      const startX = Math.floor(w0.x / step) * step;
      const startY = Math.floor(w1.y / step) * step;
      ctx.strokeStyle = '#E7EDF5';
      ctx.beginPath();
      for (let x = startX; x <= w1.x; x += step) {
        const s = toScreen({ x, y: 0 }).x;
        ctx.moveTo(Math.round(s) + 0.5, 0);
        ctx.lineTo(Math.round(s) + 0.5, size.h);
      }
      for (let y = startY; y <= w0.y; y += step) {
        const s = toScreen({ x: 0, y }).y;
        ctx.moveTo(0, Math.round(s) + 0.5);
        ctx.lineTo(size.w, Math.round(s) + 0.5);
      }
      ctx.stroke();

      ctx.strokeStyle = '#D6E0EC';
      ctx.beginPath();
      for (let x = startX; x <= w1.x; x += step) {
        if (Math.abs(Math.round(x / (step * 5)) - x / (step * 5)) > 1e-6) continue;
        const s = toScreen({ x, y: 0 }).x;
        ctx.moveTo(Math.round(s) + 0.5, 0);
        ctx.lineTo(Math.round(s) + 0.5, size.h);
      }
      for (let y = startY; y <= w0.y; y += step) {
        if (Math.abs(Math.round(y / (step * 5)) - y / (step * 5)) > 1e-6) continue;
        const s = toScreen({ x: 0, y }).y;
        ctx.moveTo(0, Math.round(s) + 0.5);
        ctx.lineTo(size.w, Math.round(s) + 0.5);
      }
      ctx.stroke();
    }

    const o = toScreen({ x: 0, y: 0 });
    ctx.strokeStyle = '#9FB3C8';
    ctx.lineWidth = 1.2 * Math.max(0.6, Math.min(1.8, lineScale));
    ctx.beginPath();
    ctx.moveTo(0, Math.round(o.y) + 0.5);
    ctx.lineTo(size.w, Math.round(o.y) + 0.5);
    ctx.moveTo(Math.round(o.x) + 0.5, 0);
    ctx.lineTo(Math.round(o.x) + 0.5, size.h);
    ctx.stroke();

    if (analysis && (view === 'mesh' || view === 'stress')) {
      const { mesh } = analysis;
      let values: Float64Array | null = null;
      if (view === 'stress') {
        values = stressFieldValues(analysis.stress, stressField);
      }
      let vmin = 0;
      let vmax = 1;
      if (values) {
        vmin = Infinity;
        vmax = -Infinity;
        for (let i = 0; i < values.length; i++) {
          if (values[i] < vmin) vmin = values[i];
          if (values[i] > vmax) vmax = values[i];
        }
        if (!Number.isFinite(vmin)) {
          vmin = 0;
          vmax = 1;
        }
        if (vmax - vmin < 1e-9) vmax = vmin + 1;
      }
      paintMeshElements(ctx, mesh, toScreen, values, vmin, vmax, 0.45, project.reportOptions?.showMeshOnPlots ?? true);
    }

    // rulers
    ctx.fillStyle = '#F1F5F9';
    ctx.fillRect(0, 0, size.w, 18);
    ctx.fillRect(0, 0, 18, size.h);
    ctx.strokeStyle = '#CBD5E1';
    ctx.beginPath();
    ctx.moveTo(0, 18.5);
    ctx.lineTo(size.w, 18.5);
    ctx.moveTo(18.5, 0);
    ctx.lineTo(18.5, size.h);
    ctx.stroke();
    ctx.fillStyle = '#64748B';
    ctx.font = '9px ui-monospace, monospace';
    const rStep = step * (step * scale < 45 ? 5 : 1);
    for (let x = Math.floor(w0.x / rStep) * rStep; x <= w1.x; x += rStep) {
      const s = toScreen({ x, y: 0 }).x;
      if (s < 18) continue;
      ctx.beginPath();
      ctx.moveTo(Math.round(s) + 0.5, 12);
      ctx.lineTo(Math.round(s) + 0.5, 18);
      ctx.stroke();
      ctx.fillText(fmt(len(x, units), 0), s + 2, 10);
    }
    for (let y = Math.floor(w1.y / rStep) * rStep; y <= w0.y; y += rStep) {
      const s = toScreen({ x: 0, y }).y;
      if (s < 18) continue;
      ctx.beginPath();
      ctx.moveTo(12, Math.round(s) + 0.5);
      ctx.lineTo(18, Math.round(s) + 0.5);
      ctx.stroke();
      ctx.save();
      ctx.translate(9, s + 2);
      ctx.rotate(-Math.PI / 2);
      ctx.fillText(fmt(len(y, units), 0), 0, 0);
      ctx.restore();
    }
  }, [size, canvas, show.grid, gridStep, visGridStep, lineScale, analysis, view, stressField, derived, units, toScreen, toWorld]);

  // ------------------------------------------------------------ interactions
  const onWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const rect = wrapRef.current!.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const w = toWorld(mx, my);
    const factor = Math.exp(-e.deltaY * 0.0015);
    const ns = Math.max(0.02, Math.min(400, scale * factor));
    setCanvas({ scale: ns, tx: mx - w.x * ns, ty: my + w.y * ns });
  };

  const hitTest = useCallback(
    (world: Vec): { id: string; locked: boolean } | null => {
      const tol = 7 / scale;
      for (let i = project.components.length - 1; i >= 0; i--) {
        const c = project.components[i];
        if (!c.visible) continue;
        const geo = applyTransform(c.geometry, c.transform);
        if (pointInPolySet(world, geo) || distToBoundary(world, geo) <= tol) return { id: c.id, locked: c.locked };
      }
      return null;
    },
    [project.components, scale],
  );

  const selComps = useMemo(() => project.components.filter((c) => selection.includes(c.id)), [project.components, selection]);
  const single = selComps.length === 1 ? selComps[0] : null;

  const multiBBox = useMemo(() => {
    if (selComps.length < 2) return null;
    const vis = selComps.filter((c) => c.visible);
    if (vis.length < 2) return null;
    const all: PolySet = [];
    for (const c of vis) all.push(...applyTransform(c.geometry, c.transform));
    return all.length ? bboxOf(all) : null;
  }, [selComps]);

  // Selection handles geometry (for single unlocked visible component)
  const handles = useMemo(() => {
    if (!single || !single.visible || single.locked || tool !== 'select') return null;
    const bb = bboxOf(single.geometry);
    if (bb.w <= 0 || bb.h <= 0) return null;
    const t = single.transform;
    const nw = mapLocalToWorld({ x: bb.xmin, y: bb.ymax }, t);
    const ne = mapLocalToWorld({ x: bb.xmax, y: bb.ymax }, t);
    const se = mapLocalToWorld({ x: bb.xmax, y: bb.ymin }, t);
    const sw = mapLocalToWorld({ x: bb.xmin, y: bb.ymin }, t);
    const topMid = mapLocalToWorld({ x: (bb.xmin + bb.xmax) / 2, y: bb.ymax }, t);
    const topNorm = mapLocalToWorld({ x: (bb.xmin + bb.xmax) / 2, y: bb.ymax + 24 / scale }, t);
    const center = mapLocalToWorld({ x: (bb.xmin + bb.xmax) / 2, y: (bb.ymin + bb.ymax) / 2 }, t);
    return { bb, corners: { nw, ne, se, sw }, topMid, rotHandle: topNorm, center };
  }, [single, tool, scale]);

  const customVertices = useMemo(() => {
    if (!single || !single.visible || single.locked || tool !== 'select') return [];
    if (selectionMode !== 'vertex' && single.source.kind !== 'custom') return [];
    const ring = single.geometry[0]?.[0];
    const limit = selectionMode === 'vertex' ? 80 : 20;
    if (!ring || ring.length < 3 || ring.length > limit) return [];
    return ring.map((p, index) => ({ index, local: p, world: mapLocalToWorld(p, single.transform) }));
  }, [single, tool, selectionMode]);

  const editableEdges = useMemo(() => {
    if (!single || !single.visible || single.locked || tool !== 'select' || selectionMode !== 'edge') return [];
    const ring = single.geometry[0]?.[0];
    if (!ring || ring.length < 3 || ring.length > 80) return [];
    return ring.map((p0, index) => {
      const p1 = ring[(index + 1) % ring.length];
      const aWorld = mapLocalToWorld(p0, single.transform);
      const bWorld = mapLocalToWorld(p1, single.transform);
      const length = Math.hypot(bWorld.x - aWorld.x, bWorld.y - aWorld.y);
      const midWorld = { x: (aWorld.x + bWorld.x) / 2, y: (aWorld.y + bWorld.y) / 2 };
      // Outward normal matching moveRingEdge (in rotated/mirrored world coordinates)
      const nxL = length > 1e-6 ? (p1.y - p0.y) / vdist(p0, p1) : 0;
      const nyL = length > 1e-6 ? -(p1.x - p0.x) / vdist(p0, p1) : 0;
      const tipW = mapLocalToWorld({ x: (p0.x + p1.x) / 2 + nxL, y: (p0.y + p1.y) / 2 + nyL }, single.transform);
      const rawNx = tipW.x - midWorld.x;
      const rawNy = tipW.y - midWorld.y;
      const nL = Math.hypot(rawNx, rawNy) || 1;
      return { index, aWorld, bWorld, midWorld, normalWorld: { x: rawNx / nL, y: rawNy / nL }, length };
    });
  }, [single, tool, selectionMode]);

  const sceneSnap = useMemo(() => {
    if (!show.snap) return { nodes: [] as SnapNode[], edges: [] as SnapEdge[] };
    const polys = project.components.filter((c) => c.visible).map((c) => applyTransform(c.geometry, c.transform));
    const raw = extractSnapData(
      polys,
      { endpoints: snapOptions.endpoints, midpoints: snapOptions.midpoints, centroid: snapOptions.centroid },
      256,
    );
    const nodes: SnapNode[] = raw.nodes.filter((n) => ptInView(n.pt));
    if ((snapOptions.centroid || snapOptions.endpoints) && ptInView({ x: 0, y: 0 })) {
      nodes.unshift({ pt: { x: 0, y: 0 }, kind: 'origin' });
    }
    if (snapOptions.centroid && derived?.props && Number.isFinite(derived.props.cx) && Number.isFinite(derived.props.cy)) {
      const sc = { x: derived.props.cx, y: derived.props.cy };
      if (ptInView(sc)) nodes.push({ pt: sc, kind: 'centroid' });
    }
    const edges =
      snapOptions.edges && size.w > 0 && size.h > 0
        ? raw.edges.filter((ed) => segmentInRect(ed.a, ed.b, viewBounds))
        : snapOptions.edges
          ? raw.edges
          : [];
    return { nodes, edges };
  }, [show.snap, project.components, snapOptions, derived?.props, ptInView, viewBounds, size.w, size.h]);

  const measureSnapData = useMemo(() => {
    type MeasureNode = { pt: Vec; kind: 'origin' | 'centroid' | 'midpoint' | 'endpoint' };
    if (tool !== 'measure') return { nodes: [] as MeasureNode[], edges: [] as { a: Vec; b: Vec }[] };
    const useEndpoints = !show.snap || snapOptions.endpoints;
    const useMidpoints = show.snap && snapOptions.midpoints;
    const useCentroid = show.snap && snapOptions.centroid;
    const nodeMap = new Map<string, MeasureNode>();
    const addNode = (pt: Vec, kind: MeasureNode['kind']) => {
      if (!ptInView(pt)) return;
      const key = `${Math.round(pt.x * 1e4)},${Math.round(pt.y * 1e4)}`;
      if (!nodeMap.has(key)) nodeMap.set(key, { pt, kind });
    };
    if (useCentroid || useEndpoints) addNode({ x: 0, y: 0 }, 'origin');
    if (useCentroid && derived?.props && Number.isFinite(derived.props.cx) && Number.isFinite(derived.props.cy)) {
      addNode({ x: derived.props.cx, y: derived.props.cy }, 'centroid');
    }
    const edges: { a: Vec; b: Vec }[] = [];
    const inRect = (a: Vec, b: Vec) => size.w <= 0 || size.h <= 0 || segmentInRect(a, b, viewBounds);
    for (const c of project.components) {
      if (!c.visible) continue;
      const world = applyTransform(c.geometry, c.transform);
      if (useCentroid) {
        const cen = polySetCentroid(world);
        if (cen) addNode(cen, 'centroid');
      }
      for (const reg of world) {
        for (const ring of reg) {
          for (let i = 0; i < ring.length; i++) {
            const p = ring[i];
            const q = ring[(i + 1) % ring.length];
            if (useEndpoints) addNode(p, 'endpoint');
            if (useMidpoints && vdist(p, q) > 1e-6) {
              addNode({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 }, 'midpoint');
            }
            if (vdist(p, q) > 1e-6 && inRect(p, q)) edges.push({ a: p, b: q });
          }
        }
      }
    }
    return { nodes: [...nodeMap.values()], edges };
  }, [tool, project.components, show.snap, snapOptions, derived?.props, ptInView, viewBounds, size.w, size.h]);

  const pickMeasureTarget = useCallback(
    (world: Vec, allowNode: boolean, allowEdge: boolean, freeFallback = false): { kind: 'node'; pt: Vec } | { kind: 'edge'; a: Vec; b: Vec } | null => {
      if (allowNode) {
        let bestPt: Vec | null = null;
        let bestD = 9 / scale;
        for (const n of measureSnapData.nodes) {
          const d = Math.hypot(n.pt.x - world.x, n.pt.y - world.y);
          if (d <= bestD) {
            bestD = d;
            bestPt = n.pt;
          }
        }
        if (bestPt) return { kind: 'node', pt: bestPt };
      }
      if (allowEdge) {
        let bestEdge: { a: Vec; b: Vec } | null = null;
        let bestD = 8 / scale;
        for (const ed of measureSnapData.edges) {
          const d = distToSegment(world, ed.a, ed.b);
          if (d <= bestD) {
            bestD = d;
            bestEdge = ed;
          }
        }
        if (bestEdge) return { kind: 'edge', a: bestEdge.a, b: bestEdge.b };
      }
      if (allowNode && show.snap) {
        const hit = snapPointAuto(world, {
          nodes: [],
          edges: !allowEdge && snapOptions.edges ? measureSnapData.edges : [],
          tol: 9 / scale,
          allowEdges: !allowEdge && snapOptions.edges,
          gridStep: snapOptions.grid ? visGridStep : undefined,
        });
        if (hit) return { kind: 'node', pt: hit.pt };
      }
      if (freeFallback && allowNode) {
        const pt =
          show.snap && snapOptions.grid && visGridStep > 0
            ? { x: Math.round(world.x / visGridStep) * visGridStep, y: Math.round(world.y / visGridStep) * visGridStep }
            : world;
        return { kind: 'node', pt };
      }
      return null;
    },
    [measureSnapData, scale, show.snap, snapOptions.edges, snapOptions.grid, visGridStep],
  );

  const startMoveDrag = (sx: number, sy: number, world: Vec, ids: string[], primaryId: string) => {
    const origins: Record<string, { dx: number; dy: number }> = {};
    const movingPolys: PolySet[] = [];
    const otherPolys: PolySet[] = [];
    for (const c of project.components) {
      if (!c.visible) continue;
      if (ids.includes(c.id)) {
        if (!c.locked) {
          origins[c.id] = { dx: c.transform.dx, dy: c.transform.dy };
          movingPolys.push(applyTransform(c.geometry, c.transform));
        }
      } else {
        otherPolys.push(applyTransform(c.geometry, c.transform));
      }
    }
    const anchorOpts = {
      endpoints: snapOptions.endpoints,
      midpoints: snapOptions.midpoints,
      centroid: snapOptions.centroid,
    };
    const pOrig = origins[primaryId];
    const movingData = extractSnapData(movingPolys, anchorOpts, 256);
    if (snapOptions.centroid && movingPolys.length > 1) {
      const comboCen = polySetCentroid(unionSets(movingPolys));
      if (comboCen) movingData.nodes.push({ pt: comboCen, kind: 'centroid' });
    }
    const movingRelNodes: SnapNode[] = movingData.nodes.map((n) => ({
      kind: n.kind,
      pt: { x: n.pt.x - (pOrig?.dx ?? 0), y: n.pt.y - (pOrig?.dy ?? 0) },
    }));
    const otherData = extractSnapData(otherPolys, anchorOpts, 256);
    if (snapOptions.centroid || snapOptions.endpoints) {
      otherData.nodes.unshift({ pt: { x: 0, y: 0 }, kind: 'origin' });
    }
    const targetNodes = otherData.nodes.filter((n) => ptInView(n.pt));
    const targetEdges = size.w > 0 && size.h > 0 ? otherData.edges.filter((ed) => segmentInRect(ed.a, ed.b, viewBounds)) : otherData.edges;
    drag.current = {
      mode: 'move',
      start: { x: sx, y: sy },
      startWorld: world,
      ids: Object.keys(origins),
      primaryId,
      origins,
      movingRelNodes,
      targetNodes,
      targetEdges,
      prevProject: project,
      moved: false,
    };
    setActiveCursor('grabbing');
  };

  const onPointerDown = (e: React.PointerEvent) => {
    const rect = wrapRef.current!.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const world = toWorld(sx, sy);

    if (e.button === 0) {
      setCtxMenu(null);
      setEditingCorner(null);
    }

    if (e.button === 1 || e.button === 2 || e.altKey || spaceDown || tool === 'pan') {
      drag.current = { mode: 'pan', start: { x: sx, y: sy }, last: { x: sx, y: sy }, button: e.button, moved: false };
      if (e.button !== 2) setActiveCursor('grabbing');
      (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
      return;
    }

    if (tool === 'draw') {
      const hit =
        show.snap && !e.altKey
          ? snapPointAuto(world, {
              nodes: sceneSnap.nodes,
              edges: snapOptions.edges ? sceneSnap.edges : [],
              tol: Math.max(0.1, 12 / scale),
              allowEdges: snapOptions.edges,
              gridStep: snapOptions.grid ? visGridStep : undefined,
            })
          : null;
      const startPt = hit ? hit.pt : world;
      drag.current = { mode: 'draw', pts: [startPt] };
      setDrawPreview([startPt]);
      setActiveCursor(DRAW_CURSOR);
      (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
      return;
    }

    if (tool === 'measure') {
      const allowNode = measureMode === 'nodes' || (measureMode === 'auto' && measureStart?.kind !== 'edge');
      const allowEdge = measureMode === 'lines' || (measureMode === 'auto' && measureStart?.kind !== 'node');
      if (!measureStart) {
        const target = pickMeasureTarget(world, allowNode, allowEdge, measureMode === 'nodes');
        if (target) {
          setMeasureResult(null);
          setMeasureStart(target);
        } else if (measureMode === 'lines') {
          setOpNotice({ tone: 'warn', text: 'Click a line/edge on the section to measure distance or angle to another line.' });
        }
      } else if (measureStart.kind === 'node') {
        const target = pickMeasureTarget(world, true, false, true);
        if (target && target.kind === 'node') {
          const m = measurePoints(measureStart.pt, target.pt);
          setMeasureResult({ kind: 'nodes', a: measureStart.pt, b: target.pt, ...m });
          setMeasureStart(null);
        }
      } else {
        const target = pickMeasureTarget(world, false, true, false);
        if (!target || target.kind !== 'edge') {
          setOpNotice({ tone: 'warn', text: 'Click a second line/edge to measure distance and angle.' });
          return;
        }
        const res = measureEdges(measureStart.a, measureStart.b, target.a, target.b);
        setMeasureResult({
          kind: 'lines',
          e1: { a: measureStart.a, b: measureStart.b },
          e2: { a: target.a, b: target.b },
          ...res,
        });
        setMeasureStart(null);
      }
      return;
    }

    if (view === 'stress' && analysis) {
      const f = analysis.stress;
      const m = analysis.mesh;
      let best = -1;
      let bd = Infinity;
      for (let i = 0; i < m.nodes.length; i++) {
        const d = (m.nodes[i].x - world.x) ** 2 + (m.nodes[i].y - world.y) ** 2;
        if (d < bd) {
          bd = d;
          best = i;
        }
      }
      if (best >= 0) {
        setProbe({
          x: m.nodes[best].x,
          y: m.nodes[best].y,
          rows: [
            ['σ eff (normal)', `${f.sigmaNormal[best].toFixed(2)} MPa`],
            ['σ axial (N/A)', `${f.sigmaAxial[best].toFixed(2)} MPa`],
            ['σ bend X (Mx)', `${f.sigmaBendX[best].toFixed(2)} MPa`],
            ['σ bend Y (My)', `${f.sigmaBendY[best].toFixed(2)} MPa`],
            ['τ shear X (Vx)', `${f.tauVx[best].toFixed(2)} MPa`],
            ['τ shear Y (Vy)', `${f.tauVy[best].toFixed(2)} MPa`],
            ['τ torsion', `${f.tauTorsion[best].toFixed(2)} MPa`],
            ['τ eff (total)', `${f.tauTotal[best].toFixed(2)} MPa`],
            ['σ von Mises', `${f.sigmaVm[best].toFixed(2)} MPa`],
          ],
        });
      }
    }

    // Check rotation & resize handles on single selected component first
    if (handles && single) {
      const rScreen = toScreen(handles.rotHandle);
      if (Math.hypot(sx - rScreen.x, sy - rScreen.y) <= 10) {
        const cScreen = toScreen(handles.center);
        const startAngle = Math.atan2(-(sy - cScreen.y), sx - cScreen.x);
        drag.current = {
          mode: 'rotate',
          compId: single.id,
          center: handles.center,
          startAngle,
          origRot: single.transform.rot,
          prevProject: project,
          moved: false,
        };
        setActiveCursor('grabbing');
        (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
        return;
      }
      for (const corner of ['nw', 'ne', 'se', 'sw'] as const) {
        const cs = toScreen(handles.corners[corner]);
        if (Math.hypot(sx - cs.x, sy - cs.y) <= 9) {
          drag.current = {
            mode: 'resize',
            compId: single.id,
            corner,
            startWorld: world,
            origGeom: single.geometry,
            origTransform: { ...single.transform },
            origParams: single.source.kind === 'template' ? { ...single.source.params } : undefined,
            origW: handles.bb.w,
            origH: handles.bb.h,
            prevProject: project,
            moved: false,
          };
          setActiveCursor(corner === 'nw' || corner === 'se' ? 'nwse-resize' : 'nesw-resize');
          (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
          return;
        }
      }
      // Check editable edges in Edge selection mode
      if (selectionMode === 'edge') {
        for (const ed of editableEdges) {
          if (distToSegment(world, ed.aWorld, ed.bWorld) <= 8 / scale) {
            drag.current = {
              mode: 'edge',
              compId: single.id,
              edgeIndex: ed.index,
              shiftKey: e.shiftKey,
              origGeom: single.geometry,
              origTransform: { ...single.transform },
              startWorld: world,
              worldNormal: ed.normalWorld,
              midWorld: ed.midWorld,
              prevProject: project,
              moved: false,
            };
            setActiveCursor('grabbing');
            (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
            return;
          }
        }
      }
      // Check draggable vertices on polygon before moving whole shape
      for (const vtx of customVertices) {
        const vs = toScreen(vtx.world);
        if (Math.hypot(sx - vs.x, sy - vs.y) <= 8) {
          const otherPolys = project.components
            .filter((c) => c.visible && c.id !== single.id)
            .map((c) => applyTransform(c.geometry, c.transform));
          const anchorOpts = {
            endpoints: snapOptions.endpoints,
            midpoints: snapOptions.midpoints,
            centroid: snapOptions.centroid,
          };
          const otherData = extractSnapData(otherPolys, anchorOpts, 256);
          if (snapOptions.centroid || snapOptions.endpoints) otherData.nodes.unshift({ pt: { x: 0, y: 0 }, kind: 'origin' });
          if (snapOptions.centroid) {
            const singleCen = polySetCentroid(applyTransform(single.geometry, single.transform));
            if (singleCen) otherData.nodes.push({ pt: singleCen, kind: 'centroid' });
          }
          drag.current = {
            mode: 'vertex',
            compId: single.id,
            vertexIndex: vtx.index,
            worldPt: vtx.world,
            origTransform: { ...single.transform },
            targetNodes: otherData.nodes.filter((n) => ptInView(n.pt)),
            targetEdges: size.w > 0 && size.h > 0 ? otherData.edges.filter((ed) => segmentInRect(ed.a, ed.b, viewBounds)) : otherData.edges,
            prevProject: project,
            moved: false,
          };
          setActiveCursor('grabbing');
          (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
          return;
        }
      }
      // Center move grip makes thin/hollow shapes effortless to move
      const ms = toScreen(handles.center);
      if (Math.hypot(sx - ms.x, sy - ms.y) <= 10) {
        startMoveDrag(sx, sy, world, [single.id], single.id);
        (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
        return;
      }
    }

    const hit = hitTest(world);
    const additive = e.shiftKey || e.ctrlKey || e.metaKey;
    if (hit) {
      const hitComp = project.components.find((x) => x.id === hit.id);
      const groupMemberIds =
        hitComp?.groupId && !(selection.length === 1 && selection[0] === hit.id)
          ? project.components.filter((x) => x.visible && x.groupId === hitComp.groupId).map((x) => x.id)
          : [hit.id];
      let nextSelection: string[];
      if (additive) {
        const allIn = groupMemberIds.every((id) => selection.includes(id));
        nextSelection = allIn
          ? selection.filter((id) => !groupMemberIds.includes(id))
          : [...selection, ...groupMemberIds.filter((id) => !selection.includes(id))];
        select(nextSelection);
      } else if (!groupMemberIds.every((id) => selection.includes(id))) {
        select(groupMemberIds);
        nextSelection = groupMemberIds;
      } else {
        nextSelection = selection;
      }
      if (!hit.locked && nextSelection.includes(hit.id)) {
        startMoveDrag(sx, sy, world, nextSelection, hit.id);
      }
    } else {
      if (!additive) select([]);
      drag.current = { mode: 'marquee', start: { x: sx, y: sy }, current: { x: sx, y: sy }, additive };
      setActiveCursor('crosshair');
    }
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const rect = wrapRef.current!.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const world = toWorld(sx, sy);
    setCursor(world);
    const d = drag.current;

    if (!d) {
      // Update hover cursor dynamically
      let nextCur = 'default';
      if (spaceDown || altDown || tool === 'pan') nextCur = 'grab';
      else if (tool === 'draw') nextCur = DRAW_CURSOR;
      else if (tool === 'measure') {
        nextCur = 'crosshair';
        const allowNode = measureMode === 'nodes' || (measureMode === 'auto' && measureStart?.kind !== 'edge');
        const allowEdge = measureMode === 'lines' || (measureMode === 'auto' && measureStart?.kind !== 'node');
        setMeasureHover(pickMeasureTarget(world, allowNode, allowEdge, false));
      } else {
        let onHandle = false;
        if (handles) {
          const rs = toScreen(handles.rotHandle);
          if (Math.hypot(sx - rs.x, sy - rs.y) <= 10) {
            nextCur = 'grab';
            onHandle = true;
          } else {
            for (const corner of ['nw', 'ne', 'se', 'sw'] as const) {
              const cs = toScreen(handles.corners[corner]);
              if (Math.hypot(sx - cs.x, sy - cs.y) <= 9) {
                nextCur = corner === 'nw' || corner === 'se' ? 'nwse-resize' : 'nesw-resize';
                onHandle = true;
                break;
              }
            }
            if (!onHandle && selectionMode === 'edge') {
              let foundEdge: number | null = null;
              for (const ed of editableEdges) {
                if (distToSegment(world, ed.aWorld, ed.bWorld) <= 8 / scale) {
                  foundEdge = ed.index;
                  nextCur = 'pointer';
                  onHandle = true;
                  break;
                }
              }
              if (foundEdge !== hoverEdgeIdx) setHoverEdgeIdx(foundEdge);
            } else if (hoverEdgeIdx !== null) {
              setHoverEdgeIdx(null);
            }
            if (!onHandle) {
              for (const vtx of customVertices) {
                const vs = toScreen(vtx.world);
                if (Math.hypot(sx - vs.x, sy - vs.y) <= 8) {
                  nextCur = 'grab';
                  onHandle = true;
                  break;
                }
              }
            }
            if (!onHandle) {
              const ms = toScreen(handles.center);
              if (Math.hypot(sx - ms.x, sy - ms.y) <= 10) {
                nextCur = 'move';
                onHandle = true;
              }
            }
          }
        }
        if (!onHandle) {
          const hit = hitTest(world);
          if (hit) nextCur = hit.locked ? 'not-allowed' : selection.includes(hit.id) ? 'move' : 'pointer';
          else if (view === 'stress') nextCur = 'crosshair';
        }
      }
      if (nextCur !== hoverCursor) setHoverCursor(nextCur);
      if (show.snap && !e.altKey && !spaceDown && tool !== 'pan' && tool !== 'measure') {
        const hit = snapPointAuto(world, {
          nodes: sceneSnap.nodes,
          edges: snapOptions.edges ? sceneSnap.edges : [],
          tol: Math.max(0.1, 12 / scale),
          allowEdges: snapOptions.edges,
          gridStep: snapOptions.grid ? visGridStep : undefined,
        });
        setSnapGuide(hit ? { pt: hit.pt, edge: hit.edge, kind: hit.kind, label: `Snap: ${hit.label}` } : null);
      } else {
        setSnapGuide(null);
      }
      return;
    }

    if (d.mode === 'pan') {
      const dxs = sx - d.last.x;
      const dys = sy - d.last.y;
      if (Math.hypot(sx - d.start.x, sy - d.start.y) > 4) d.moved = true;
      if (d.button !== 2 || d.moved) {
        if (d.button === 2) setActiveCursor('grabbing');
        d.last = { x: sx, y: sy };
        setCanvas({ tx: tx + dxs, ty: ty + dys });
      }
      return;
    }

    if (d.mode === 'draw') {
      const hit =
        show.snap && !e.altKey
          ? snapPointAuto(world, {
              nodes: sceneSnap.nodes,
              edges: snapOptions.edges ? sceneSnap.edges : [],
              tol: Math.max(0.1, 12 / scale),
              allowEdges: snapOptions.edges,
              gridStep: snapOptions.grid ? visGridStep : undefined,
            })
          : null;
      setSnapGuide(hit ? { pt: hit.pt, edge: hit.edge, kind: hit.kind, label: `Snap: ${hit.label}` } : null);
      const drawPt = hit ? hit.pt : world;
      const last = d.pts[d.pts.length - 1];
      const lastS = toScreen(last);
      if (Math.hypot(sx - lastS.x, sy - lastS.y) >= 3) {
        d.pts.push(drawPt);
        setDrawPreview([...d.pts]);
        const bb = bboxOf([[d.pts]]);
        setLiveBadge(`${fmt(len(bb.w, units), 1)} × ${fmt(len(bb.h, units), 1)} ${UNIT_LABEL[units]}`);
      }
      return;
    }

    if (d.mode === 'marquee') {
      d.current = { x: sx, y: sy };
      setMarquee({
        x0: Math.min(d.start.x, sx),
        y0: Math.min(d.start.y, sy),
        x1: Math.max(d.start.x, sx),
        y1: Math.max(d.start.y, sy),
      });
      return;
    }

    if (d.mode === 'move') {
      const rawDx = (sx - d.start.x) / scale;
      const rawDy = -(sy - d.start.y) / scale;
      const primaryOrig = d.origins[d.primaryId];
      if (!primaryOrig) return;
      let effDx = rawDx;
      let effDy = rawDy;
      let geoSnapLabel = '';
      if (show.snap && !e.altKey) {
        const tol = Math.max(0.1, 12 / scale);
        const movingNow: SnapNode[] = d.movingRelNodes
          .map((n) => ({
            kind: n.kind,
            pt: { x: n.pt.x + primaryOrig.dx + rawDx, y: n.pt.y + primaryOrig.dy + rawDy },
          }))
          .filter((n) => ptInView(n.pt));
        const gSnap = snapMoveAuto({
          movingNodes: movingNow,
          targetNodes: d.targetNodes,
          targetEdges: d.targetEdges,
          tol,
          allowEdges: snapOptions.edges,
          allowAlign: snapOptions.align,
          gridStep: snapOptions.grid ? visGridStep : undefined,
          forceGridStep: visGridStep * scale <= 36,
          gridRef: { x: primaryOrig.dx + rawDx, y: primaryOrig.dy + rawDy },
        });
        if (gSnap) {
          effDx += gSnap.dx;
          effDy += gSnap.dy;
          geoSnapLabel = ` · ${gSnap.label}`;
          setSnapGuide({ pt: gSnap.pt, edge: gSnap.edge, xLine: gSnap.xLine, yLine: gSnap.yLine, kind: gSnap.kind, label: gSnap.label });
          if (gSnap.xLine !== undefined && gSnap.yLine === undefined && snapOptions.grid && visGridStep > 0 && visGridStep * scale <= 36) {
            effDy = Math.round((primaryOrig.dy + rawDy) / visGridStep) * visGridStep - primaryOrig.dy;
          } else if (gSnap.yLine !== undefined && gSnap.xLine === undefined && snapOptions.grid && visGridStep > 0 && visGridStep * scale <= 36) {
            effDx = Math.round((primaryOrig.dx + rawDx) / visGridStep) * visGridStep - primaryOrig.dx;
          }
        } else {
          setSnapGuide(null);
        }
      } else {
        setSnapGuide(null);
      }
      if (Math.abs(effDx) > 1e-6 || Math.abs(effDy) > 1e-6) d.moved = true;
      for (const id of d.ids) {
        const orig = d.origins[id];
        const c = project.components.find((x) => x.id === id);
        if (!c || !orig || c.locked) continue;
        updateComponent(id, { transform: { ...c.transform, dx: orig.dx + effDx, dy: orig.dy + effDy } });
      }
      setLiveBadge(`ΔX ${fmt(len(effDx, units), 1)} · ΔY ${fmt(len(effDy, units), 1)} ${UNIT_LABEL[units]}${geoSnapLabel}`);
      return;
    }

    if (d.mode === 'rotate') {
      const cScreen = toScreen(d.center);
      const ang = Math.atan2(-(sy - cScreen.y), sx - cScreen.x);
      let deltaDeg = ((ang - d.startAngle) * 180) / Math.PI;
      let newRot = d.origRot + deltaDeg;
      if (e.shiftKey || (show.snap && snapOptions.grid)) newRot = Math.round(newRot / 15) * 15;
      else newRot = Math.round(newRot * 10) / 10;
      newRot = ((newRot % 360) + 360) % 360;
      const c = project.components.find((x) => x.id === d.compId);
      if (c) {
        d.moved = true;
        updateComponent(c.id, { transform: { ...c.transform, rot: newRot } });
        setLiveBadge(`rot ${newRot.toFixed(0)}°`);
      }
      return;
    }

    if (d.mode === 'resize') {
      const c = project.components.find((x) => x.id === d.compId);
      if (!c) return;
      const localStart = mapWorldToLocal(d.startWorld, d.origTransform);
      const localNow = mapWorldToLocal(world, d.origTransform);
      const dxL = localNow.x - localStart.x;
      const dyL = localNow.y - localStart.y;
      const signX = d.corner === 'ne' || d.corner === 'se' ? 1 : -1;
      const signY = d.corner === 'nw' || d.corner === 'ne' ? 1 : -1;
      const useGrid = show.snap && snapOptions.grid && !e.altKey && visGridStep > 0;
      const snap = useGrid ? visGridStep : 1;
      let targetW = Math.max(4, d.origW + signX * dxL * 2);
      let targetH = Math.max(4, d.origH + signY * dyL * 2);
      if (useGrid) {
        targetW = Math.max(snap, Math.round(targetW / snap) * snap);
        targetH = Math.max(snap, Math.round(targetH / snap) * snap);
      } else {
        targetW = Math.round(targetW * 10) / 10;
        targetH = Math.round(targetH * 10) / 10;
      }
      d.moved = true;

      if (c.source.kind === 'template' && d.origParams) {
        const tpl = templateById(c.source.template);
        const next = { ...d.origParams };
        if (c.source.template === 'square') {
          next.a = Math.max(4, Math.round(((targetW + targetH) / 2) * 10) / 10);
        } else if (c.source.template === 'shs') {
          next.a = Math.max(4, Math.round(((targetW + targetH) / 2) * 10) / 10);
        } else if (c.source.template === 'circle' || c.source.template === 'chs') {
          next.d = Math.max(4, Math.round(((targetW + targetH) / 2) * 10) / 10);
        } else if (c.source.template === 'angle_eq') {
          next.b = Math.max(4, Math.round(((targetW + targetH) / 2) * 10) / 10);
        } else if (c.source.template === 'angle_uneq') {
          next.b = targetW;
          next.a = targetH;
        } else if (c.source.template === 'double_angle') {
          next.b = Math.max(4, Math.round(((targetW - (next.gap ?? 0)) / 2) * 10) / 10);
        } else if (c.source.template === 'double_channel') {
          next.b = Math.max(4, Math.round(((targetW - (next.gap ?? 0)) / 2) * 10) / 10);
          next.h = targetH;
        } else if (c.source.template === 'bulb') {
          next.d = Math.max(1, targetW - (next.t ?? 0));
          next.A = targetH;
        } else if (c.source.template === 'rhombus') {
          next.d1 = targetW;
          next.d2 = targetH;
        } else if (c.source.template === 'parallelogram') {
          next.b = Math.max(4, targetW - Math.abs(next.skew ?? 0));
          next.h = targetH;
        } else if (c.source.template === 'box_girder') {
          const ratio = d.origParams.bBot / Math.max(d.origParams.bTop, 1);
          next.bTop = targetW;
          next.bBot = Math.max(4, Math.round(targetW * ratio * 10) / 10);
          next.h = targetH;
        } else {
          if ('b' in next) next.b = targetW;
          if ('h' in next) next.h = targetH;
        }
        if (!tpl.validate(next).length) updateComponentParams(c.id, next);
      } else {
        const sxRatio = targetW / Math.max(d.origW, 1e-6);
        const syRatio = targetH / Math.max(d.origH, 1e-6);
        updateComponent(c.id, { geometry: scalePolySet(d.origGeom, sxRatio, syRatio) });
      }
      setLiveBadge(`${fmt(len(targetW, units), 1)} × ${fmt(len(targetH, units), 1)} ${UNIT_LABEL[units]}`);
      return;
    }

    if (d.mode === 'vertex') {
      const c = project.components.find((x) => x.id === d.compId);
      if (!c) return;
      let snappedW = world;
      let snapTxt = '';
      if (show.snap && !e.altKey) {
        const hit = snapPointAuto(world, {
          nodes: d.targetNodes,
          edges: snapOptions.edges ? d.targetEdges : [],
          tol: Math.max(0.1, 12 / scale),
          allowEdges: snapOptions.edges,
          gridStep: snapOptions.grid ? visGridStep : undefined,
        });
        if (hit) {
          snappedW = hit.pt;
          setSnapGuide({ pt: hit.pt, edge: hit.edge, kind: hit.kind, label: `Snap: ${hit.label}` });
          snapTxt = ` · ${hit.label}`;
        } else if (snapOptions.grid && visGridStep > 0 && visGridStep * scale <= 36) {
          snappedW = { x: Math.round(world.x / visGridStep) * visGridStep, y: Math.round(world.y / visGridStep) * visGridStep };
          setSnapGuide({ pt: snappedW, kind: 'grid', label: 'Snap: Grid' });
          snapTxt = ' · Grid';
        } else {
          setSnapGuide(null);
        }
      } else {
        setSnapGuide(null);
      }
      const localPt = mapWorldToLocal(snappedW, d.origTransform);
      d.moved = true;
      const { geometry } = setRingVertex(c.geometry, d.vertexIndex, localPt, d.origTransform, false);
      updateComponent(c.id, { geometry });
      setLiveBadge(`V${d.vertexIndex + 1}: ${fmt(len(snappedW.x, units), 1)}, ${fmt(len(snappedW.y, units), 1)} ${UNIT_LABEL[units]}${snapTxt}`);
      return;
    }

    if (d.mode === 'edge') {
      const c = project.components.find((x) => x.id === d.compId);
      if (!c) return;
      let deltaN = (world.x - d.startWorld.x) * d.worldNormal.x + (world.y - d.startWorld.y) * d.worldNormal.y;
      if (show.snap && snapOptions.grid && !e.altKey && visGridStep > 0) deltaN = Math.round(deltaN / visGridStep) * visGridStep;
      if (Math.abs(deltaN) > 0.05) d.moved = true;
      const signX = d.origTransform.mirrorX ? -1 : 1;
      const signY = d.origTransform.mirrorY ? -1 : 1;
      const localDelta = signX * signY < 0 ? -deltaN : deltaN;
      const { geometry } = moveRingEdge(d.origGeom, d.edgeIndex, localDelta, d.origTransform, false);
      updateComponent(c.id, { geometry });
      setLiveBadge(`Edge offset ${deltaN >= 0 ? '+' : ''}${fmt(len(deltaN, units), 1)} ${UNIT_LABEL[units]}`);
    }
  };

  const onPointerUp = (e: React.PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    setActiveCursor(null);
    setLiveBadge(null);
    setSnapGuide(null);
    if (!d) return;

    if (d.mode === 'pan') {
      if (d.button === 2 && !d.moved) {
        const rect = wrapRef.current!.getBoundingClientRect();
        const sx = e.clientX - rect.left;
        const sy = e.clientY - rect.top;
        if (e.shiftKey) {
          const order: SelectionMode[] = ['object', 'vertex', 'edge'];
          const next = order[(order.indexOf(selectionMode) + 1) % order.length];
          setSelectionMode(next);
          setOpNotice({ tone: 'info', text: `Selection mode: ${next === 'object' ? 'Object' : next === 'vertex' ? 'Node / Vertex' : 'Edge / Thickness'}` });
        } else {
          setCtxMenu({ sx: Math.min(sx, Math.max(20, size.w - 190)), sy: Math.min(sy, Math.max(20, size.h - 230)) });
        }
      }
      return;
    }

    if (d.mode === 'draw') {
      setDrawPreview(null);
      const res = recognizeFreehand(d.pts, show.snap && snapOptions.grid && !e.altKey ? visGridStep : 1);
      if (res) {
        const idx = project.components.length;
        const comp: SectionComponent = {
          id: `fh-${Date.now().toString(36)}`,
          name: res.name,
          color: COLOURS[idx % COLOURS.length],
          visible: true,
          locked: false,
          materialId: project.referenceMaterialId,
          transform: { dx: res.dx, dy: res.dy, rot: res.rot, mirrorX: false, mirrorY: false },
          source:
            res.template && res.params
              ? { kind: 'template', template: res.template, params: res.params }
              : { kind: 'custom', label: res.detectedLabel, points: res.customPoints ?? [], paths: res.customPaths },
          geometry: res.geometry,
        };
        addComponent(comp);
        setOpNotice({ tone: 'info', text: `Detected: ${res.detectedLabel}` });
      }
      return;
    }

    if (d.mode === 'marquee') {
      setMarquee(null);
      const x0 = Math.min(d.start.x, d.current.x);
      const y0 = Math.min(d.start.y, d.current.y);
      const x1 = Math.max(d.start.x, d.current.x);
      const y1 = Math.max(d.start.y, d.current.y);
      if (Math.hypot(x1 - x0, y1 - y0) > 5) {
        const w0 = toWorld(x0, y1);
        const w1 = toWorld(x1, y0);
        const hits: string[] = [];
        for (const c of project.components) {
          if (!c.visible) continue;
          const bb = bboxOf(applyTransform(c.geometry, c.transform));
          const overlaps = bb.xmax >= w0.x && bb.xmin <= w1.x && bb.ymax >= w0.y && bb.ymin <= w1.y;
          if (overlaps) hits.push(c.id);
        }
        if (d.additive) {
          const merged = [...selection];
          for (const id of hits) if (!merged.includes(id)) merged.push(id);
          select(merged);
        } else {
          select(hits);
        }
      }
      return;
    }

    if (d.mode === 'vertex') {
      const c = project.components.find((x) => x.id === d.compId);
      if (c && d.moved) {
        const rec = recenterGeometryWithTransform(c.geometry, c.transform);
        const pts = rec.geometry[0]?.[0] ?? [];
        updateComponent(c.id, {
          geometry: rec.geometry,
          transform: rec.transform,
          source: c.source.kind === 'custom' ? c.source : { kind: 'custom', label: c.name, points: pts },
        });
        pushHistory(d.prevProject);
      } else if (c && !d.moved) {
        const sc = toScreen(d.worldPt);
        setSelectedCorner(d.vertexIndex);
        setSelectedEdges([]);
        setEditingEdge(null);
        setEditingCorner({
          compId: c.id,
          vertexIndex: d.vertexIndex,
          sx: sc.x,
          sy: sc.y,
          mode: 'fillet',
          valueText: String(Number(len(5, units).toPrecision(3))),
          label: `Corner V${d.vertexIndex + 1}`,
          error: null,
        });
      }
      return;
    }

    if (d.mode === 'edge') {
      const c = project.components.find((x) => x.id === d.compId);
      if (c && d.moved) {
        const rec = recenterGeometryWithTransform(c.geometry, c.transform);
        const pts = rec.geometry[0]?.[0] ?? [];
        updateComponent(c.id, {
          geometry: rec.geometry,
          transform: rec.transform,
          source: c.source.kind === 'custom' ? c.source : { kind: 'custom', label: c.name, points: pts },
        });
        pushHistory(d.prevProject);
      } else if (c && !d.moved) {
        const ring = c.geometry[0]?.[0] ?? [];
        if (d.shiftKey || e.shiftKey) {
          if (selectedEdges.length >= 1) {
            const cornerIdx = sharedCornerOfEdges(ring.length, selectedEdges[0], d.edgeIndex);
            if (cornerIdx !== null) {
              const sc = toScreen(mapLocalToWorld(ring[cornerIdx], c.transform));
              setSelectedEdges([selectedEdges[0], d.edgeIndex]);
              setSelectedCorner(cornerIdx);
              setEditingEdge(null);
              setEditingCorner({
                compId: c.id,
                vertexIndex: cornerIdx,
                sx: sc.x,
                sy: sc.y,
                mode: 'fillet',
                valueText: String(Number(len(5, units).toPrecision(3))),
                label: `Edges E${selectedEdges[0] + 1} & E${d.edgeIndex + 1}`,
                error: null,
              });
              return;
            }
            setSelectedEdges([d.edgeIndex]);
            setSelectedCorner(null);
            setOpNotice({ tone: 'warn', text: `Edges E${selectedEdges[0] + 1} & E${d.edgeIndex + 1} do not share a corner — pick an adjacent edge.` });
            return;
          }
          setSelectedEdges([d.edgeIndex]);
          setSelectedCorner(null);
          setEditingEdge(null);
          setOpNotice({ tone: 'info', text: `Edge E${d.edgeIndex + 1} selected — Shift+click an adjacent edge to fillet or chamfer.` });
          return;
        }
        const sc = toScreen(d.midWorld);
        setSelectedEdges([d.edgeIndex]);
        setSelectedCorner(null);
        setEditingCorner(null);
        setEditingEdge({ compId: c.id, edgeIdx: d.edgeIndex, sx: sc.x, sy: sc.y, valueText: '0', error: null });
      }
      return;
    }

    if ((d.mode === 'move' || d.mode === 'rotate' || d.mode === 'resize') && d.moved) {
      pushHistory(d.prevProject);
    }
  };

  // ------------------------------------------------------------ all component dimensions & labels
  const dimItems = useMemo<DimItem[]>(() => {
    if (!show.dims) return [];
    const items: DimItem[] = [];
    for (const c of project.components) {
      if (!c.visible) continue;
      const isSelected = selection.includes(c.id);
      if (c.source.kind === 'template') {
        const t = templateById(c.source.template);
        const dims = t.dims?.(c.source.params) ?? [];
        dims.forEach((d, idx) => {
          const valMm = d.paramKey ? c.source.kind === 'template' ? c.source.params[d.paramKey] : 0 : 0;
          const txt = d.text.replace(/=\s*(-?\d+(?:\.\d+)?)/g, (_, m) => `= ${fmt(len(Number(m), units), 1)}`);
          items.push({
            key: `${c.id}-${idx}`,
            compId: c.id,
            a: mapLocalToWorld(d.a, c.transform),
            b: mapLocalToWorld(d.b, c.transform),
            wa: d.wa ? mapLocalToWorld(d.wa, c.transform) : undefined,
            wb: d.wb ? mapLocalToWorld(d.wb, c.transform) : undefined,
            text: txt,
            rawValue: valMm,
            paramKey: d.paramKey,
            isSelected,
            locked: c.locked,
          });
        });
      } else {
        const bb = bboxOf(c.geometry);
        if (bb.w <= 0 || bb.h <= 0) continue;
        const offX = Math.max(18, bb.h * 0.14);
        const offY = Math.max(18, bb.w * 0.14);
        items.push({
          key: `${c.id}-w`,
          compId: c.id,
          a: mapLocalToWorld({ x: bb.xmin, y: bb.ymin - offX }, c.transform),
          b: mapLocalToWorld({ x: bb.xmax, y: bb.ymin - offX }, c.transform),
          wa: mapLocalToWorld({ x: bb.xmin, y: bb.ymin }, c.transform),
          wb: mapLocalToWorld({ x: bb.xmax, y: bb.ymin }, c.transform),
          text: `W = ${fmt(len(bb.w, units), 1)}`,
          rawValue: bb.w,
          paramKey: '__width',
          isSelected,
          locked: c.locked,
        });
        items.push({
          key: `${c.id}-h`,
          compId: c.id,
          a: mapLocalToWorld({ x: bb.xmax + offY, y: bb.ymin }, c.transform),
          b: mapLocalToWorld({ x: bb.xmax + offY, y: bb.ymax }, c.transform),
          wa: mapLocalToWorld({ x: bb.xmax, y: bb.ymin }, c.transform),
          wb: mapLocalToWorld({ x: bb.xmax, y: bb.ymax }, c.transform),
          text: `H = ${fmt(len(bb.h, units), 1)}`,
          rawValue: bb.h,
          paramKey: '__height',
          isSelected,
          locked: c.locked,
        });

        // For selected custom polygons (<= 20 sides), also display editable per-side lengths
        if (isSelected && selection.length === 1 && c.source.kind === 'custom') {
          const ring = c.geometry[0]?.[0];
          if (ring && ring.length >= 3 && ring.length <= 20) {
            const pad = 12 / Math.max(scale, 0.05);
            for (let i = 0; i < ring.length; i++) {
              const p0 = ring[i];
              const p1 = ring[(i + 1) % ring.length];
              const L = vdist(p0, p1);
              if (L < 1e-4) continue;
              const nx = (p1.y - p0.y) / L;
              const ny = -(p1.x - p0.x) / L;
              items.push({
                key: `${c.id}-e${i}`,
                compId: c.id,
                a: mapLocalToWorld({ x: p0.x + nx * pad, y: p0.y + ny * pad }, c.transform),
                b: mapLocalToWorld({ x: p1.x + nx * pad, y: p1.y + ny * pad }, c.transform),
                wa: mapLocalToWorld(p0, c.transform),
                wb: mapLocalToWorld(p1, c.transform),
                text: `s${i + 1} = ${fmt(len(L, units), 1)}`,
                rawValue: L,
                paramKey: `__edge:${i}`,
                isSelected,
                locked: c.locked,
              });
            }
          }
        }
      }
    }
    return items;
  }, [project.components, selection, show.dims, units, scale]);

  const effectiveCoordMode = altDown && !drag.current ? (coordMode === 'relative' ? 'global' : 'relative') : coordMode;

  const relDims = useMemo<RelDim[]>(
    () => (show.dims ? computeRelativeDims(project.components, selection, scale, effectiveCoordMode) : []),
    [project.components, selection, scale, show.dims, effectiveCoordMode],
  );

  const compLabels = useMemo(() => {
    if (!show.labels) return [];
    const items = project.components
      .filter((c) => c.visible)
      .map((c) => {
        const bb = bboxOf(applyTransform(c.geometry, c.transform));
        return { id: c.id, name: c.name, color: c.color, x: (bb.xmin + bb.xmax) / 2, y: bb.ymax, isSelected: selection.includes(c.id), isGroup: false };
      });
    const groups = project.groups ?? [];
    for (const g of groups) {
      const members = project.components.filter((c) => c.visible && c.groupId === g.id);
      if (members.length < 2) continue;
      const allGeo: PolySet = [];
      for (const m of members) allGeo.push(...applyTransform(m.geometry, m.transform));
      const bb = bboxOf(allGeo);
      const isSelected = members.every((m) => selection.includes(m.id));
      items.push({ id: `grp-${g.id}`, name: g.name, color: '#022B3A', x: (bb.xmin + bb.xmax) / 2, y: bb.ymax + 16 / scale, isSelected, isGroup: true });
    }
    return items;
  }, [project.components, project.groups, selection, show.labels, scale]);

  const badgeLayout = useMemo(() => {
    const inputs: ScreenBadgeInput[] = [];
    for (const rd of relDims) {
      const s = toScreen({
        x: (rd.a.x + rd.b.x) / 2 + (rd.pillOffset?.x ?? 0),
        y: (rd.a.y + rd.b.y) / 2 + (rd.pillOffset?.y ?? 0),
      });
      inputs.push({ key: `rpill-${rd.key}`, x: s.x, y: s.y, text: `${rd.labelPrefix} = ${fmt(len(rd.rawValue, units), 1)}`, priority: 30 });
    }
    for (const d of dimItems) {
      const a = toScreen(d.a);
      const b = toScreen(d.b);
      inputs.push({ key: `pill-${d.key}`, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, text: d.text, priority: d.isSelected ? 22 : 12 });
    }
    for (const lbl of compLabels) {
      const s = toScreen({ x: lbl.x, y: lbl.y });
      inputs.push({ key: `lbl-${lbl.id}`, x: s.x, y: s.y - (show.dims ? 48 : 16), text: lbl.name, priority: lbl.isSelected ? 18 : 8 });
    }
    const obstacles: ScreenRectBox[] = [];
    for (const c of project.components) {
      if (!c.visible) continue;
      const bb = bboxOf(applyTransform(c.geometry, c.transform));
      const p0 = toScreen({ x: bb.xmin, y: bb.ymax });
      const p1 = toScreen({ x: bb.xmax, y: bb.ymin });
      obstacles.push({
        x0: Math.min(p0.x, p1.x) - 4,
        y0: Math.min(p0.y, p1.y) - 4,
        x1: Math.max(p0.x, p1.x) + 4,
        y1: Math.max(p0.y, p1.y) + 4,
      });
    }
    return layoutScreenBadges(inputs, size.w > 0 && size.h > 0 ? size : undefined, obstacles);
  }, [relDims, dimItems, compLabels, project.components, toScreen, units, size, show.dims]);

  const startDimEdit = (d: DimItem, e: React.PointerEvent) => {
    e.stopPropagation();
    if (d.locked || !d.paramKey) return;
    if (!selection.includes(d.compId)) select([d.compId]);
    const a = toScreen(d.a);
    const b = toScreen(d.b);
    const valInUnit = len(d.rawValue, units);
    const rounded = Math.round(valInUnit * 1000) / 1000;
    setEditingDim({
      compId: d.compId,
      paramKey: d.paramKey,
      sx: (a.x + b.x) / 2,
      sy: (a.y + b.y) / 2,
      valueText: String(rounded),
      error: null,
    });
  };

  const onDoubleClick = (e: React.MouseEvent) => {
    if (tool !== 'select') return;
    const rect = wrapRef.current!.getBoundingClientRect();
    const world = toWorld(e.clientX - rect.left, e.clientY - rect.top);
    const hit = hitTest(world);
    if (hit) select([hit.id]);
  };

  const startRelDimEdit = (rd: RelDim, e: React.PointerEvent) => {
    e.stopPropagation();
    if (rd.locked) return;
    const midW = {
      x: (rd.a.x + rd.b.x) / 2 + (rd.pillOffset?.x ?? 0),
      y: (rd.a.y + rd.b.y) / 2 + (rd.pillOffset?.y ?? 0),
    };
    const midS = toScreen(midW);
    const valInUnit = len(rd.rawValue, units);
    const rounded = Math.round(valInUnit * 1000) / 1000;
    setEditingDim({
      compId: rd.targetIds[0],
      paramKey: rd.key,
      sx: midS.x,
      sy: midS.y,
      valueText: String(rounded),
      error: null,
      rel: { targetIds: rd.targetIds, axis: rd.axis, sign: rd.sign, curVal: rd.rawValue },
    });
  };

  const commitDimEdit = () => {
    if (!editingDim) return;
    const v = evalMathExpr(editingDim.valueText);
    if (v === null) {
      setEditingDim({ ...editingDim, error: 'Enter a valid number or expression' });
      return;
    }
    if (editingDim.rel) {
      if (!Number.isFinite(v)) {
        setEditingDim({ ...editingDim, error: 'Enter a valid number' });
        return;
      }
      const mmVal = toMm(v, units);
      const delta = (mmVal - editingDim.rel.curVal) * editingDim.rel.sign;
      pushHistory(project);
      for (const tid of editingDim.rel.targetIds) {
        const c = project.components.find((x) => x.id === tid);
        if (!c || c.locked) continue;
        updateComponent(c.id, {
          transform: {
            ...c.transform,
            dx: editingDim.rel.axis === 'x' ? c.transform.dx + delta : c.transform.dx,
            dy: editingDim.rel.axis === 'y' ? c.transform.dy + delta : c.transform.dy,
          },
        });
      }
      setEditingDim(null);
      return;
    }
    const comp = project.components.find((c) => c.id === editingDim.compId);
    if (!comp) {
      setEditingDim(null);
      return;
    }
    const allowNeg = editingDim.paramKey === 'skew';
    const allowZero = ['gap', 'r', 'r1', 'r2', 'alpha'].includes(editingDim.paramKey) || allowNeg;
    if (!Number.isFinite(v) || (!allowNeg && v < 0) || (!allowZero && v <= 0)) {
      setEditingDim({ ...editingDim, error: allowNeg ? 'Enter a valid number' : 'Enter a valid positive number' });
      return;
    }
    const mmVal = toMm(v, units);
    const prev = project;
    if (comp.source.kind === 'template' && editingDim.paramKey !== '__width' && editingDim.paramKey !== '__height') {
      const tpl = templateById(comp.source.template);
      const next = { ...comp.source.params, [editingDim.paramKey]: mmVal };
      const errs = tpl.validate(next);
      if (errs.length) {
        setEditingDim({ ...editingDim, error: errs[0] });
        return;
      }
      pushHistory(prev);
      updateComponentParams(comp.id, next);
      setEditingDim(null);
      return;
    }
    if (editingDim.paramKey.startsWith('__edge:')) {
      const edgeIdx = Number(editingDim.paramKey.slice(7));
      const res = setRingEdgeLength(comp.geometry, edgeIdx, mmVal, comp.transform);
      pushHistory(prev);
      updateComponent(comp.id, { geometry: res.geometry, transform: res.transform });
      setEditingDim(null);
      return;
    }
    // Non-template scaling around local center
    const bb = bboxOf(comp.geometry);
    const sxRatio = editingDim.paramKey === '__width' ? mmVal / Math.max(bb.w, 1e-6) : 1;
    const syRatio = editingDim.paramKey === '__height' ? mmVal / Math.max(bb.h, 1e-6) : 1;
    const centered = centrePolySet(comp.geometry);
    const scaled = scalePolySet(centered.geometry, sxRatio, syRatio);
    pushHistory(prev);
    updateComponent(comp.id, {
      geometry: scaled,
      transform: { ...comp.transform, dx: comp.transform.dx + centered.cx, dy: comp.transform.dy + centered.cy },
    });
    setEditingDim(null);
  };

  const props = derived.props;
  const centroid = props ? { x: props.cx, y: props.cy } : null;
  const effectiveCursor = activeCursor ?? (spaceDown || altDown || tool === 'pan' ? 'grab' : tool === 'draw' ? DRAW_CURSOR : hoverCursor);

  return (
    <div
      ref={wrapRef}
      className="relative h-full w-full overflow-hidden bg-white select-none"
      onWheel={onWheel}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onDoubleClick={onDoubleClick}
      onPointerLeave={() => { if (!drag.current) setSnapGuide(null); }}
      onContextMenu={(e) => e.preventDefault()}
      style={{ cursor: effectiveCursor }}
    >
      <canvas ref={canvasRef} className="absolute inset-0" />
      <svg className="absolute inset-0 h-full w-full" style={{ pointerEvents: 'none' }}>
        <g transform={`translate(${tx},${ty}) scale(${scale},${-scale})`}>
          {project.components.map((c) => {
            if (!c.visible) return null;
            const geo: PolySet = applyTransform(c.geometry, c.transform);
            const isSel = selection.includes(c.id);
            return (
              <g key={c.id} opacity={isSel ? 1 : 0.96}>
                {geo.map((reg, ri) => (
                  <path
                    key={ri}
                    d={reg.map((ring) => `M ${ring.map((p) => `${p.x.toFixed(4)} ${p.y.toFixed(4)}`).join(' L ')} Z`).join(' ')}
                    fill={hexA(c.color, isSel ? 0.42 : 0.24)}
                    fillRule="evenodd"
                    stroke={isSel ? '#022B3A' : c.color}
                    strokeWidth={(isSel ? 2.2 : 1.3) * lineScale}
                    vectorEffect="non-scaling-stroke"
                    strokeLinejoin="round"
                  />
                ))}
              </g>
            );
          })}

          {show.centroid && centroid && (
            <g>
              <line x1={centroid.x - 18 / scale} y1={centroid.y} x2={centroid.x + 18 / scale} y2={centroid.y} stroke="#B45309" strokeWidth={1.4 * Math.max(0.7, Math.min(1.6, lineScale))} vectorEffect="non-scaling-stroke" />
              <line x1={centroid.x} y1={centroid.y - 18 / scale} x2={centroid.x} y2={centroid.y + 18 / scale} stroke="#B45309" strokeWidth={1.4 * Math.max(0.7, Math.min(1.6, lineScale))} vectorEffect="non-scaling-stroke" />
              <circle cx={centroid.x} cy={centroid.y} r={3.5 / scale} fill="none" stroke="#B45309" strokeWidth={1.4 * Math.max(0.7, Math.min(1.6, lineScale))} vectorEffect="non-scaling-stroke" />
            </g>
          )}

          {show.principal && props && (
            <g>
              <PrincipalAxes cx={props.cx} cy={props.cy} alpha={props.alpha} r={Math.max(props.bbox.w, props.bbox.h) * 0.75} scale={scale} />
            </g>
          )}

          {dimItems.map((d) => {
            const col = d.isSelected ? '#1F7A8C' : '#64748B';
            const waEnd = d.wa ? extOvershoot(d.wa, d.a, 4 / scale) : undefined;
            const wbEnd = d.wb ? extOvershoot(d.wb, d.b, 4 / scale) : undefined;
            return (
              <g key={d.key} opacity={d.isSelected ? 1 : 0.72}>
                {d.wa && waEnd && (
                  <line x1={d.wa.x} y1={d.wa.y} x2={waEnd.x} y2={waEnd.y} stroke={col} strokeWidth={0.85} strokeDasharray="3 2" opacity={0.62} vectorEffect="non-scaling-stroke" />
                )}
                {d.wb && wbEnd && (
                  <line x1={d.wb.x} y1={d.wb.y} x2={wbEnd.x} y2={wbEnd.y} stroke={col} strokeWidth={0.85} strokeDasharray="3 2" opacity={0.62} vectorEffect="non-scaling-stroke" />
                )}
                <line x1={d.a.x} y1={d.a.y} x2={d.b.x} y2={d.b.y} stroke={col} strokeWidth={(d.isSelected ? 1.25 : 0.95) * Math.max(0.65, Math.min(1.8, lineScale))} vectorEffect="non-scaling-stroke" />
                <DimArrows a={d.a} b={d.b} color={col} scale={scale} />
              </g>
            );
          })}

          {relDims.map((rd) => {
            const col = rd.mode === 'origin' ? '#B45309' : '#7B3FA0';
            return (
              <g key={rd.key} opacity={0.9}>
                {rd.witnessA && (
                  <>
                    <line
                      x1={rd.witnessA.x}
                      y1={rd.witnessA.y}
                      x2={rd.a.x}
                      y2={rd.a.y}
                      stroke={col}
                      strokeWidth={0.9}
                      strokeDasharray="2 2"
                      opacity={0.55}
                      vectorEffect="non-scaling-stroke"
                    />
                    <circle cx={rd.witnessA.x} cy={rd.witnessA.y} r={3 / scale} fill="none" stroke={col} strokeWidth={1.2} vectorEffect="non-scaling-stroke" />
                  </>
                )}
                {rd.witnessB && (
                  <>
                    <line
                      x1={rd.witnessB.x}
                      y1={rd.witnessB.y}
                      x2={rd.b.x}
                      y2={rd.b.y}
                      stroke={col}
                      strokeWidth={0.9}
                      strokeDasharray="2 2"
                      opacity={0.55}
                      vectorEffect="non-scaling-stroke"
                    />
                    <circle cx={rd.witnessB.x} cy={rd.witnessB.y} r={3 / scale} fill={col} vectorEffect="non-scaling-stroke" />
                  </>
                )}
                <line
                  x1={rd.a.x}
                  y1={rd.a.y}
                  x2={rd.b.x}
                  y2={rd.b.y}
                  stroke={col}
                  strokeWidth={1.3}
                  strokeDasharray={rd.mode === 'origin' ? '3 3' : '5 2'}
                  vectorEffect="non-scaling-stroke"
                />
                <circle cx={rd.a.x} cy={rd.a.y} r={2.4 / scale} fill={col} />
                <circle cx={rd.b.x} cy={rd.b.y} r={2.4 / scale} fill={col} />
              </g>
            );
          })}

          {multiBBox && (
            <rect
              x={multiBBox.xmin}
              y={multiBBox.ymin}
              width={multiBBox.w}
              height={multiBBox.h}
              fill="none"
              stroke="#1F7A8C"
              strokeWidth={1.2}
              strokeDasharray="5 3"
              vectorEffect="non-scaling-stroke"
            />
          )}

          {handles && (
            <g>
              <polygon
                points={`${handles.corners.nw.x},${handles.corners.nw.y} ${handles.corners.ne.x},${handles.corners.ne.y} ${handles.corners.se.x},${handles.corners.se.y} ${handles.corners.sw.x},${handles.corners.sw.y}`}
                fill="none"
                stroke="#1F7A8C"
                strokeWidth={1.1}
                strokeDasharray="4 3"
                vectorEffect="non-scaling-stroke"
              />
              <line
                x1={handles.topMid.x}
                y1={handles.topMid.y}
                x2={handles.rotHandle.x}
                y2={handles.rotHandle.y}
                stroke="#1F7A8C"
                strokeWidth={1.2}
                vectorEffect="non-scaling-stroke"
              />
              <circle cx={handles.rotHandle.x} cy={handles.rotHandle.y} r={5 / scale} fill="#FFFFFF" stroke="#1F7A8C" strokeWidth={1.8} vectorEffect="non-scaling-stroke" />
              <circle cx={handles.center.x} cy={handles.center.y} r={4.5 / scale} fill="#1F7A8C" stroke="#FFFFFF" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
              {(['nw', 'ne', 'se', 'sw'] as const).map((k) => (
                <rect
                  key={k}
                  x={handles.corners[k].x - 4 / scale}
                  y={handles.corners[k].y - 4 / scale}
                  width={8 / scale}
                  height={8 / scale}
                  fill="#FFFFFF"
                  stroke="#022B3A"
                  strokeWidth={1.5}
                  vectorEffect="non-scaling-stroke"
                />
              ))}
            </g>
          )}

          {customVertices.length > 0 && (
            <g>
              {customVertices.map((vtx) => {
                const isCornerSel = selectedCorner === vtx.index;
                return (
                  <circle
                    key={`vtx-${vtx.index}`}
                    cx={vtx.world.x}
                    cy={vtx.world.y}
                    r={(isCornerSel ? 6 : 4.2) / scale}
                    fill={isCornerSel ? '#FEF3C7' : '#FFFFFF'}
                    stroke={isCornerSel ? '#D97706' : '#1F7A8C'}
                    strokeWidth={isCornerSel ? 2.2 : 1.6}
                    vectorEffect="non-scaling-stroke"
                  />
                );
              })}
            </g>
          )}

          {editableEdges.length > 0 && (
            <g>
              {editableEdges.map((ed) => {
                const hov = hoverEdgeIdx === ed.index;
                const edgeSel = selectedEdges.includes(ed.index);
                return (
                  <g key={`ed-${ed.index}`}>
                    <line
                      x1={ed.aWorld.x}
                      y1={ed.aWorld.y}
                      x2={ed.bWorld.x}
                      y2={ed.bWorld.y}
                      stroke={edgeSel ? '#D97706' : hov ? '#0F766E' : '#1F7A8C'}
                      strokeWidth={edgeSel ? 3.5 : hov ? 4 : 2.2}
                      opacity={edgeSel || hov ? 0.95 : 0.45}
                      vectorEffect="non-scaling-stroke"
                    />
                    <rect
                      x={ed.midWorld.x - 3.5 / scale}
                      y={ed.midWorld.y - 3.5 / scale}
                      width={7 / scale}
                      height={7 / scale}
                      fill={hov ? '#0F766E' : '#FFFFFF'}
                      stroke="#022B3A"
                      strokeWidth={1.3}
                      vectorEffect="non-scaling-stroke"
                    />
                  </g>
                );
              })}
            </g>
          )}

          {snapGuide && (
            <g>
              {snapGuide.edge && (
                <line
                  x1={snapGuide.edge.a.x}
                  y1={snapGuide.edge.a.y}
                  x2={snapGuide.edge.b.x}
                  y2={snapGuide.edge.b.y}
                  stroke="#0EA5E9"
                  strokeWidth={2.8}
                  opacity={0.7}
                  vectorEffect="non-scaling-stroke"
                />
              )}
              {snapGuide.xLine !== undefined && (
                <line x1={snapGuide.xLine} y1={-1e5} x2={snapGuide.xLine} y2={1e5} stroke="#10B981" strokeWidth={1.2} strokeDasharray="4 3" vectorEffect="non-scaling-stroke" />
              )}
              {snapGuide.yLine !== undefined && (
                <line x1={-1e5} y1={snapGuide.yLine} x2={1e5} y2={snapGuide.yLine} stroke="#10B981" strokeWidth={1.2} strokeDasharray="4 3" vectorEffect="non-scaling-stroke" />
              )}
              {snapGuide.pt && (() => {
                const p = snapGuide.pt;
                const r = 5.5 / scale;
                const k = snapGuide.kind;
                if (k === 'midpoint') {
                  return (
                    <polygon
                      points={`${p.x},${p.y + r} ${p.x - r * 0.9},${p.y - r * 0.7} ${p.x + r * 0.9},${p.y - r * 0.7}`}
                      fill="rgba(16,185,129,0.22)"
                      stroke="#10B981"
                      strokeWidth={1.8}
                      vectorEffect="non-scaling-stroke"
                    />
                  );
                }
                if (k === 'edge') {
                  return (
                    <polygon
                      points={`${p.x},${p.y + r} ${p.x + r},${p.y} ${p.x},${p.y - r} ${p.x - r},${p.y}`}
                      fill="rgba(14,165,233,0.22)"
                      stroke="#0EA5E9"
                      strokeWidth={1.8}
                      vectorEffect="non-scaling-stroke"
                    />
                  );
                }
                if (k === 'grid') {
                  return (
                    <>
                      <line x1={p.x - r} y1={p.y} x2={p.x + r} y2={p.y} stroke="#0EA5E9" strokeWidth={1.6} vectorEffect="non-scaling-stroke" />
                      <line x1={p.x} y1={p.y - r} x2={p.x} y2={p.y + r} stroke="#0EA5E9" strokeWidth={1.6} vectorEffect="non-scaling-stroke" />
                    </>
                  );
                }
                if (k === 'centroid' || k === 'origin') {
                  const col = k === 'origin' ? '#059669' : '#D97706';
                  return (
                    <>
                      <circle cx={p.x} cy={p.y} r={6.5 / scale} fill="none" stroke={col} strokeWidth={1.9} vectorEffect="non-scaling-stroke" />
                      <line x1={p.x - 8 / scale} y1={p.y} x2={p.x + 8 / scale} y2={p.y} stroke={col} strokeWidth={1.3} vectorEffect="non-scaling-stroke" />
                      <line x1={p.x} y1={p.y - 8 / scale} x2={p.x} y2={p.y + 8 / scale} stroke={col} strokeWidth={1.3} vectorEffect="non-scaling-stroke" />
                    </>
                  );
                }
                return (
                  <rect
                    x={p.x - r * 0.85}
                    y={p.y - r * 0.85}
                    width={r * 1.7}
                    height={r * 1.7}
                    fill="rgba(16,185,129,0.2)"
                    stroke="#10B981"
                    strokeWidth={1.8}
                    vectorEffect="non-scaling-stroke"
                  />
                );
              })()}
            </g>
          )}

          {drawPreview && drawPreview.length > 1 && (
            <g>
              <polyline
                points={drawPreview.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' ')}
                fill="rgba(31,122,140,0.08)"
                stroke="#1F7A8C"
                strokeWidth={2.5}
                vectorEffect="non-scaling-stroke"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <circle cx={drawPreview[0].x} cy={drawPreview[0].y} r={5 / scale} fill="rgba(31,122,140,0.3)" stroke="#1F7A8C" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
            </g>
          )}

          {tool === 'measure' && (() => {
            const nodesActive = measureMode === 'nodes' || (measureMode === 'auto' && measureStart?.kind !== 'edge');
            const linesActive = measureMode === 'lines' || (measureMode === 'auto' && measureStart?.kind !== 'node');
            const refDir =
              measureStart?.kind === 'edge'
                ? (() => {
                    const L = vdist(measureStart.a, measureStart.b) || 1;
                    return { x: (measureStart.b.x - measureStart.a.x) / L, y: (measureStart.b.y - measureStart.a.y) / L };
                  })()
                : null;
            const sinTol = Math.sin((1 * Math.PI) / 180);
            return (
              <g>
                {linesActive &&
                  measureSnapData.edges.map((ed, idx) => {
                    let parallelCand = false;
                    if (refDir) {
                      const L = vdist(ed.a, ed.b) || 1;
                      const ux = (ed.b.x - ed.a.x) / L;
                      const uy = (ed.b.y - ed.a.y) / L;
                      parallelCand = Math.abs(refDir.x * uy - refDir.y * ux) <= sinTol;
                    }
                    return (
                      <line
                        key={`me-${idx}`}
                        x1={ed.a.x}
                        y1={ed.a.y}
                        x2={ed.b.x}
                        y2={ed.b.y}
                        stroke={refDir ? (parallelCand ? '#D97706' : '#0EA5E9') : '#7C3AED'}
                        strokeWidth={(refDir && parallelCand ? 2.8 : 2.3) * Math.max(0.75, Math.min(1.5, lineScale))}
                        opacity={refDir ? (parallelCand ? 0.72 : 0.45) : 0.36}
                        vectorEffect="non-scaling-stroke"
                      />
                    );
                  })}
                {nodesActive &&
                  measureSnapData.nodes.map((n, idx) => {
                    const isCen = n.kind === 'centroid' || n.kind === 'origin';
                    const isMid = n.kind === 'midpoint';
                    const r = (isCen ? 4 : isMid ? 2.8 : 3.1) / scale;
                    const stroke = n.kind === 'origin' ? '#059669' : isCen ? '#D97706' : '#7C3AED';
                    return isMid ? (
                      <rect
                        key={`mn-${idx}`}
                        x={n.pt.x - r}
                        y={n.pt.y - r}
                        width={r * 2}
                        height={r * 2}
                        fill="#FFFFFF"
                        stroke={stroke}
                        strokeWidth={1.4}
                        vectorEffect="non-scaling-stroke"
                      />
                    ) : (
                      <circle
                        key={`mn-${idx}`}
                        cx={n.pt.x}
                        cy={n.pt.y}
                        r={r}
                        fill={isCen ? 'rgba(217,119,6,0.18)' : '#FFFFFF'}
                        stroke={stroke}
                        strokeWidth={isCen ? 1.8 : 1.4}
                        vectorEffect="non-scaling-stroke"
                      />
                    );
                  })}
                {measureHover &&
                  (measureHover.kind === 'node' ? (
                    <circle cx={measureHover.pt.x} cy={measureHover.pt.y} r={6.5 / scale} fill="rgba(124,58,237,0.22)" stroke="#7C3AED" strokeWidth={2.2} vectorEffect="non-scaling-stroke" />
                  ) : (
                    <line x1={measureHover.a.x} y1={measureHover.a.y} x2={measureHover.b.x} y2={measureHover.b.y} stroke="#7C3AED" strokeWidth={4} opacity={0.85} vectorEffect="non-scaling-stroke" />
                  ))}
              </g>
            );
          })()}

          {measureStart && (
            measureStart.kind === 'node' ? (
              <g>
                <circle cx={measureStart.pt.x} cy={measureStart.pt.y} r={5.5 / scale} fill="#7C3AED" stroke="#FFFFFF" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
                {tool === 'measure' && cursor && (() => {
                  const endPt = measureHover?.kind === 'node' ? measureHover.pt : cursor;
                  return (
                    <>
                      <line x1={measureStart.pt.x} y1={measureStart.pt.y} x2={endPt.x} y2={measureStart.pt.y} stroke="#7C3AED" strokeWidth={1.1} strokeDasharray="4 3" opacity={0.6} vectorEffect="non-scaling-stroke" />
                      <line x1={endPt.x} y1={measureStart.pt.y} x2={endPt.x} y2={endPt.y} stroke="#7C3AED" strokeWidth={1.1} strokeDasharray="4 3" opacity={0.6} vectorEffect="non-scaling-stroke" />
                      <line x1={measureStart.pt.x} y1={measureStart.pt.y} x2={endPt.x} y2={endPt.y} stroke="#7C3AED" strokeWidth={1.8} strokeDasharray="5 3" vectorEffect="non-scaling-stroke" />
                    </>
                  );
                })()}
              </g>
            ) : (
              <g>
                <line x1={measureStart.a.x} y1={measureStart.a.y} x2={measureStart.b.x} y2={measureStart.b.y} stroke="#7C3AED" strokeWidth={3.5} vectorEffect="non-scaling-stroke" />
                {tool === 'measure' && measureHover?.kind === 'edge' && (
                  <LineMeasureOverlay
                    e1={{ a: measureStart.a, b: measureStart.b }}
                    e2={{ a: measureHover.a, b: measureHover.b }}
                    res={measureEdges(measureStart.a, measureStart.b, measureHover.a, measureHover.b)}
                    scale={scale}
                    preview
                  />
                )}
              </g>
            )
          )}

          {measureResult && (
            measureResult.kind === 'nodes' ? (
              <g>
                <line x1={measureResult.a.x} y1={measureResult.a.y} x2={measureResult.b.x} y2={measureResult.a.y} stroke="#7C3AED" strokeWidth={1.1} strokeDasharray="4 3" opacity={0.65} vectorEffect="non-scaling-stroke" />
                <line x1={measureResult.b.x} y1={measureResult.a.y} x2={measureResult.b.x} y2={measureResult.b.y} stroke="#7C3AED" strokeWidth={1.1} strokeDasharray="4 3" opacity={0.65} vectorEffect="non-scaling-stroke" />
                <line x1={measureResult.a.x} y1={measureResult.a.y} x2={measureResult.b.x} y2={measureResult.b.y} stroke="#7C3AED" strokeWidth={2} vectorEffect="non-scaling-stroke" />
                <DimArrows a={measureResult.a} b={measureResult.b} color="#7C3AED" scale={scale} />
                <circle cx={measureResult.a.x} cy={measureResult.a.y} r={4.5 / scale} fill="#7C3AED" stroke="#FFFFFF" strokeWidth={1.4} vectorEffect="non-scaling-stroke" />
                <circle cx={measureResult.b.x} cy={measureResult.b.y} r={4.5 / scale} fill="#7C3AED" stroke="#FFFFFF" strokeWidth={1.4} vectorEffect="non-scaling-stroke" />
              </g>
            ) : (
              <LineMeasureOverlay e1={measureResult.e1} e2={measureResult.e2} res={measureResult} scale={scale} />
            )
          )}
        </g>

        {[...badgeLayout.values()].filter((b) => b.shifted).map((b) => (
          <line
            key={`ldr-${b.key}`}
            x1={b.anchorX}
            y1={b.anchorY}
            x2={b.x}
            y2={b.y}
            stroke="#64748B"
            strokeWidth={0.9}
            strokeDasharray="2 2"
            opacity={0.55}
          />
        ))}
        {marquee && (
          <rect
            x={marquee.x0}
            y={marquee.y0}
            width={marquee.x1 - marquee.x0}
            height={marquee.y1 - marquee.y0}
            fill="rgba(31,122,140,0.12)"
            stroke="#1F7A8C"
            strokeWidth={1.2}
            strokeDasharray="4 2"
          />
        )}
      </svg>

      {/* Component labels */}
      {compLabels.map((lbl) => {
        const p = badgeLayout.get(`lbl-${lbl.id}`);
        const s = toScreen({ x: lbl.x, y: lbl.y });
        return (
          <div
            key={`lbl-${lbl.id}`}
            className={`pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] font-medium shadow-sm ${
              lbl.isGroup
                ? lbl.isSelected
                  ? 'bg-teal text-white ring-1 ring-navy'
                  : 'bg-navy/85 text-white'
                : lbl.isSelected
                  ? 'bg-navy text-white'
                  : 'bg-white/85 text-ink/75 ring-1 ring-line'
            }`}
            style={{ left: p ? p.x : s.x, top: p ? p.y : s.y - 14 }}
          >
            {lbl.name}
          </div>
        );
      })}

      {/* Clickable, editable dimension pills for ALL components */}
      {dimItems.map((d) => {
        const a = toScreen(d.a);
        const b = toScreen(d.b);
        const p = badgeLayout.get(`pill-${d.key}`);
        const mx = p ? p.x : (a.x + b.x) / 2;
        const my = p ? p.y : (a.y + b.y) / 2;
        const editable = !d.locked && !!d.paramKey && tool === 'select';
        return (
          <button
            key={`pill-${d.key}`}
            type="button"
            onPointerDown={(e) => startDimEdit(d, e)}
            title={editable ? 'Click to edit dimension' : d.text}
            className={`absolute -translate-x-1/2 -translate-y-1/2 whitespace-nowrap rounded px-1.5 py-0.5 font-mono text-[10px] leading-none shadow-sm transition-colors ${
              editable ? 'cursor-pointer hover:border-teal hover:bg-accent/40 hover:text-navy' : 'pointer-events-none'
            } ${
              d.isSelected
                ? 'border border-teal bg-white font-semibold text-navy'
                : 'border border-line bg-white/90 text-ink/70'
            }`}
            style={{ left: mx, top: my }}
          >
            {d.text}
          </button>
        );
      })}

      {/* Clickable, editable relative & origin positioning pills */}
      {relDims.map((rd) => {
        const p = badgeLayout.get(`rpill-${rd.key}`);
        const midS = toScreen({
          x: (rd.a.x + rd.b.x) / 2 + (rd.pillOffset?.x ?? 0),
          y: (rd.a.y + rd.b.y) / 2 + (rd.pillOffset?.y ?? 0),
        });
        const editable = !rd.locked && tool === 'select';
        const isOrigin = rd.mode === 'origin';
        return (
          <button
            key={`rpill-${rd.key}`}
            type="button"
            onPointerDown={(e) => startRelDimEdit(rd, e)}
            title={
              editable
                ? isOrigin
                  ? 'Click to position component relative to origin'
                  : 'Click to edit relative gap / alignment offset'
                : rd.labelPrefix
            }
            className={`absolute -translate-x-1/2 -translate-y-1/2 whitespace-nowrap rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold leading-none shadow-sm transition-colors ${
              editable ? 'cursor-pointer' : 'pointer-events-none'
            } ${
              isOrigin
                ? 'border border-amber-400 bg-amber-50/95 text-amber-900 hover:bg-amber-100'
                : 'border border-purple-400 bg-purple-50/95 text-purple-900 hover:bg-purple-100'
            }`}
            style={{ left: p ? p.x : midS.x, top: p ? p.y : midS.y }}
          >
            {`${rd.labelPrefix} = ${fmt(len(rd.rawValue, units), 1)}`}
          </button>
        );
      })}

      {/* Measurement readout pills on canvas */}
      {measureResult?.kind === 'nodes' && (() => {
        const U = UNIT_LABEL[units];
        const midL = toScreen({ x: (measureResult.a.x + measureResult.b.x) / 2, y: (measureResult.a.y + measureResult.b.y) / 2 });
        const midX = toScreen({ x: (measureResult.a.x + measureResult.b.x) / 2, y: measureResult.a.y });
        const midY = toScreen({ x: measureResult.b.x, y: (measureResult.a.y + measureResult.b.y) / 2 });
        return (
          <>
            <span className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 whitespace-nowrap rounded border border-purple-500 bg-purple-700 px-1.5 py-0.5 font-mono text-[10px] font-semibold leading-none text-white shadow" style={{ left: midL.x, top: midL.y }}>
              {`L = ${fmt(len(measureResult.length, units), 2)} ${U}`}
            </span>
            {measureResult.absDx > 1e-3 && (
              <span className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 whitespace-nowrap rounded border border-purple-300 bg-white/95 px-1 py-0.5 font-mono text-[9px] leading-none text-purple-900 shadow-sm" style={{ left: midX.x, top: midX.y + 10 }}>
                {`Δx = ${fmt(len(measureResult.absDx, units), 2)}`}
              </span>
            )}
            {measureResult.absDy > 1e-3 && (
              <span className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 whitespace-nowrap rounded border border-purple-300 bg-white/95 px-1 py-0.5 font-mono text-[9px] leading-none text-purple-900 shadow-sm" style={{ left: midY.x + 24, top: midY.y }}>
                {`Δy = ${fmt(len(measureResult.absDy, units), 2)}`}
              </span>
            )}
          </>
        );
      })()}
      {measureResult?.kind === 'lines' && (() => {
        const U = UNIT_LABEL[units];
        const midP = toScreen({ x: (measureResult.p1.x + measureResult.p2.x) / 2, y: (measureResult.p1.y + measureResult.p2.y) / 2 });
        let angAnchor = midP;
        const ix = measureResult.intersection;
        if (ix && vdist(ix, measureResult.p1) < Math.max(2000, 1200 / scale)) {
          const dir = (a: Vec, b: Vec) => {
            const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
            return Math.atan2(vdist(ix, m) > 1e-6 ? m.y - ix.y : b.y - a.y, vdist(ix, m) > 1e-6 ? m.x - ix.x : b.x - a.x);
          };
          const a1 = dir(measureResult.e1.a, measureResult.e1.b);
          const a2 = dir(measureResult.e2.a, measureResult.e2.b);
          const aMid = a1 + ((((a2 - a1 + 3 * Math.PI) % (2 * Math.PI)) - Math.PI) / 2);
          const rLbl = 34 / scale;
          angAnchor = toScreen({ x: ix.x + rLbl * Math.cos(aMid), y: ix.y + rLbl * Math.sin(aMid) });
        }
        return (
          <>
            {measureResult.distance > 1e-3 && (
              <span className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 whitespace-nowrap rounded border border-amber-500 bg-amber-600 px-1.5 py-0.5 font-mono text-[10px] font-semibold leading-none text-white shadow" style={{ left: midP.x, top: midP.y }}>
                {`${measureResult.parallel ? 'd⊥' : 'd'} = ${fmt(len(measureResult.distance, units), 2)} ${U}`}
              </span>
            )}
            {!measureResult.parallel && (
              <span
                className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 whitespace-nowrap rounded border border-sky-500 bg-sky-700 px-1.5 py-0.5 font-mono text-[10px] font-semibold leading-none text-white shadow"
                style={{ left: angAnchor.x, top: angAnchor.y }}
              >
                {`θ = ${measureResult.angleDeg.toFixed(2)}°`}
              </span>
            )}
          </>
        );
      })()}

      {/* Floating inline dimension editor */}
      {editingDim && (() => {
        const isExpr = isExpressionText(editingDim.valueText);
        const preview = isExpr ? evalMathExpr(editingDim.valueText) : null;
        return (
          <div
            className="absolute z-20 -translate-x-1/2 -translate-y-1/2 rounded-md border border-teal bg-white p-1.5 shadow-xl"
            style={{ left: editingDim.sx, top: editingDim.sy }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-1">
              <input
                autoFocus
                onFocus={(e) => e.currentTarget.select()}
                title="Enter a value or expression (e.g. 200+50, (300-24)/2)"
                className="w-28 rounded border border-line px-1.5 py-0.5 font-mono text-2xs text-ink outline-none focus:border-teal"
                value={editingDim.valueText}
                onChange={(e) => setEditingDim({ ...editingDim, valueText: e.target.value, error: null })}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') commitDimEdit();
                  else if (e.key === 'Escape') setEditingDim(null);
                }}
              />
              {isExpr && (
                <span className={`font-mono text-[10px] ${preview !== null ? 'text-teal' : 'text-red-500'}`}>
                  {preview !== null ? `= ${Math.round(preview * 1000) / 1000}` : '?'}
                </span>
              )}
              <span className="text-3xs text-ink/50">{UNIT_LABEL[units]}</span>
              <button
                type="button"
                onClick={commitDimEdit}
                className="rounded bg-teal px-1.5 py-0.5 text-3xs font-medium text-white hover:bg-teal/90"
              >
                OK
              </button>
            </div>
            {editingDim.error && <div className="mt-1 max-w-[200px] text-[10px] text-red-600">{editingDim.error}</div>}
          </div>
        );
      })()}

      {/* Status / live drag readout */}
      <div className="pointer-events-none absolute bottom-2 left-24 flex items-center gap-2 rounded bg-white/90 px-2 py-1 font-mono text-3xs text-ink/75 shadow-sm ring-1 ring-line">
        <span>
          {cursor ? `X ${fmt(len(cursor.x, units), 2)}  Y ${fmt(len(cursor.y, units), 2)} ${UNIT_LABEL[units]}` : 'move the cursor over the canvas'}
        </span>
        <span>· zoom {scale.toFixed(2)}×</span>
        <span>· mode: {tool}</span>
        <span>· ref: {effectiveCoordMode}</span>
        {!liveBadge && snapGuide?.label && (
          <span className="rounded bg-emerald-50 px-1.5 py-0.5 font-semibold text-emerald-700 ring-1 ring-emerald-200">{snapGuide.label}</span>
        )}
        {liveBadge && <span className="rounded bg-teal/15 px-1.5 py-0.5 font-semibold text-navy">{liveBadge}</span>}
      </div>

      {/* Viewport lineweight control (Thin / Normal / Thick + fine slider) */}
      <div
        className="absolute bottom-2 right-3 z-20 flex items-center gap-1.5 rounded bg-white/90 px-2 py-1 text-3xs text-ink/75 shadow-sm ring-1 ring-line"
        onPointerDown={(e) => e.stopPropagation()}
        title="Adjust viewport line thickness (lineweight)"
      >
        <span className="font-medium text-ink/60">Lines</span>
        <div className="flex overflow-hidden rounded border border-line text-[9px] font-semibold">
          {([
            ['Thin', 0.5],
            ['Norm', 1.0],
            ['Thick', 2.2],
          ] as const).map(([lbl, val]) => {
            const active = Math.abs(lineScale - val) < 0.08;
            return (
              <button
                key={lbl}
                type="button"
                onClick={() => setLineScale(val)}
                className={`px-1.5 py-0.5 ${active ? 'bg-teal text-white' : 'bg-white text-ink/70 hover:bg-bg'}`}
              >
                {lbl}
              </button>
            );
          })}
        </div>
        <input
          type="range"
          min={0.3}
          max={3.5}
          step={0.1}
          value={lineScale}
          onChange={(e) => setLineScale(parseFloat(e.target.value))}
          className="h-1 w-14 cursor-pointer accent-teal"
          aria-label="Line thickness"
        />
        <span className="w-7 text-right font-mono text-[9px] text-ink/60">{lineScale.toFixed(1)}×</span>
      </div>

      {opNotice && (
        <div
          className={`pointer-events-none absolute left-1/2 top-4 z-20 -translate-x-1/2 rounded-md px-3 py-1.5 text-2xs font-medium shadow-md ring-1 ${
            opNotice.tone === 'warn' ? 'bg-amber-50 text-amber-900 ring-amber-300' : 'bg-navy text-white ring-navy2'
          }`}
        >
          {opNotice.text}
        </div>
      )}

      {(tool === 'measure' || measureStart || measureResult) && (() => {
        const U = UNIT_LABEL[units];
        const liveNodeM =
          tool === 'measure' && measureStart?.kind === 'node' && cursor
            ? measurePoints(measureStart.pt, measureHover?.kind === 'node' ? measureHover.pt : cursor)
            : null;
        const liveLineM =
          tool === 'measure' && measureStart?.kind === 'edge' && measureHover?.kind === 'edge'
            ? measureEdges(measureStart.a, measureStart.b, measureHover.a, measureHover.b)
            : null;
        return (
          <div
            className="absolute left-24 top-3 z-20 flex flex-wrap items-center gap-2 rounded-md border border-purple-300 bg-white/95 px-2.5 py-1.5 text-2xs shadow-md"
            onPointerDown={(e) => e.stopPropagation()}
          >
            <span className="font-semibold text-purple-900">Measure</span>
            {tool === 'measure' && (
              <div className="flex overflow-hidden rounded border border-line text-[9px] font-semibold">
                {([
                  ['auto', 'Auto'],
                  ['nodes', 'Nodes'],
                  ['lines', 'Lines'],
                ] as const).map(([m, lbl]) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => { setMeasureMode(m); setMeasureStart(null); setMeasureHover(null); }}
                    className={`px-1.5 py-0.5 ${measureMode === m ? 'bg-purple-700 text-white' : 'bg-white text-ink/70 hover:bg-bg'}`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            )}
            {measureResult?.kind === 'nodes' && (
              <span className="font-mono text-[11px] font-medium text-ink">
                Δx = {fmt(len(measureResult.absDx, units), 2)} {U} · Δy = {fmt(len(measureResult.absDy, units), 2)} {U} · <strong className="text-purple-800">L = {fmt(len(measureResult.length, units), 2)} {U}</strong> · {measureResult.angleDeg.toFixed(1)}°
              </span>
            )}
            {measureResult?.kind === 'lines' && (
              <span className="font-mono text-[11px] font-medium text-ink">
                {measureResult.parallel ? (
                  <>
                    <strong className="text-amber-700">d⊥ = {fmt(len(measureResult.distance, units), 2)} {U}</strong> · Δx = {fmt(len(measureResult.dx, units), 2)} {U} · Δy = {fmt(len(measureResult.dy, units), 2)} {U} · 0.0°
                  </>
                ) : (
                  <>
                    <strong className="text-sky-700">θ = {measureResult.angleDeg.toFixed(2)}°</strong>
                    {` (${(180 - measureResult.angleDeg).toFixed(2)}°)`}
                    {measureResult.distance > 1e-4 ? (
                      <>
                        {' · '}
                        <strong className="text-amber-700">d = {fmt(len(measureResult.distance, units), 2)} {U}</strong>
                        {` · Δx = ${fmt(len(measureResult.dx, units), 2)} · Δy = ${fmt(len(measureResult.dy, units), 2)}`}
                      </>
                    ) : (
                      ' · intersecting (d = 0)'
                    )}
                  </>
                )}
              </span>
            )}
            {!measureResult && liveNodeM && (
              <span className="font-mono text-[11px] text-purple-800">
                Δx = {fmt(len(liveNodeM.absDx, units), 2)} {U} · Δy = {fmt(len(liveNodeM.absDy, units), 2)} {U} · L = {fmt(len(liveNodeM.length, units), 2)} {U}
              </span>
            )}
            {!measureResult && liveLineM && (
              <span className="font-mono text-[11px] text-sky-800">
                {liveLineM.parallel
                  ? `d⊥ = ${fmt(len(liveLineM.distance, units), 2)} ${U} · 0.0°`
                  : `θ = ${liveLineM.angleDeg.toFixed(2)}° · d = ${fmt(len(liveLineM.distance, units), 2)} ${U}`}
              </span>
            )}
            {!measureResult && !liveNodeM && !liveLineM && (
              <span className="text-3xs text-ink/60">
                {measureStart?.kind === 'edge'
                  ? 'Click a second line/edge for distance & angle…'
                  : measureMode === 'lines'
                    ? 'Click first line/edge…'
                    : measureMode === 'nodes'
                      ? 'Click first node…'
                      : 'Click a node or a line/edge…'}
              </span>
            )}
            {(measureStart || measureResult) && (
              <button
                type="button"
                onClick={() => { setMeasureStart(null); setMeasureResult(null); setMeasureHover(null); }}
                className="rounded border border-line px-1.5 py-0.5 text-3xs text-ink/65 hover:bg-bg hover:text-ink"
              >
                Clear
              </button>
            )}
          </div>
        );
      })()}

      {editingEdge && (() => {
        const preview = isExpressionText(editingEdge.valueText) ? evalMathExpr(editingEdge.valueText) : null;
        const commitEdgeOffset = () => {
          const v = evalMathExpr(editingEdge.valueText);
          if (v === null || !Number.isFinite(v)) {
            setEditingEdge({ ...editingEdge, error: 'Enter a valid offset number or expression' });
            return;
          }
          const comp = project.components.find((c) => c.id === editingEdge.compId);
          if (!comp) {
            setEditingEdge(null);
            return;
          }
          const mm = toMm(v, units);
          const sign = comp.transform.mirrorX !== comp.transform.mirrorY ? -1 : 1;
          const res = moveRingEdge(comp.geometry, editingEdge.edgeIdx, mm * sign, comp.transform, true);
          const pts = res.geometry[0]?.[0] ?? [];
          pushHistory(project);
          updateComponent(comp.id, {
            geometry: res.geometry,
            transform: res.transform,
            source: comp.source.kind === 'custom' ? comp.source : { kind: 'custom', label: comp.name, points: pts },
          });
          setEditingEdge(null);
        };
        return (
          <div
            className="absolute z-20 -translate-x-1/2 -translate-y-1/2 rounded-md border border-teal bg-white p-1.5 shadow-xl"
            style={{ left: editingEdge.sx, top: editingEdge.sy }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <div className="mb-1 text-[10px] font-semibold text-navy">Edge offset (+ outward / − inward)</div>
            <div className="flex items-center gap-1">
              <input
                autoFocus
                type="text"
                className="w-24 rounded border border-line px-1.5 py-0.5 font-mono text-2xs text-ink outline-none focus:border-teal"
                value={editingEdge.valueText}
                onChange={(e) => setEditingEdge({ ...editingEdge, valueText: e.target.value, error: null })}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') commitEdgeOffset();
                  if (e.key === 'Escape') setEditingEdge(null);
                }}
              />
              {preview !== null && <span className="font-mono text-[10px] text-teal">= {fmt(preview, 2)}</span>}
              <span className="text-3xs text-ink/50">{UNIT_LABEL[units]}</span>
              <button type="button" className="rounded bg-teal px-1.5 py-0.5 text-3xs font-medium text-white" onClick={commitEdgeOffset}>OK</button>
              <button type="button" className="px-1 text-3xs text-ink/50 hover:text-ink" onClick={() => setEditingEdge(null)}>✕</button>
            </div>
            {editingEdge.error && <div className="mt-1 text-[10px] text-red-600">{editingEdge.error}</div>}
            <div className="mt-1 text-[9px] text-ink/50">Tip: Shift+click an adjacent edge to fillet or chamfer their corner.</div>
          </div>
        );
      })()}

      {editingCorner && (() => {
        const preview = isExpressionText(editingCorner.valueText) ? evalMathExpr(editingCorner.valueText) : null;
        const commitCornerSmooth = () => {
          const v = evalMathExpr(editingCorner.valueText);
          if (v === null || !Number.isFinite(v) || v <= 0) {
            setEditingCorner({ ...editingCorner, error: 'Enter a positive radius or chamfer size' });
            return;
          }
          const ok = applyCornerSmooth(editingCorner.compId, editingCorner.vertexIndex, editingCorner.mode, toMm(v, units));
          if (!ok) {
            setEditingCorner({ ...editingCorner, error: 'Size is too large or produces a self-intersection' });
            return;
          }
          setEditingCorner(null);
        };
        return (
          <div
            className="absolute z-20 -translate-x-1/2 -translate-y-1/2 rounded-md border border-teal bg-white p-1.5 shadow-xl"
            style={{ left: Math.max(120, Math.min(size.w - 120, editingCorner.sx)), top: Math.max(60, Math.min(size.h - 60, editingCorner.sy)) }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <div className="mb-1 flex items-center justify-between gap-2">
              <span className="text-[10px] font-semibold text-navy">{editingCorner.label}</span>
              <div className="flex overflow-hidden rounded border border-line text-[9px] font-semibold">
                {(['fillet', 'chamfer'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setEditingCorner({ ...editingCorner, mode: m, error: null })}
                    className={`px-1.5 py-0.5 capitalize ${editingCorner.mode === m ? 'bg-teal text-white' : 'bg-white text-ink/70 hover:bg-bg'}`}
                  >
                    {m}
                  </button>
                ))}
              </div>
            </div>
            <div className="flex items-center gap-1">
              <input
                autoFocus
                type="text"
                className="w-20 rounded border border-line px-1.5 py-0.5 font-mono text-2xs text-ink outline-none focus:border-teal"
                value={editingCorner.valueText}
                onChange={(e) => setEditingCorner({ ...editingCorner, valueText: e.target.value, error: null })}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') commitCornerSmooth();
                  if (e.key === 'Escape') setEditingCorner(null);
                }}
              />
              {preview !== null && <span className="font-mono text-[10px] text-teal">= {fmt(preview, 2)}</span>}
              <span className="text-3xs text-ink/50">{UNIT_LABEL[units]}</span>
              <button type="button" className="rounded bg-teal px-1.5 py-0.5 text-3xs font-medium text-white" onClick={commitCornerSmooth}>Apply</button>
              <button type="button" className="px-1 text-3xs text-ink/50 hover:text-ink" onClick={() => setEditingCorner(null)}>✕</button>
            </div>
            {editingCorner.error && <div className="mt-1 max-w-[220px] text-[10px] text-red-600">{editingCorner.error}</div>}
          </div>
        );
      })()}

      {ctxMenu && (
        <div
          className="absolute z-30 w-48 rounded-md border border-line bg-white py-1 text-2xs shadow-xl"
          style={{ left: ctxMenu.sx, top: ctxMenu.sy }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide text-ink/45">Selection mode</div>
          {([
            ['object', 'Object / Body', '1'],
            ['vertex', 'Node / Vertex', '2'],
            ['edge', 'Edge / Thickness', '3'],
          ] as const).map(([m, label, keyHint]) => (
            <button
              key={m}
              type="button"
              onClick={() => { setSelectionMode(m); setCtxMenu(null); }}
              className={`flex w-full items-center justify-between px-2.5 py-1 text-left hover:bg-accent/35 ${
                selectionMode === m && tool === 'select' ? 'bg-teal/15 font-semibold text-navy' : 'text-ink'
              }`}
            >
              <span>{selectionMode === m && tool === 'select' ? '✓ ' : '  '}{label}</span>
              <span className="font-mono text-3xs text-ink/45">{keyHint}</span>
            </button>
          ))}
          <div className="my-1 border-t border-line" />
          <button type="button" onClick={() => { toggleShow('snap'); setCtxMenu(null); }} className="flex w-full justify-between px-2.5 py-1 text-left text-ink hover:bg-accent/35">
            <span>{show.snap ? '✓ ' : '  '}Grid &amp; Auto-Snap</span>
          </button>
          <button type="button" onClick={() => { window.dispatchEvent(new Event('sw:fit')); setCtxMenu(null); }} className="flex w-full justify-between px-2.5 py-1 text-left text-ink hover:bg-accent/35">
            <span>Fit section</span><span className="font-mono text-3xs text-ink/45">F</span>
          </button>
          {selection.length > 0 && (
            <>
              <div className="my-1 border-t border-line" />
              <button type="button" onClick={() => { duplicateComponents(selection); setCtxMenu(null); }} className="flex w-full justify-between px-2.5 py-1 text-left text-ink hover:bg-accent/35">
                <span>Duplicate</span><span className="font-mono text-3xs text-ink/45">Ctrl+D</span>
              </button>
              <button type="button" onClick={() => { mirrorComponents(selection, 'x'); setCtxMenu(null); }} className="flex w-full justify-between px-2.5 py-1 text-left text-ink hover:bg-accent/35">
                <span>Flip X</span>
              </button>
              <button type="button" onClick={() => { removeComponents(selection); setCtxMenu(null); }} className="flex w-full justify-between px-2.5 py-1 text-left text-red-600 hover:bg-red-50">
                <span>Delete</span><span className="font-mono text-3xs text-red-400">Del</span>
              </button>
            </>
          )}
        </div>
      )}

      {probe && (
        <div className="absolute right-3 top-6 w-56 rounded-md border border-line bg-white/95 p-2 text-2xs shadow-lg" onPointerDown={(e) => e.stopPropagation()}>
          <div className="mb-1 flex items-center justify-between">
            <span className="font-semibold text-ink">Probe</span>
            <button className="text-ink/40 hover:text-ink" onClick={() => setProbe(null)}>✕</button>
          </div>
          <div className="mb-1 font-mono text-3xs text-ink/60">
            x {fmt(len(probe.x, units), 2)} · y {fmt(len(probe.y, units), 2)} {UNIT_LABEL[units]}
          </div>
          {probe.rows.map(([k, v]) => (
            <div key={k} className="flex justify-between gap-2 border-t border-line/70 py-0.5">
              <span className="text-ink/60">{k}</span>
              <span className="font-mono text-ink">{v}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function LineMeasureOverlay({
  e1,
  e2,
  res,
  scale,
  preview = false,
}: {
  e1: { a: Vec; b: Vec };
  e2: { a: Vec; b: Vec };
  res: { parallel: boolean; distance: number; p1: Vec; p2: Vec; intersection?: Vec };
  scale: number;
  preview?: boolean;
}) {
  const op = preview ? 0.72 : 1;
  const ix = res.intersection;
  const showIx = !res.parallel && ix && vdist(ix, res.p1) < Math.max(2000, 1200 / scale);
  let arcPts = '';
  let ext1: { from: Vec; to: Vec } | null = null;
  let ext2: { from: Vec; to: Vec } | null = null;
  if (showIx && ix) {
    const dirToSeg = (a: Vec, b: Vec) => {
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const dx = vdist(ix, mid) > 1e-6 ? mid.x - ix.x : b.x - a.x;
      const dy = vdist(ix, mid) > 1e-6 ? mid.y - ix.y : b.y - a.y;
      return Math.atan2(dy, dx);
    };
    const a1 = dirToSeg(e1.a, e1.b);
    const a2 = dirToSeg(e2.a, e2.b);
    const da = ((a2 - a1 + 3 * Math.PI) % (2 * Math.PI)) - Math.PI;
    const r = 22 / scale;
    arcPts = Array.from({ length: 13 }, (_, k) => {
      const ang = a1 + (da * k) / 12;
      return `${(ix.x + r * Math.cos(ang)).toFixed(3)},${(ix.y + r * Math.sin(ang)).toFixed(3)}`;
    }).join(' ');
    if (distToSegment(ix, e1.a, e1.b) > 1e-4) {
      const from = nearestEndpoint(e1, ix);
      ext1 = { from, to: extOvershoot(from, ix, 8 / scale) };
    }
    if (distToSegment(ix, e2.a, e2.b) > 1e-4) {
      const from = nearestEndpoint(e2, ix);
      ext2 = { from, to: extOvershoot(from, ix, 8 / scale) };
    }
  }
  const distExt1 =
    res.distance > 1e-4 && distToSegment(res.p1, e1.a, e1.b) > 1e-4
      ? { from: nearestEndpoint(e1, res.p1), to: extOvershoot(nearestEndpoint(e1, res.p1), res.p1, 5 / scale) }
      : null;
  const distExt2 =
    res.distance > 1e-4 && distToSegment(res.p2, e2.a, e2.b) > 1e-4
      ? { from: nearestEndpoint(e2, res.p2), to: extOvershoot(nearestEndpoint(e2, res.p2), res.p2, 5 / scale) }
      : null;
  const dLen = Math.hypot(res.p2.x - res.p1.x, res.p2.y - res.p1.y);
  const nx = dLen > 1e-6 ? -(res.p2.y - res.p1.y) / dLen : 0;
  const ny = dLen > 1e-6 ? (res.p2.x - res.p1.x) / dLen : 0;
  const tick = 6 / scale;

  return (
    <g opacity={op}>
      <line x1={e1.a.x} y1={e1.a.y} x2={e1.b.x} y2={e1.b.y} stroke="#7C3AED" strokeWidth={3} vectorEffect="non-scaling-stroke" />
      <line x1={e2.a.x} y1={e2.a.y} x2={e2.b.x} y2={e2.b.y} stroke="#0EA5E9" strokeWidth={3} vectorEffect="non-scaling-stroke" />
      {ext1 && (
        <line x1={ext1.from.x} y1={ext1.from.y} x2={ext1.to.x} y2={ext1.to.y} stroke="#7C3AED" strokeWidth={1.3} strokeDasharray="5 3" opacity={0.78} vectorEffect="non-scaling-stroke" />
      )}
      {ext2 && (
        <line x1={ext2.from.x} y1={ext2.from.y} x2={ext2.to.x} y2={ext2.to.y} stroke="#0EA5E9" strokeWidth={1.3} strokeDasharray="5 3" opacity={0.78} vectorEffect="non-scaling-stroke" />
      )}
      {distExt1 && (
        <line x1={distExt1.from.x} y1={distExt1.from.y} x2={distExt1.to.x} y2={distExt1.to.y} stroke="#7C3AED" strokeWidth={1.2} strokeDasharray="4 3" opacity={0.72} vectorEffect="non-scaling-stroke" />
      )}
      {distExt2 && (
        <line x1={distExt2.from.x} y1={distExt2.from.y} x2={distExt2.to.x} y2={distExt2.to.y} stroke="#0EA5E9" strokeWidth={1.2} strokeDasharray="4 3" opacity={0.72} vectorEffect="non-scaling-stroke" />
      )}
      {arcPts && ix && (
        <>
          <polyline points={arcPts} fill="none" stroke="#0EA5E9" strokeWidth={1.8} vectorEffect="non-scaling-stroke" />
          <circle cx={ix.x} cy={ix.y} r={3 / scale} fill="#0EA5E9" />
        </>
      )}
      {res.distance > 1e-4 && (
        <>
          <line x1={res.p1.x - nx * tick} y1={res.p1.y - ny * tick} x2={res.p1.x + nx * tick} y2={res.p1.y + ny * tick} stroke="#D97706" strokeWidth={1.2} opacity={0.8} vectorEffect="non-scaling-stroke" />
          <line x1={res.p2.x - nx * tick} y1={res.p2.y - ny * tick} x2={res.p2.x + nx * tick} y2={res.p2.y + ny * tick} stroke="#D97706" strokeWidth={1.2} opacity={0.8} vectorEffect="non-scaling-stroke" />
          <line x1={res.p1.x} y1={res.p1.y} x2={res.p2.x} y2={res.p2.y} stroke="#D97706" strokeWidth={2} vectorEffect="non-scaling-stroke" />
          <DimArrows a={res.p1} b={res.p2} color="#D97706" scale={scale} />
        </>
      )}
    </g>
  );
}

function DimArrows({ a, b, color, scale }: { a: Vec; b: Vec; color: string; scale: number }) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const L = Math.hypot(dx, dy);
  if (L < 1e-6) return <circle cx={a.x} cy={a.y} r={2.2 / scale} fill={color} />;
  const ux = dx / L;
  const uy = dy / L;
  const al = Math.min(7 / scale, L * 0.28);
  const aw = al * 0.36;
  const px = -uy;
  const py = ux;
  const pA = `${a.x},${a.y} ${a.x + ux * al + px * aw},${a.y + uy * al + py * aw} ${a.x + ux * al - px * aw},${a.y + uy * al - py * aw}`;
  const pB = `${b.x},${b.y} ${b.x - ux * al + px * aw},${b.y - uy * al + py * aw} ${b.x - ux * al - px * aw},${b.y - uy * al - py * aw}`;
  return (
    <>
      <polygon points={pA} fill={color} />
      <polygon points={pB} fill={color} />
    </>
  );
}

function PrincipalAxes({ cx, cy, alpha, r, scale }: { cx: number; cy: number; alpha: number; r: number; scale: number }) {
  const c = Math.cos(alpha);
  const s = Math.sin(alpha);
  const dash = 6 / scale;
  return (
    <g>
      <line x1={cx - r * c} y1={cy - r * s} x2={cx + r * c} y2={cy + r * s} stroke="#7B3FA0" strokeWidth={1.6} strokeDasharray={`${dash} ${dash}`} vectorEffect="non-scaling-stroke" />
      <line x1={cx + r * s} y1={cy - r * c} x2={cx - r * s} y2={cy + r * c} stroke="#7B3FA0" strokeWidth={1.2} strokeDasharray={`${dash} ${dash}`} vectorEffect="non-scaling-stroke" opacity={0.7} />
    </g>
  );
}

function hexA(hex: string, a: number) {
  const h = hex.replace('#', '');
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${a})`;
}
