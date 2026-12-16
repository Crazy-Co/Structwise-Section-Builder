/** Right sidebar: contextual properties of the selection, plus project and view settings. */
import { useEffect, useState } from 'react';
import { Combine, Pencil } from 'lucide-react';
import { useStore, activeComponent } from '../store';
import { Section, Btn, NumberInput, TextInput, Select, Field, Row, Pill, AlignBar } from './ui';
import { templateById } from '../../core/geometry/shapes';
import { computeProperties } from '../../core/props/properties';
import {
  applyTransform,
  centrePolySet,
  cleanPolySet,
  localToWorldPoint,
  recenterGeometryWithTransform,
  scalePolySet,
  setRingEdgeLength,
  setRingVertex,
  sharedCornerOfEdges,
  worldToLocalPoint,
} from '../../core/geometry/ops';
import { bboxOf, strokePath, vdist } from '../../core/geometry/poly';
import { fmt, len, area as areaU, inertia as inertiaU, modulus as modulusU, UNIT_LABEL, toMm, UNIT_FACTOR } from '../format';

export function RightPanel({ width = 300 }: { width?: number }) {
  const state = useStore();
  const { project, selection, derived } = state;
  const comp = activeComponent(state);
  const u = project.units;
  const L = UNIT_LABEL[u];

  return (
    <aside className="flex h-full shrink-0 flex-col overflow-y-auto border-l border-line bg-white" style={{ width }}>
      <div className="sticky top-0 z-10 flex items-center justify-between border-b border-line bg-bg px-3 py-1.5">
        <span className="text-2xs font-semibold uppercase tracking-wide text-navy">
          {comp ? 'Component Properties' : selection.length > 1 ? 'Multiple Selection' : 'Project & View'}
        </span>
        {comp && <Pill>{templateLabel(comp)}</Pill>}
      </div>

      {comp && <ComponentPanel />}
      {!comp && selection.length > 1 && (() => {
        const selectedComps = selection.map((id) => project.components.find((c) => c.id === id)).filter((c): c is NonNullable<typeof c> => !!c);
        const groupIds = new Set(selectedComps.map((c) => c.groupId).filter(Boolean));
        const activeGroup = groupIds.size === 1 ? (project.groups ?? []).find((g) => g.id === [...groupIds][0]) : null;
        return (
          <div className="space-y-2 p-3">
            <p className="text-2xs font-medium text-ink">{selection.length} components selected</p>
            {activeGroup && (
              <Field label="Group name">
                <TextInput value={activeGroup.name} onChange={(v) => state.renameGroup(activeGroup.id, v)} />
              </Field>
            )}
            <div className="space-y-0.5 rounded border border-line bg-bg/50 p-1.5 text-3xs">
              {selection.map((id, idx) => {
                const c = project.components.find((x) => x.id === id);
                if (!c) return null;
                return (
                  <div key={id} className="flex items-center justify-between gap-1">
                    <span className="truncate text-ink/80">{idx + 1}. {c.name}</span>
                    {idx === 0 && <span className="rounded bg-teal/15 px-1 text-[9px] font-semibold text-teal">base</span>}
                  </div>
                );
              })}
            </div>
          <div className="flex gap-1">
            <Btn size="sm" className="flex-1" onClick={() => state.duplicateComponents(selection)} title="Ctrl+D">Duplicate</Btn>
            <Btn size="sm" onClick={() => state.copyComponents(selection)} title="Ctrl+C">Copy</Btn>
            <Btn size="sm" variant="danger" className="flex-1" onClick={() => state.removeComponents(selection)} title="Delete">Delete</Btn>
          </div>
          </div>
        );
      })()}
      {!comp && selection.length === 0 && <ProjectPanel />}

      <Section title="Geometry Operations" defaultOpen icon={<Combine size={13} />}>
        <div className="grid grid-cols-2 gap-1">
          <Btn size="sm" disabled={selection.length < 2} onClick={() => state.applyBoolean('union')}>Union</Btn>
          <Btn size="sm" disabled={selection.length < 2} onClick={() => state.applyBoolean('intersect')}>Intersection</Btn>
          <Btn size="sm" disabled={selection.length < 2} onClick={() => state.applyBoolean('difference')}>Difference</Btn>
          <Btn size="sm" disabled={selection.length < 2} onClick={() => state.applyBoolean('xor')}>Exclude</Btn>
          <Btn size="sm" disabled={selection.length < 1} onClick={() => state.applyBoolean('split')}>Split</Btn>
          <div className="grid grid-cols-2 gap-1">
            <Btn size="sm" disabled={selection.length < 1} onClick={() => state.mirrorComponents(selection, 'x')}>Flip X</Btn>
            <Btn size="sm" disabled={selection.length < 1} onClick={() => state.mirrorComponents(selection, 'y')}>Flip Y</Btn>
          </div>
          <Btn size="sm" disabled={selection.length < 2} onClick={() => state.groupSelection()} title="Ctrl+G">Group</Btn>
          <Btn
            size="sm"
            disabled={!selection.some((id) => project.components.find((c) => c.id === id)?.groupId)}
            onClick={() => state.ungroupSelection()}
            title="Ctrl+Shift+G"
          >
            Ungroup
          </Btn>
        </div>
        <div className="space-y-1 pt-1">
          <span className="block text-[10px] font-semibold uppercase tracking-wide text-ink/45">Align</span>
          <AlignBar disabled={selection.length < 1} single={selection.length === 1} onAlign={state.alignSelection} />
        </div>
        <p className="text-3xs leading-snug text-ink/45">Select 2+ components (Shift+click on canvas or tree; first selected is the base for Difference).</p>
      </Section>

      <ComponentTree />

      <div className="mt-auto border-t border-line">
        <Section title="Canvas display" defaultOpen>
          <Field label={`Grid step (${L})`}>
            <NumberInput value={len(state.gridStep, u)} onChange={(v) => state.setGridStep(Math.max(0.01, toMm(v, u)))} min={0.01} step={1} suffix={L} />
          </Field>
          <div>
            <div className="mb-1 text-3xs font-medium text-ink/65">Snap targets</div>
            <div className="grid grid-cols-2 gap-x-2 gap-y-1 text-2xs text-ink/80">
              {(
                [
                  ['endpoints', 'Nodes'],
                  ['midpoints', 'Midpoints'],
                  ['edges', 'Edges'],
                  ['centroid', 'Centroid'],
                  ['align', 'X/Y align'],
                  ['grid', 'Grid'],
                ] as const
              ).map(([k, lbl]) => (
                <label key={k} className="flex items-center gap-1.5 select-none">
                  <input
                    type="checkbox"
                    checked={state.snapOptions[k]}
                    onChange={() => state.toggleSnapOption(k)}
                    disabled={!state.show.snap}
                    className="accent-teal"
                  />
                  <span className={state.show.snap ? '' : 'opacity-45'}>{lbl}</span>
                </label>
              ))}
            </div>
          </div>
          <div className="grid grid-cols-3 gap-1">
            <Btn size="sm" onClick={() => window.dispatchEvent(new Event('sw:fit'))}>Fit</Btn>
            <Btn size="sm" onClick={() => state.setCanvas({ scale: state.canvas.scale * 1.25 })}>Zoom +</Btn>
            <Btn size="sm" onClick={() => state.setCanvas({ scale: state.canvas.scale / 1.25 })}>Zoom −</Btn>
          </div>
        </Section>
      </div>
    </aside>
  );
}

