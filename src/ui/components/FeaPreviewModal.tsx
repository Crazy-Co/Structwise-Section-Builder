/** Separate interactive FEA Preview & Results window with tension/compression resultant breakdown. */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useStore, activeLoadCase } from '../store';
import { Btn, Field, NumberInput, Pill, Row, Select } from './ui';
import { drawJetColorbar, paintMeshElements, renderScientificStressPlotCanvas } from '../../core/stress/contourPlot';
import { bboxOf } from '../../core/geometry/poly';
import { exportPdf } from '../exporters';
import { fmt, len, area as areaU, inertia as inertiaU, warp as warpU, toMm, UNIT_LABEL } from '../format';

import {
  STRESS_FIELD_DEFS, stressComponentSummary, stressFieldStats, stressFieldValues, type StressFieldKey,
} from '../../core/stress/stress';
import { resolveModelMaterial } from '../../core/material/materials';
import type { Mesh } from '../../core/mesh/mesh';
import type { PolySet } from '../../core/types';

type PreviewField = StressFieldKey | 'mesh';

const NORMAL_LIKE = new Set<PreviewField>(['sigma', 'tension', 'compression', 'bend', 'bendX', 'bendY', 'axial']);

export function FeaPreviewModal() {
  const state = useStore();
  const { project, derived, analysis, analysing } = state;
  const lc = activeLoadCase(state);
  const u = project.units;
  const L = UNIT_LABEL[u];
  const [field, setField] = useState<PreviewField>('sigma');
  const [showAllPlots, setShowAllPlots] = useState(false);
  const [cam, setCam] = useState({ zoom: 1, panX: 0, panY: 0 });
  const [panning, setPanning] = useState(false);
  const [probe, setProbe] = useState<{ x: number; y: number; rows: [string, string][] } | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dragRef = useRef<{ active: boolean; moved: boolean; startX: number; startY: number; origPanX: number; origPanY: number }>({
    active: false, moved: false, startX: 0, startY: 0, origPanX: 0, origPanY: 0,
  });

  const resetView = () => setCam({ zoom: 1, panX: 0, panY: 0 });

  const values = useMemo(() => {
    if (!analysis || field === 'mesh') return null;
    return stressFieldValues(analysis.stress, field);
  }, [analysis, field]);

  const range = useMemo(() => {
    if (!values) return { vmin: 0, vmax: 1 };
    const { min, max } = stressFieldStats(values);
    return { vmin: min, vmax: max - min < 1e-9 ? min + 1 : max };
  }, [values]);

  const viewTransform = useMemo(() => {
    const w = 560;
    const h = 440;
    const barReserve = field === 'mesh' ? 0 : 96;
    const plotW = w - barReserve;
    const bb = derived.world.length ? bboxOf(derived.world) : { xmin: -100, ymin: -100, xmax: 100, ymax: 100, w: 200, h: 200 };
    const pad = 40;
    const baseScale = Math.min((plotW - pad * 2) / Math.max(bb.w, 1), (h - pad * 2) / Math.max(bb.h, 1));
    const scale = baseScale * cam.zoom;
    const cx = (bb.xmin + bb.xmax) / 2;
    const cy = (bb.ymin + bb.ymax) / 2;
    const tx = plotW / 2 + cam.panX - cx * scale;
    const ty = h / 2 + cam.panY + cy * scale;
    return { w, h, plotW, barReserve, scale, baseScale, tx, ty };
  }, [derived.world, cam, field]);

  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv || !analysis) return;
    const { w, h, plotW, barReserve, scale, tx, ty } = viewTransform;
    const dpr = window.devicePixelRatio || 1;
    cv.width = w * dpr;
    cv.height = h * dpr;
    cv.style.width = `${w}px`;
    cv.style.height = `${h}px`;
    const ctx = cv.getContext('2d');
    if (!ctx) return;

    const toS = (x: number, y: number) => ({ x: tx + x * scale, y: ty - y * scale });

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, w, h);

    // Subtle axes
    const o = toS(0, 0);
    ctx.strokeStyle = '#E2E8F0';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, o.y);
    ctx.lineTo(plotW, o.y);
    ctx.moveTo(o.x, 0);
    ctx.lineTo(o.x, h);
    ctx.stroke();

    const { mesh } = analysis;
    const { vmin, vmax } = range;
    const showMesh = project.reportOptions?.showMeshOnPlots ?? true;
    paintMeshElements(ctx, mesh, (p) => toS(p.x, p.y), values, vmin, vmax, 0.5, showMesh);

    if (barReserve > 0 && values) {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(plotW, 0, barReserve, h);
      const fieldTitle = STRESS_FIELD_DEFS.find((d) => d.key === field)?.label ?? 'Stress';
      drawJetColorbar(ctx, plotW + 10, 26, 16, h - 52, vmin, vmax, `${fieldTitle} (MPa)`, {
        ticks: 13,
        fontSize: 10,
      });
    }

    // Neutral axis and Tension / Compression resultant markers for normal/bending fields
    const res = analysis.stress.resultants;
    if (NORMAL_LIKE.has(field) && res.neutralAxis?.active) {
      const na = res.neutralAxis;
      const p0 = toS(na.p0.x, na.p0.y);
      const p1 = toS(na.p1.x, na.p1.y);
      ctx.save();
      ctx.setLineDash([6, 4]);
      ctx.strokeStyle = '#022B3A';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.lineTo(p1.x, p1.y);
      ctx.stroke();
      ctx.restore();
    }

    if (NORMAL_LIKE.has(field)) {
      const ts = res.tensionCentroid ? toS(res.tensionCentroid.x, res.tensionCentroid.y) : null;
      const cs = res.compressionCentroid ? toS(res.compressionCentroid.x, res.compressionCentroid.y) : null;
      const overlap = ts && cs && Math.abs(ts.x - cs.x) < 110 && Math.abs(ts.y - cs.y) < 18;
      const drawMarker = (pt: { x: number; y: number } | null, label: string, color: string, dyLbl: number) => {
        if (!pt) return;
        const s = toS(pt.x, pt.y);
        ctx.fillStyle = color;
        ctx.strokeStyle = '#FFFFFF';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(s.x, s.y, 5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.font = 'bold 10px ui-monospace, monospace';
        ctx.fillStyle = '#022B3A';
        ctx.fillText(label, s.x + 8, s.y + dyLbl);
      };
      drawMarker(res.tensionCentroid, `T +${fmt(res.netTensionForce, 1)} kN`, '#D32F2F', overlap ? -8 : 3);
      drawMarker(res.compressionCentroid, `C ${fmt(res.netCompressionForce, 1)} kN`, '#1D4ED8', overlap ? 11 : 3);
    }

    // Centroid & Shear Centre
    if (derived.props) {
      const g = toS(derived.props.cx, derived.props.cy);
      ctx.strokeStyle = '#B45309';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(g.x - 6, g.y);
      ctx.lineTo(g.x + 6, g.y);
      ctx.moveTo(g.x, g.y - 6);
      ctx.lineTo(g.x, g.y + 6);
      ctx.stroke();

      const sc = toS(derived.props.cx + analysis.torsion.shearCentre.x, derived.props.cy + analysis.torsion.shearCentre.y);
      ctx.fillStyle = '#7B3FA0';
      ctx.beginPath();
      ctx.arc(sc.x, sc.y, 3.5, 0, Math.PI * 2);
      ctx.fill();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [analysis, derived.props, field, range, values, viewTransform, project.reportOptions?.showMeshOnPlots]);

  if (!analysis) {
    return (
      <div className="py-10 text-center">
        <p className="mb-3 text-sm text-ink/70">No finite element results yet.</p>
        <Btn variant="primary" disabled={!derived.world.length || analysing} onClick={() => void state.runAnalysis()}>
          {analysing ? 'Running FEA…' : 'Generate mesh & run FEA'}
        </Btn>
      </div>
    );
  }

  const f = analysis.stress;
  const r = f.resultants;
  const appliedM = Math.hypot(lc.Mx, lc.My);
  const modelMat = resolveModelMaterial(project);
  const compSummary = stressComponentSummary(f, project.designLimits, modelMat.fy);
  const maxUc = Math.max(0, ...compSummary.map((c) => c.uc));

  const probeAtClient = (clientX: number, clientY: number, el: HTMLCanvasElement) => {
    const rect = el.getBoundingClientRect();
    const sx = ((clientX - rect.left) / rect.width) * viewTransform.w;
    const sy = ((clientY - rect.top) / rect.height) * viewTransform.h;
    const wx = (sx - viewTransform.tx) / viewTransform.scale;
    const wy = (viewTransform.ty - sy) / viewTransform.scale;
    const m = analysis.mesh;
    let best = -1;
    let bd = Infinity;
    for (let i = 0; i < m.nodes.length; i++) {
      const d = (m.nodes[i].x - wx) ** 2 + (m.nodes[i].y - wy) ** 2;
      if (d < bd) {
        bd = d;
        best = i;
      }
    }
    if (best >= 0) {
      const sn = f.sigmaNormal[best];
      setProbe({
        x: m.nodes[best].x,
        y: m.nodes[best].y,
        rows: [
          ['Zone', sn >= 0 ? 'Tension (+)' : 'Compression (−)'],
          ['σ eff (normal)', `${sn.toFixed(2)} MPa`],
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
  };

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { active: true, moved: false, startX: e.clientX, startY: e.clientY, origPanX: cam.panX, origPanY: cam.panY };
    setPanning(true);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = dragRef.current;
    if (!d.active) return;
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    if (Math.hypot(dx, dy) > 3) d.moved = true;
    if (d.moved) {
      const rect = e.currentTarget.getBoundingClientRect();
      const kx = viewTransform.w / Math.max(rect.width, 1);
      const ky = viewTransform.h / Math.max(rect.height, 1);
      setCam((c) => ({ ...c, panX: d.origPanX + dx * kx, panY: d.origPanY + dy * ky }));
    }
  };

  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = dragRef.current;
    d.active = false;
    setPanning(false);
    if (!d.moved) probeAtClient(e.clientX, e.clientY, e.currentTarget);
  };

  const onWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const rect = e.currentTarget.getBoundingClientRect();
    const sx = ((e.clientX - rect.left) / rect.width) * viewTransform.w;
    const sy = ((e.clientY - rect.top) / rect.height) * viewTransform.h;
    const wx = (sx - viewTransform.tx) / viewTransform.scale;
    const wy = (viewTransform.ty - sy) / viewTransform.scale;
    const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
    setCam((c) => {
      const nextZoom = Math.max(0.2, Math.min(30, c.zoom * factor));
      const nextScale = viewTransform.baseScale * nextZoom;
      const bb = derived.world.length ? bboxOf(derived.world) : { xmin: -100, ymin: -100, xmax: 100, ymax: 100, w: 200, h: 200 };
      const cx = (bb.xmin + bb.xmax) / 2;
      const cy = (bb.ymin + bb.ymax) / 2;
      const nextTx = sx - wx * nextScale;
      const nextTy = sy + wy * nextScale;
      return {
        zoom: nextZoom,
        panX: nextTx - viewTransform.w / 2 + cx * nextScale,
        panY: nextTy - viewTransform.h / 2 - cy * nextScale,
      };
    });
  };

  return (
    <div className="grid grid-cols-[560px_1fr] gap-4">
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-1">
          {STRESS_FIELD_DEFS.slice(0, 11).map((d) => (
            <Btn key={d.key} size="sm" variant={!showAllPlots && field === d.key ? 'primary' : 'default'} onClick={() => { setShowAllPlots(false); setField(d.key); }}>
              {d.shortLabel}
            </Btn>
          ))}
          <Btn size="sm" variant={!showAllPlots && field === 'mesh' ? 'primary' : 'default'} onClick={() => { setShowAllPlots(false); setField('mesh'); }}>
            Mesh
          </Btn>
          <Btn size="sm" variant={showAllPlots ? 'primary' : 'default'} onClick={() => setShowAllPlots((v) => !v)} title="Show contour thumbnails for all 11 stress components at once">
            {showAllPlots ? 'Single plot' : 'All stress plots'}
          </Btn>
        </div>
        {showAllPlots ? (
          <div className="grid max-h-[480px] grid-cols-3 gap-2 overflow-y-auto rounded border border-line bg-bg/40 p-2">
            {compSummary.map((row) => (
              <MiniPlotCard
                key={row.key}
                mesh={analysis.mesh}
                world={derived.world}
                values={stressFieldValues(f, row.key)}
                title={row.shortLabel}
                min={row.min}
                max={row.max}
                uc={row.uc}
                pass={row.pass}
                active={field === row.key}
                onSelect={() => { setField(row.key); setShowAllPlots(false); }}
              />
            ))}
          </div>
        ) : (
        <div className="relative overflow-hidden rounded border border-line bg-white">
          <div className="flex items-center justify-between border-b border-line bg-bg/70 px-2 py-1 text-[10px]">
            <span className="font-medium text-ink/70">Drag to pan · Scroll to zoom · Click to probe</span>
            <div className="flex items-center gap-1">
              <span className="font-mono text-ink/55">{Math.round(cam.zoom * 100)}%</span>
              <Btn size="sm" onClick={() => setCam((c) => ({ ...c, zoom: Math.max(0.2, c.zoom / 1.25) }))} title="Zoom out">−</Btn>
              <Btn size="sm" onClick={() => setCam((c) => ({ ...c, zoom: Math.min(30, c.zoom * 1.25) }))} title="Zoom in">+</Btn>
              <Btn size="sm" onClick={resetView} title="Reset view to fit section">Reset fit</Btn>
            </div>
          </div>
          <canvas
            ref={canvasRef}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onWheel={onWheel}
            className={`block touch-none ${panning ? 'cursor-grabbing' : 'cursor-crosshair'}`}
          />
          <div className="flex items-center justify-between border-t border-line bg-bg px-2 py-1 text-[10px] text-ink/60">
            <span>Dashed = Neutral Axis · + = Centroid · ● = Shear Centre</span>
          </div>
        </div>
        )}
        {probe && (
          <div className="rounded border border-line bg-bg/60 p-2 text-2xs">
            <div className="mb-1 flex items-center justify-between">
              <span className="font-semibold text-navy">
                Probe at ({fmt(len(probe.x, u), 2)}, {fmt(len(probe.y, u), 2)} {L})
              </span>
              <button className="text-ink/40 hover:text-ink" onClick={() => setProbe(null)}>✕</button>
            </div>
            <div className="grid grid-cols-2 gap-x-4">
              {probe.rows.map(([k, v]) => (
                <Row key={k} label={k} value={v} />
              ))}
            </div>
          </div>
        )}
      </div>

      <div className="space-y-3">
        <div className="rounded border border-line p-2">
          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-1.5">
            <span className="text-3xs font-semibold uppercase tracking-wide text-navy">Active Load Case</span>
            <div className="flex flex-wrap items-center gap-1">
              <Select
                className="!w-auto"
                value={lc.id}
                onChange={(v) => state.setLoadCase(v)}
                options={project.loadCases.map((l) => ({ value: l.id, label: l.name }))}
              />
              <input
                type="text"
                value={lc.name}
                onChange={(e) => state.updateLoadCase(lc.id, { name: e.target.value })}
                aria-label="Load case name"
                className="w-24 rounded border border-line bg-white px-1.5 py-0.5 text-2xs text-ink outline-none focus:border-teal"
              />
              <Btn size="sm" onClick={state.addLoadCase} title="Add Load Case">+</Btn>
              <Btn
                size="sm"
                disabled={project.loadCases.length <= 1}
                onClick={() => state.removeLoadCase(lc.id)}
                title={project.loadCases.length <= 1 ? 'At least one load case is required' : `Remove ${lc.name}`}
                className="text-red-600"
              >
                −
              </Btn>
              <Btn size="sm" variant="primary" onClick={() => exportPdf(useStore.getState())}>
                Export PDF
              </Btn>
            </div>
          </div>
          <div className="grid grid-cols-3 gap-1.5">
            {([
              ['N', 'Axial N (kN)'],
              ['Mx', 'Moment Mx (kNm)'],
              ['My', 'Moment My (kNm)'],
              ['Vx', 'Shear Vx (kN)'],
              ['Vy', 'Shear Vy (kN)'],
              ['T', 'Torque T (kNm)'],
            ] as const).map(([k, label]) => (
              <Field key={k} label={label}>
                <NumberInput value={lc[k]} step={k.startsWith('M') || k === 'T' ? 5 : 10} onChange={(v) => state.updateLoadCase(lc.id, { [k]: v } as never)} />
              </Field>
            ))}
          </div>
          <div className="mt-2 flex flex-wrap items-end gap-2 border-t border-line/70 pt-2">
            <div className="w-36">
              <Field label="Element Type">
                <Select
                  value={project.mesh.elementType ?? 'tri'}
                  onChange={(v) => state.setMesh({ elementType: v as 'tri' | 'quad' })}
                  options={[
                    { value: 'tri', label: 'Triangular (T3)' },
                    { value: 'quad', label: 'Quadrilateral (Q4)' },
                  ]}
                />
              </Field>
            </div>
            <div className="w-28">
              <Field label={`Mesh Size (${L})`}>
                <NumberInput
                  value={len(project.mesh.targetSize, u)}
                  onChange={(v) => state.setMesh({ targetSize: Math.max(0.2, toMm(v, u)) })}
                  min={0.2}
                  step={1}
                  suffix={L}
                />
              </Field>
            </div>
            <label className="mb-1 flex items-center gap-1.5 text-3xs text-ink/80">
              <input
                type="checkbox"
                checked={project.mesh.boundaryRefine}
                onChange={(e) => state.setMesh({ boundaryRefine: e.target.checked })}
                className="accent-teal"
              />
              Refine Bounds
            </label>
            <div className="flex-1" />
            <Btn size="sm" variant="primary" onClick={() => void state.runAnalysis()} disabled={analysing}>
              {analysing ? 'Meshing…' : 'Re-mesh & Run'}
            </Btn>
          </div>
        </div>

        <div className="rounded border border-teal/40 bg-accent/10 p-2">
          <div className="mb-1 flex items-center justify-between">
            <span className="text-3xs font-semibold uppercase tracking-wide text-navy">Net Compression &amp; Tension (Bending + Axial)</span>
            <Pill tone="ok">∫σ dA check</Pill>
          </div>
          <div className="grid grid-cols-2 gap-x-4">
            <Row label="Direct Axial Force N" value={fmt(r.axialForce, 3)} unit="kN" />
            <Row label="Force Balance (T + C)" value={fmt(r.netForceSum, 3)} unit={`kN (N=${fmt(lc.N, 1)})`} />
            <Row label="Induced Bending X (T_bx / C_bx)" value={`+${fmt(r.bendXTensionForce, 2)} / ${fmt(r.bendXCompressionForce, 2)}`} unit={`kN (zx=${fmt(len(r.bendXLeverArm, u), 1)} ${L})`} />
            <Row label="Induced Bending Y (T_by / C_by)" value={`+${fmt(r.bendYTensionForce, 2)} / ${fmt(r.bendYCompressionForce, 2)}`} unit={`kN (zy=${fmt(len(r.bendYLeverArm, u), 1)} ${L})`} />
            <Row label="Net Tension Force T" value={`+${fmt(r.netTensionForce, 3)}`} unit="kN" />
            <Row label="Net Compression Force C" value={fmt(r.netCompressionForce, 3)} unit="kN" />
            <Row label="Internal Lever Arm z" value={fmt(len(r.leverArm, u), 2)} unit={L} />
            <Row label="Tension / Comp Area" value={`${fmt(areaU(r.netTensionArea, u), 2)} / ${fmt(areaU(r.netCompressionArea, u), 2)}`} unit={`${L}²`} />
            <Row label="Total Bending Couple T_b" value={fmt(r.bendTensionForce, 3)} unit="kN" />
            <Row label="Moment Couple Check" value={fmt(r.bendCouple, 3)} unit={`kNm (|M|=${fmt(appliedM, 2)})`} />
          </div>
          <p className="mt-1 text-[10px] text-ink/60">
            Positive σ is tension (+T); negative σ is compression (−C). Under pure bending (N = 0), |T| = |C| and T·z balances the resultant applied bending moment.
          </p>
        </div>

        <div className="rounded border border-line p-2">
          <div className="mb-1 flex items-center justify-between gap-2">
            <span className="text-3xs font-semibold uppercase tracking-wide text-navy" title={modelMat.label}>
              Stress Components &amp; UC — {modelMat.governingMat.name} (fy = {modelMat.fy} MPa)
            </span>
            <div className="flex items-center gap-1.5">
              <Pill tone={maxUc <= 1 + 1e-9 ? 'ok' : 'error'}>Max UC {maxUc.toFixed(2)}</Pill>
              <Btn size="sm" onClick={() => state.setModal('settings')} title="Configure AISC-360 or custom allowable limits">Limits</Btn>
            </div>
          </div>
          <div className="max-h-56 overflow-y-auto rounded border border-line/70">
            <table className="w-full text-left font-mono text-3xs">
              <thead className="sticky top-0 bg-bg text-ink/60">
                <tr>
                  <th className="px-2 py-1 font-semibold">Stress component</th>
                  <th className="px-1.5 py-1 text-right font-semibold">Min</th>
                  <th className="px-1.5 py-1 text-right font-semibold">Max</th>
                  <th className="px-1.5 py-1 text-right font-semibold">Peak |·|</th>
                  <th className="px-1.5 py-1 text-right font-semibold">Allow</th>
                  <th className="px-1.5 py-1 text-right font-semibold">UC</th>
                </tr>
              </thead>
              <tbody>
                {compSummary.map((row) => (
                  <tr
                    key={row.key}
                    onClick={() => { setField(row.key); setShowAllPlots(false); }}
                    className={`cursor-pointer border-t border-line/50 hover:bg-accent/25 ${field === row.key ? 'bg-teal/15 font-semibold text-navy' : 'text-ink/85'}`}
                  >
                    <td className="px-2 py-0.5 font-sans">{row.label}</td>
                    <td className="px-1.5 py-0.5 text-right">{fmt(row.min, 2)}</td>
                    <td className="px-1.5 py-0.5 text-right">{fmt(row.max, 2)}</td>
                    <td className="px-1.5 py-0.5 text-right">{fmt(row.absMax, 2)}</td>
                    <td className="px-1.5 py-0.5 text-right text-ink/65">{fmt(row.allowable, 1)}</td>
                    <td className={`px-1.5 py-0.5 text-right font-semibold ${row.pass ? 'text-emerald-700' : 'text-red-600'}`}>
                      {row.uc.toFixed(2)} {row.pass ? 'OK' : 'FAIL'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-0.5 font-mono text-3xs text-ink/65">
            <span>Mesh {analysis.stats.nodeCount}n / {analysis.stats.elementCount}e ({analysis.stats.quadCount}q / {analysis.stats.triCount}t)</span>
            <span>J = {fmt(inertiaU(analysis.torsion.J, u), 4)} {L}⁴</span>
            <span>Cw = {fmt(warpU(analysis.torsion.Cw, u), 4)} {L}⁶</span>
            <span>Min ∠ {analysis.stats.minAngle.toFixed(1)}°</span>
          </div>
        </div>
      </div>
    </div>
  );
}

function MiniPlotCard({
  mesh, world, values, title, min, max, uc, pass, active, onSelect,
}: {
  mesh: Mesh; world: PolySet; values: Float64Array; title: string; min: number; max: number; uc: number; pass: boolean; active: boolean; onSelect: () => void;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const cv = ref.current;
    if (!cv) return;
    const w = 260;
    const h = 190;
    cv.width = w;
    cv.height = h;
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    const vmax = max - min < 1e-9 ? min + 1 : max;
    const rendered = renderScientificStressPlotCanvas(mesh, world, values, min, vmax, {
      width: w,
      height: h,
      colorbarTitle: 'MPa',
      showMesh: true,
    });
    ctx.drawImage(rendered, 0, 0);
  }, [mesh, world, values, min, max]);

  return (
    <button
      type="button"
      onClick={onSelect}
      className={`flex flex-col rounded border p-1.5 text-left transition-colors hover:border-teal ${active ? 'border-teal bg-teal/5 ring-1 ring-teal' : 'border-line bg-white'}`}
    >
      <div className="mb-1 flex w-full items-center justify-between gap-1 text-[10px]">
        <span className="truncate font-semibold text-navy">{title}</span>
        <span className={`font-mono font-semibold ${pass ? 'text-emerald-700' : 'text-red-600'}`}>UC {uc.toFixed(2)}</span>
      </div>
      <canvas ref={ref} className="block w-full rounded border border-line/50" />
      <div className="mt-1 flex w-full justify-between font-mono text-[9px] text-ink/60">
        <span>{fmt(min, 1)}</span>
        <span>{fmt(max, 1)} MPa</span>
      </div>
    </button>
  );
}