function templateLabel(c: ReturnType<typeof activeComponent>): string {
  if (!c) return '';
  if (c.source.kind === 'template') return templateById(c.source.template).name;
  if (c.source.kind === 'database') return `DB ${c.source.designation}`;
  if (c.source.kind === 'custom') return c.source.label;
  return 'imported';
}

function ComponentPanel() {
  const state = useStore();
  const { project, selection } = state;
  const comp = activeComponent(state)!;
  const u = project.units;
  const L = UNIT_LABEL[u];
  const tpl = comp.source.kind === 'template' ? templateById(comp.source.template) : null;
  const params = comp.source.kind === 'template' ? comp.source.params : {};
  const errors = tpl ? tpl.validate(params) : [];
  const world = applyTransform(comp.geometry, comp.transform);
  const cp = computeProperties(world);
  const bb = bboxOf(world);
  const cg = state.derived.comps.find((c) => c.id === comp.id);
  const cat = comp.catalogue;

  const compGroup = comp.groupId ? (project.groups ?? []).find((g) => g.id === comp.groupId) : null;

  return (
    <div className="space-y-2 p-3">
      <Field label="Name">
        <TextInput value={comp.name} onChange={(v) => state.updateComponent(comp.id, { name: v })} />
      </Field>
      {compGroup && (
        <Field label="Group name">
          <TextInput value={compGroup.name} onChange={(v) => state.renameGroup(compGroup.id, v)} />
        </Field>
      )}
      <div className="grid grid-cols-[1fr_auto] gap-1">
        <Field label="Material">
          <Select
            value={comp.materialId}
            onChange={(v) => state.updateComponent(comp.id, { materialId: v })}
            options={project.materials.map((m) => ({ value: m.id, label: m.name }))}
          />
        </Field>
        <Field label="Colour">
          <input
            type="color"
            value={comp.color}
            onChange={(e) => state.updateComponent(comp.id, { color: e.target.value })}
            className="h-[26px] w-10 rounded border border-line bg-white"
          />
        </Field>
      </div>
      <div className="flex gap-1">
        <label className="flex flex-1 items-center gap-1 rounded border border-line px-1.5 py-1 text-3xs">
          <input type="checkbox" checked={comp.visible} onChange={(e) => state.updateComponent(comp.id, { visible: e.target.checked })} className="accent-teal" />
          Visible
        </label>
        <label className="flex flex-1 items-center gap-1 rounded border border-line px-1.5 py-1 text-3xs">
          <input type="checkbox" checked={comp.locked} onChange={(e) => state.updateComponent(comp.id, { locked: e.target.checked })} className="accent-teal" />
          Locked
        </label>
      </div>

      {tpl && (
        <div className="rounded border border-line">
          <div className="border-b border-line bg-bg px-2 py-1 text-3xs font-semibold uppercase tracking-wide text-navy">{tpl.name} — Dimensions</div>
          <div className="grid grid-cols-2 gap-1.5 p-2">
            {tpl.params.map((p) => {
              const isAngle = p.unit === 'angle';
              const unitText = isAngle ? '°' : L;
              const rawVal = params[p.key] ?? (p.key === 'r1' ? params.r : undefined) ?? p.def;
              return (
                <Field key={p.key} label={`${p.label} (${unitText})`}>
                  <NumberInput
                    value={isAngle ? rawVal : len(rawVal, u)}
                    min={p.min}
                    step={p.step}
                    suffix={unitText}
                    onChange={(v) => {
                      const next = { ...params, [p.key]: isAngle ? v : toMm(v, u) };
                      if (!tpl.validate(next).length) state.updateComponentParams(comp.id, next);
                    }}
                  />
                </Field>
              );
            })}
          </div>
          {errors.length > 0 && (
            <div className="border-t border-amber-200 bg-amber-50 px-2 py-1 text-3xs text-amber-800">
              {errors.map((e) => <div key={e}>• {e}</div>)}
            </div>
          )}
        </div>
      )}

      {!tpl && (
        <div className="rounded border border-line">
          <div className="border-b border-line bg-bg px-2 py-1 text-3xs font-semibold uppercase tracking-wide text-navy">Envelope Dimensions</div>
          <div className="grid grid-cols-2 gap-1.5 p-2">
            <Field label={`Width (${L})`}>
              <NumberInput
                value={len(bboxOf(comp.geometry).w, u)}
                min={0.1}
                step={1}
                suffix={L}
                onChange={(v) => {
                  const localBb = bboxOf(comp.geometry);
                  if (localBb.w <= 1e-6 || v <= 0) return;
                  const rec = recenterGeometryWithTransform(scalePolySet(comp.geometry, toMm(v, u) / localBb.w, 1), comp.transform);
                  state.pushHistory();
                  state.updateComponent(comp.id, { geometry: rec.geometry, transform: rec.transform });
                }}
              />
            </Field>
            <Field label={`Height (${L})`}>
              <NumberInput
                value={len(bboxOf(comp.geometry).h, u)}
                min={0.1}
                step={1}
                suffix={L}
                onChange={(v) => {
                  const localBb = bboxOf(comp.geometry);
                  if (localBb.h <= 1e-6 || v <= 0) return;
                  const rec = recenterGeometryWithTransform(scalePolySet(comp.geometry, 1, toMm(v, u) / localBb.h), comp.transform);
                  state.pushHistory();
                  state.updateComponent(comp.id, { geometry: rec.geometry, transform: rec.transform });
                }}
              />
            </Field>
          </div>
        </div>
      )}

      {!tpl && comp.source.kind === 'custom' && <CustomGeometryPanel comp={comp} />}

      {!comp.locked && (comp.geometry[0]?.[0]?.length ?? 0) >= 3 && (comp.geometry[0]?.[0]?.length ?? 0) <= 80 && (
        <CornerSmoothPanel comp={comp} />
      )}

      <div className="rounded border border-line">
        <div className="border-b border-line bg-bg px-2 py-1 text-3xs font-semibold uppercase tracking-wide text-navy">Position &amp; Orientation</div>
        <div className="grid grid-cols-2 gap-1.5 p-2">
          <Field label={`Offset X (${L})`}>
            <NumberInput value={len(comp.transform.dx, u)} step={1} suffix={L} onChange={(v) => state.updateTransform(comp.id, { dx: toMm(v, u) })} />
          </Field>
          <Field label={`Offset Y (${L})`}>
            <NumberInput value={len(comp.transform.dy, u)} step={1} suffix={L} onChange={(v) => state.updateTransform(comp.id, { dy: toMm(v, u) })} />
          </Field>
          <Field label="Rotation (deg)">
            <NumberInput value={comp.transform.rot} step={1} suffix="°" onChange={(v) => state.updateTransform(comp.id, { rot: v })} />
          </Field>
        </div>
      </div>

      <div className="rounded border border-line">
        <div className="border-b border-line bg-bg px-2 py-1 text-3xs font-semibold uppercase tracking-wide text-navy">Component Properties (Computed)</div>
        <div className="px-2 py-1">
          <Row label="Area" value={fmt(areaU(cp.area, u), 4)} unit={`${L}²`} />
          <Row label="Ixx" value={fmt(inertiaU(cp.Ix, u), 4)} unit={`${L}⁴`} />
          <Row label="Iyy" value={fmt(inertiaU(cp.Iy, u), 4)} unit={`${L}⁴`} />
          <Row label="Width × Height" value={`${fmt(len(bb.w, u), 2)} × ${fmt(len(bb.h, u), 2)}`} unit={L} />
          <Row label="Net Area After Overlaps" value={cg ? fmt(areaU(cg.net.reduce((a, reg) => a + Math.abs(reg.reduce((b, r) => b + ringArea(r), 0)), 0), u), 4) : '—'} unit={`${L}²`} />
        </div>
      </div>

      {cat && (
        <div className="rounded border border-line">
          <div className="border-b border-line bg-bg px-2 py-1 text-3xs font-semibold uppercase tracking-wide text-navy">Catalogue vs generated geometry</div>
          <div className="px-2 py-1">
            <Row label="Published area" value={fmt(areaU(cat.A, u), 4)} unit={`${L}²`} />
            <Row label="Generated area" value={fmt(areaU(cp.area, u), 4)} unit={`${L}²`} />
            <Row label="Difference" value={`${(((cp.area / cat.A) - 1) * 100).toFixed(2)} %`} />
            <Row label="Published Ixx" value={fmt(inertiaU(cat.Ix, u), 4)} unit={`${L}⁴`} />
            <Row label="Generated Ixx" value={fmt(inertiaU(cp.Ix, u), 4)} unit={`${L}⁴`} />
            <Row label="Published J" value={cat.J ? fmt(inertiaU(cat.J, u), 4) : '—'} unit={`${L}⁴`} />
            <Row label="Published Cw" value={cat.Cw ? fmt(cat.Cw * UNIT_FACTOR[u] ** 6, 4) : '—'} unit={`${L}⁶`} />
          </div>
          <div className="border-t border-line bg-bg/60 px-2 py-1 text-3xs leading-snug text-ink/50">
            The catalogue values are the published section properties. The generated outline is a modelling approximation (fillets and tapers are simplified), so its computed properties differ slightly — always check against the source standard before design use.
          </div>
        </div>
      )}

      <div className="flex gap-1">
        <Btn size="sm" className="flex-1" onClick={() => state.duplicateComponents([comp.id])}>Duplicate</Btn>
        <Btn size="sm" variant="danger" className="flex-1" onClick={() => state.removeComponents([comp.id])}>Delete</Btn>
      </div>
    </div>
  );
}

function CornerSmoothPanel({ comp }: { comp: NonNullable<ReturnType<typeof activeComponent>> }) {
  const state = useStore();
  const u = state.project.units;
  const L = UNIT_LABEL[u];
  const ring = comp.geometry[0]?.[0] ?? [];
  const n = ring.length;
  const [mode, setMode] = useState<'fillet' | 'chamfer'>('fillet');
  const [sizeDisp, setSizeDisp] = useState(len(5, u));
  const [err, setErr] = useState<string | null>(null);

  const pairedCorner =
    state.selectedEdges.length === 2 ? sharedCornerOfEdges(n, state.selectedEdges[0], state.selectedEdges[1]) : null;
  const activeIdx = ((state.selectedCorner ?? pairedCorner ?? 0) % n + n) % n;

  const apply = () => {
    const mm = toMm(sizeDisp, u);
    if (!Number.isFinite(mm) || mm <= 0) {
      setErr('Enter a positive size.');
      return;
    }
    if (!state.applyCornerSmooth(comp.id, activeIdx, mode, mm)) {
      setErr('Size is too large or self-intersects.');
      return;
    }
    setErr(null);
  };

  return (
    <div className="rounded border border-line">
      <div className="flex items-center justify-between gap-1 border-b border-line bg-bg px-2 py-1">
        <span className="text-3xs font-semibold uppercase tracking-wide text-navy">Corner Fillet / Chamfer</span>
        <div className="flex overflow-hidden rounded border border-line text-[9px] font-semibold">
          {(['fillet', 'chamfer'] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => { setMode(m); setErr(null); }}
              className={`px-1.5 py-0.5 capitalize ${mode === m ? 'bg-teal text-white' : 'bg-white text-ink/70 hover:bg-bg'}`}
            >
              {m}
            </button>
          ))}
        </div>
      </div>
      <div className="space-y-1.5 p-2">
        <Field label="Corner / Adjacent Edge Pair">
          <Select
            value={String(activeIdx)}
            onChange={(v) => {
              state.setSelectedCorner(Number(v));
              state.setSelectedEdges([]);
              setErr(null);
            }}
            options={ring.map((_, i) => {
              const prevEdge = ((i - 1 + n) % n) + 1;
              return { value: String(i), label: `V${i + 1} (E${prevEdge}–E${i + 1})` };
            })}
          />
        </Field>
        <div className="flex items-end gap-1">
          <div className="flex-1">
            <Field label={`${mode === 'fillet' ? 'Radius' : 'Chamfer'} (${L})`}>
              <NumberInput value={sizeDisp} min={0.01} step={1} suffix={L} onChange={(v) => { setSizeDisp(v); setErr(null); }} />
            </Field>
          </div>
          <Btn size="sm" variant="primary" onClick={apply}>Apply</Btn>
        </div>
        {err && <div className="text-[10px] text-red-600">{err}</div>}
        <p className="text-[10px] leading-snug text-ink/45">
          Click a corner in Node mode (2) or Shift+click two adjacent edges in Edge mode (3).
        </p>
      </div>
    </div>
  );
}

function CustomGeometryPanel({ comp }: { comp: NonNullable<ReturnType<typeof activeComponent>> }) {
  const state = useStore();
  const u = state.project.units;
  const L = UNIT_LABEL[u];
  const coordMode = state.coordMode;
  const ring = comp.geometry[0]?.[0] ?? [];
  const paths = comp.source.kind === 'custom' ? comp.source.paths : undefined;
  const [showVerts, setShowVerts] = useState(ring.length <= 12);

  const commitRing = (nextRing: { x: number; y: number }[]) => {
    const nextPoly = comp.geometry.map((reg, ri) => (ri === 0 ? reg.map((r, rgi) => (rgi === 0 ? nextRing : r)) : reg));
    const rec = recenterGeometryWithTransform(nextPoly, comp.transform);
    state.pushHistory();
    state.updateComponent(comp.id, { geometry: rec.geometry, transform: rec.transform });
  };

  return (
    <div className="rounded border border-line">
      <div className="flex items-center justify-between gap-1 border-b border-line bg-bg px-2 py-1">
        <span className="text-3xs font-semibold uppercase tracking-wide text-navy">Custom sides &amp; vertices</span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => state.toggleCoordMode()}
            title="Switch vertex & canvas dimension reference (Shift+Alt)"
            className={`rounded px-1.5 py-0.5 text-[9px] font-semibold uppercase ${
              coordMode === 'global' ? 'bg-amber-100 text-amber-900' : 'bg-purple-100 text-purple-900'
            }`}
          >
            {coordMode}
          </button>
          {ring.length >= 3 && ring.length <= 24 && (
            <button
              type="button"
              onClick={() => setShowVerts((v) => !v)}
              className="text-[10px] font-medium text-teal hover:underline"
            >
              {showVerts ? 'Hide' : `Pts (${ring.length})`}
            </button>
          )}
        </div>
      </div>
      <div className="space-y-2 p-2">
        {paths && paths.length > 0 && (
          <Field label={`Path thickness t (${L})`}>
            <NumberInput
              value={len(paths[0].thickness, u)}
              min={0.1}
              step={1}
              suffix={L}
              onChange={(v) => {
                if (v <= 0 || comp.source.kind !== 'custom') return;
                const t = toMm(v, u);
                const pts = paths[0].points;
                const rebuilt = cleanPolySet(strokePath(pts, t, false));
                const centered = centrePolySet(rebuilt);
                state.pushHistory();
                state.updateComponent(comp.id, {
                  geometry: centered.geometry,
                  source: { ...comp.source, paths: [{ points: pts, thickness: t }] },
                });
              }}
            />
          </Field>
        )}

        {ring.length >= 3 && ring.length <= 24 ? (
          <>
            <div className="grid grid-cols-2 gap-1.5">
              {ring.map((p, i) => {
                const q = ring[(i + 1) % ring.length];
                const edgeLen = vdist(p, q);
                return (
                  <Field key={`edge-${i}`} label={`Side s${i + 1} (${L})`}>
                    <NumberInput
                      value={len(edgeLen, u)}
                      min={0.1}
                      step={1}
                      suffix={L}
                      onChange={(v) => {
                        if (v <= 0) return;
                        const res = setRingEdgeLength(comp.geometry, i, toMm(v, u), comp.transform);
                        state.pushHistory();
                        state.updateComponent(comp.id, { geometry: res.geometry, transform: res.transform });
                      }}
                    />
                  </Field>
                );
              })}
            </div>
            {showVerts && (
              <div className="max-h-48 space-y-1 overflow-y-auto border-t border-line pt-1.5">
                <div className="flex items-center justify-between text-[10px] text-ink/50">
                  <span>{coordMode === 'global' ? `Global (X, Y) from origin (${L})` : `Relative (ΔX, ΔY) from prev pt (${L})`}</span>
                </div>
                {ring.map((pt, i) => {
                  const prevWorld = i > 0 ? localToWorldPoint(ring[i - 1], comp.transform) : { x: comp.transform.dx, y: comp.transform.dy };
                  const curWorld = localToWorldPoint(pt, comp.transform);
                  const dispX = coordMode === 'global' ? curWorld.x : curWorld.x - prevWorld.x;
                  const dispY = coordMode === 'global' ? curWorld.y : curWorld.y - prevWorld.y;
                  return (
                    <div key={`v-${i}`} className="flex items-center gap-1">
                      <span className="w-5 font-mono text-[10px] text-ink/50">V{i + 1}</span>
                      <NumberInput
                        value={len(dispX, u)}
                        step={1}
                        onChange={(v) => {
                          const targetWorld = coordMode === 'global' ? { x: toMm(v, u), y: curWorld.y } : { x: prevWorld.x + toMm(v, u), y: curWorld.y };
                          const localPt = worldToLocalPoint(targetWorld, comp.transform);
                          const res = setRingVertex(comp.geometry, i, localPt, comp.transform, true);
                          state.pushHistory();
                          state.updateComponent(comp.id, { geometry: res.geometry, transform: res.transform });
                        }}
                      />
                      <NumberInput
                        value={len(dispY, u)}
                        step={1}
                        onChange={(v) => {
                          const targetWorld = coordMode === 'global' ? { x: curWorld.x, y: toMm(v, u) } : { x: curWorld.x, y: prevWorld.y + toMm(v, u) };
                          const localPt = worldToLocalPoint(targetWorld, comp.transform);
                          const res = setRingVertex(comp.geometry, i, localPt, comp.transform, true);
                          state.pushHistory();
                          state.updateComponent(comp.id, { geometry: res.geometry, transform: res.transform });
                        }}
                      />
                      <button
                        type="button"
                        title="Insert midpoint vertex after this corner"
                        className="rounded border border-line px-1 text-[10px] text-ink/60 hover:border-teal hover:text-teal"
                        onClick={() => {
                          const nxt = ring[(i + 1) % ring.length];
                          const mid = { x: (pt.x + nxt.x) / 2, y: (pt.y + nxt.y) / 2 };
                          const nextRing = [...ring.slice(0, i + 1), mid, ...ring.slice(i + 1)];
                          commitRing(nextRing);
                        }}
                      >
                        +
                      </button>
                      {ring.length > 3 && (
                        <button
                          type="button"
                          title="Remove vertex"
                          className="rounded border border-line px-1 text-[10px] text-red-500 hover:bg-red-50"
                          onClick={() => commitRing(ring.filter((_, vi) => vi !== i))}
                        >
                          ×
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
            <p className="text-[10px] leading-snug text-ink/45">
              Drag corner handles on the canvas, or edit any side length / vertex above.
            </p>
          </>
        ) : (
          <p className="text-[10px] text-ink/50">
            {ring.length > 24 ? `${ring.length} vertices — use Width / Height above to resize.` : 'No editable outer ring.'}
          </p>
        )}
      </div>
    </div>
  );
}

function ringArea(reg: { x: number; y: number }[]): number {
  let a = 0;
  for (let i = 0; i < reg.length; i++) {
    const p = reg[i];
    const q = reg[(i + 1) % reg.length];
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
}

function ProjectPanel() {
  const state = useStore();
  const { project, derived } = state;
  const u = project.units;
  const L = UNIT_LABEL[u];
  const p = derived.props;
  return (
    <div className="space-y-2 p-3">
      <Field label="Project name">
        <TextInput value={project.name} onChange={(v) => state.setProject({ name: v })} />
      </Field>
      <div className="grid grid-cols-2 gap-1">
        <Field label="Section designation">
          <TextInput value={project.designation} onChange={(v) => state.setProject({ designation: v })} />
        </Field>
        <Field label="Engineer">
          <TextInput value={project.engineer} onChange={(v) => state.setProject({ engineer: v })} placeholder="name" />
        </Field>
      </div>
      <Field label="Notes">
        <textarea
          className="h-16 w-full resize-y rounded border border-line bg-white p-1 text-2xs text-ink outline-none focus:border-teal"
          value={project.notes}
          onChange={(e) => state.setProject({ notes: e.target.value })}
          placeholder="Scope, references, assumptions…"
        />
      </Field>

      <div className="rounded border border-line">
        <div className="border-b border-line bg-bg px-2 py-1 text-3xs font-semibold uppercase tracking-wide text-navy">Section summary</div>
        <div className="px-2 py-1">
          {p ? (
            <>
              <Row label="Components" value={project.components.filter((c) => c.visible).length} />
              <Row label="Area" value={fmt(areaU(p.area, u), 3)} unit={`${L}²`} />
              <Row label="Centroid" value={`${fmt(len(p.cx, u), 2)}, ${fmt(len(p.cy, u), 2)}`} unit={L} />
              <Row label="Ixx" value={fmt(inertiaU(p.Ix, u), 3)} unit={`${L}⁴`} />
              <Row label="Iyy" value={fmt(inertiaU(p.Iy, u), 3)} unit={`${L}⁴`} />
              <Row label="Zx (plastic)" value={fmt(modulusU(p.Zx, u), 3)} unit={`${L}³`} />
            </>
          ) : (
            <p className="py-2 text-2xs text-ink/50">No geometry yet. Add a template, a database section or a custom polygon to begin.</p>
          )}
        </div>
      </div>
    </div>
  );
}

function InlineName({
  name,
  editing,
  onStart,
  onCommit,
  onCancel,
}: {
  name: string;
  editing: boolean;
  onStart: () => void;
  onCommit: (next: string) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(name);
  useEffect(() => {
    if (editing) setDraft(name);
  }, [editing, name]);

  if (editing) {
    return (
      <input
        autoFocus
        value={draft}
        onFocus={(e) => e.currentTarget.select()}
        onClick={(e) => e.stopPropagation()}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => onCommit(draft)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter') onCommit(draft);
          else if (e.key === 'Escape') onCancel();
        }}
        className="min-w-0 flex-1 rounded border border-teal bg-white px-1 py-0 text-3xs font-normal text-ink outline-none"
      />
    );
  }

  return (
    <>
      <span
        className="flex-1 truncate"
        onDoubleClick={(e) => {
          e.stopPropagation();
          onStart();
        }}
        title={`${name} (double-click or F2 to rename)`}
      >
        {name}
      </span>
      <button
        type="button"
        className="rounded p-0.5 text-ink/30 opacity-0 transition-opacity hover:bg-line/60 hover:text-ink group-hover/row:opacity-100"
        title="Rename (F2)"
        onClick={(e) => {
          e.stopPropagation();
          onStart();
        }}
      >
        <Pencil size={10} />
      </button>
    </>
  );
}

function ComponentTree() {
  const state = useStore();
  const { project, selection } = state;
  const groups = project.groups ?? [];
  const allSelected = project.components.length > 0 && project.components.every((c) => selection.includes(c.id));
  const [renaming, setRenaming] = useState<{ kind: 'comp' | 'group'; id: string } | null>(null);

  useEffect(() => {
    const onRename = () => {
      const s = useStore.getState();
      if (s.selection.length === 1) {
        setRenaming({ kind: 'comp', id: s.selection[0] });
        return;
      }
      if (s.selection.length > 1) {
        const gids = new Set(
          s.selection.map((id) => s.project.components.find((c) => c.id === id)?.groupId).filter(Boolean),
        );
        if (gids.size === 1) setRenaming({ kind: 'group', id: [...gids][0]! });
        else setRenaming({ kind: 'comp', id: s.selection[0] });
      }
    };
    window.addEventListener('sw:rename', onRename);
    return () => window.removeEventListener('sw:rename', onRename);
  }, []);

  const handleRowClick = (e: React.MouseEvent, id: string, idx: number) => {
    if (e.shiftKey && selection.length > 0) {
      const anchorIdx = project.components.findIndex((c) => c.id === selection[selection.length - 1]);
      if (anchorIdx >= 0) {
        const [lo, hi] = anchorIdx < idx ? [anchorIdx, idx] : [idx, anchorIdx];
        const rangeIds = project.components.slice(lo, hi + 1).map((c) => c.id);
        const merged = [...selection];
        for (const rid of rangeIds) if (!merged.includes(rid)) merged.push(rid);
        state.select(merged);
        return;
      }
    }
    if (e.ctrlKey || e.metaKey) state.toggleSelect(id);
    else state.select([id]);
  };

  const renderedGroups = new Set<string>();
  const rows: React.ReactNode[] = [];

  project.components.forEach((c, i) => {
    if (c.groupId) {
      if (renderedGroups.has(c.groupId)) return;
      renderedGroups.add(c.groupId);
      const grp = groups.find((g) => g.id === c.groupId);
      const members = project.components.filter((m) => m.groupId === c.groupId);
      const grpChecked = members.length > 0 && members.every((m) => selection.includes(m.id));
      const grpEditing = renaming?.kind === 'group' && renaming.id === c.groupId;
      rows.push(
        <div key={`grp-${c.groupId}`} className="border-b border-line/80 bg-bg/50">
          <div
            className={`group/row flex cursor-pointer items-center gap-1 px-2 py-1 text-3xs hover:bg-accent/20 ${grpChecked ? 'bg-accent/30 font-semibold text-navy' : 'font-medium text-ink/80'}`}
            onClick={(e) => state.selectGroup(c.groupId!, e.shiftKey || e.ctrlKey || e.metaKey)}
          >
            <input
              type="checkbox"
              checked={grpChecked}
              onClick={(e) => e.stopPropagation()}
              onChange={() => state.selectGroup(c.groupId!, true)}
              className="accent-teal"
              aria-label={`Select group ${grp?.name ?? 'Group'}`}
            />
            <span className="rounded bg-navy/10 px-1 text-[9px] text-navy">GRP</span>
            <InlineName
              name={grp?.name ?? 'Group'}
              editing={grpEditing}
              onStart={() => setRenaming({ kind: 'group', id: c.groupId! })}
              onCommit={(v) => {
                state.renameGroup(c.groupId!, v);
                setRenaming(null);
              }}
              onCancel={() => setRenaming(null)}
            />
            <span className="font-mono text-[9px] text-ink/45">({members.length})</span>
            <button
              className="rounded px-1 text-[9px] text-ink/50 hover:bg-line/60 hover:text-ink"
              title="Ungroup (Ctrl+Shift+G)"
              onClick={(e) => {
                e.stopPropagation();
                state.selectGroup(c.groupId!, false);
                state.ungroupSelection();
              }}
            >
              Ungroup
            </button>
          </div>
          {members.map((m) => {
            const mIdx = project.components.findIndex((x) => x.id === m.id);
            const selIdx = selection.indexOf(m.id);
            const checked = selIdx >= 0;
            const mEditing = renaming?.kind === 'comp' && renaming.id === m.id;
            return (
              <div
                key={m.id}
                className={`group/row flex cursor-pointer items-center gap-1 border-t border-line/40 py-1 pl-5 pr-2 text-3xs hover:bg-accent/20 ${checked ? 'bg-accent/20 font-medium' : ''}`}
                onClick={(e) => handleRowClick(e, m.id, mIdx)}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onClick={(e) => e.stopPropagation()}
                  onChange={() => state.toggleSelect(m.id)}
                  className="accent-teal"
                  aria-label={`Select ${m.name}`}
                />
                <span className="h-2 w-2 shrink-0 rounded-sm" style={{ background: m.color, opacity: m.visible ? 1 : 0.25 }} />
                <InlineName
                  name={m.name}
                  editing={mEditing}
                  onStart={() => setRenaming({ kind: 'comp', id: m.id })}
                  onCommit={(v) => {
                    state.renameComponent(m.id, v);
                    setRenaming(null);
                  }}
                  onCancel={() => setRenaming(null)}
                />
                <button className="text-ink/30 hover:text-ink" title="Move up" onClick={(e) => { e.stopPropagation(); state.reorderComponent(m.id, -1); }}>▲</button>
                <button className="text-ink/30 hover:text-ink" title="Move down" onClick={(e) => { e.stopPropagation(); state.reorderComponent(m.id, 1); }}>▼</button>
              </div>
            );
          })}
        </div>,
      );
      return;
    }

    const selIdx = selection.indexOf(c.id);
    const checked = selIdx >= 0;
    const cEditing = renaming?.kind === 'comp' && renaming.id === c.id;
    rows.push(
      <div
        key={c.id}
        className={`group/row flex cursor-pointer items-center gap-1 border-b border-line/60 px-2 py-1 text-3xs hover:bg-accent/20 ${checked ? 'bg-accent/30 font-medium' : ''}`}
        onClick={(e) => handleRowClick(e, c.id, i)}
      >
        <input
          type="checkbox"
          checked={checked}
          onClick={(e) => e.stopPropagation()}
          onChange={() => state.toggleSelect(c.id)}
          className="accent-teal"
          aria-label={`Select ${c.name}`}
        />
        <span className="h-2 w-2 shrink-0 rounded-sm" style={{ background: c.color, opacity: c.visible ? 1 : 0.25 }} />
        <InlineName
          name={c.name}
          editing={cEditing}
          onStart={() => setRenaming({ kind: 'comp', id: c.id })}
          onCommit={(v) => {
            state.renameComponent(c.id, v);
            setRenaming(null);
          }}
          onCancel={() => setRenaming(null)}
        />
        {checked && selection.length > 1 && (
          <span className="rounded bg-navy/10 px-1 font-mono text-[9px] text-navy">#{selIdx + 1}</span>
        )}
        <button className="text-ink/30 hover:text-ink" title="Move up" onClick={(e) => { e.stopPropagation(); state.reorderComponent(c.id, -1); }}>▲</button>
        <button className="text-ink/30 hover:text-ink" title="Move down" onClick={(e) => { e.stopPropagation(); state.reorderComponent(c.id, 1); }}>▼</button>
        <span className="w-4 text-right font-mono text-ink/30">{i + 1}</span>
      </div>,
    );
  });

  return (
    <div className="border-t border-line p-3">
      <div className="rounded border border-line">
        <div className="flex items-center justify-between gap-1 border-b border-line bg-bg px-2 py-1">
          <label className="flex cursor-pointer items-center gap-1.5 text-3xs font-semibold uppercase tracking-wide text-navy">
            <input
              type="checkbox"
              checked={allSelected}
              disabled={!project.components.length}
              onChange={() => (allSelected ? state.select([]) : state.selectAll())}
              className="accent-teal"
              title="Select all / clear (Ctrl+A)"
            />
            Component tree
          </label>
          <span className="text-[10px] text-ink/45">
            {selection.length > 0 ? `${selection.length} selected` : 'Ctrl+A all'}
          </span>
        </div>
        <div className="max-h-56 overflow-y-auto">
          {project.components.length === 0 && <p className="p-2 text-3xs text-ink/40">No components.</p>}
          {rows}
        </div>
      </div>
    </div>
  );
}
