/** Left sidebar: templates, database, custom geometry, built-up, composite, operations, materials, meshing. */
import { useState } from 'react';
import {
  Box, Database, PencilRuler, Layers, Grid3x3, FlaskConical, Play, Loader2, Circle,
} from 'lucide-react';
import { useStore } from '../store';
import { Section, Btn, NumberInput, TextInput, Select, Field, Pill } from './ui';
import { TEMPLATES, buildTemplate, defaultParams, templateById } from '../../core/geometry/shapes';
import { makeCustomMaterial, BUILTIN_MATERIALS } from '../../core/material/materials';
import { buildTemplate as bt } from '../../core/geometry/shapes';
import { differenceSets, unionSets, cleanPolySet, centrePolySet } from '../../core/geometry/ops';
import { bboxOf, circleRing, strokePath } from '../../core/geometry/poly';
import { fmt, len, UNIT_LABEL, toMm } from '../format';
import type { SectionComponent, TemplateId } from '../../core/types';

function templateThumbPath(id: TemplateId): string {
  const ps = buildTemplate(id, defaultParams(id));
  if (!ps.length) return '';
  const bb = bboxOf(ps);
  const cx = (bb.xmin + bb.xmax) / 2;
  const cy = (bb.ymin + bb.ymax) / 2;
  const s = 22 / Math.max(bb.w, bb.h, 1);
  return ps
    .flat()
    .map((ring) =>
      ring
        .map((p, i) => `${i === 0 ? 'M' : 'L'}${(14 + (p.x - cx) * s).toFixed(1)},${(14 - (p.y - cy) * s).toFixed(1)}`)
        .join('') + 'Z',
    )
    .join('');
}

const TEMPLATE_THUMBS: Record<string, string> = Object.fromEntries(TEMPLATES.map((t) => [t.id, templateThumbPath(t.id)]));

export function LeftSidebar({ width = 268 }: { width?: number }) {
  const project = useStore((s) => s.project);
  const derived = useStore((s) => s.derived);
  const analysis = useStore((s) => s.analysis);
  const analysing = useStore((s) => s.analysing);
  const {
    addTemplate, addComponent, setModal, setMesh, runAnalysis, commit,
    setTool, addMaterial,
  } = useStore();
  const tool = useStore((s) => s.tool);
  const u = project.units;

  const [customName, setCustomName] = useState('');
  const [pts, setPts] = useState('0,0\n200,0\n200,120\n120,120\n120,200\n0,200');
  const [pathPts, setPathPts] = useState('0,0\n200,0\n200,150');
  const [pathThk, setPathThk] = useState(12);

  const createPolygon = () => {
    const verts = pts
      .split(/\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => l.split(/[,;\s]+/).map(Number))
      .filter((a) => a.length >= 2 && Number.isFinite(a[0]) && Number.isFinite(a[1]))
      .map(([x, y]) => ({ x: toMm(x, u), y: toMm(y, u) }));
    if (verts.length < 3) {
      alert('Enter at least three vertices, one "x, y" pair per line.');
      return;
    }
    const { geometry, cx, cy } = centrePolySet(cleanPolySet([[verts]]));
    const comp: SectionComponent = {
      id: `poly-${Date.now().toString(36)}`,
      name: customName.trim() || `Polygon (${verts.length} vertices)`,
      color: '#1F7A8C',
      visible: true,
      locked: false,
      materialId: project.referenceMaterialId,
      transform: { dx: cx, dy: cy, rot: 0, mirrorX: false, mirrorY: false },
      source: { kind: 'custom', label: 'Polygon', points: verts },
      geometry,
    };
    addComponent(comp);
  };

  const createPath = () => {
    const verts = pathPts
      .split(/\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => l.split(/[,;\s]+/).map(Number))
      .filter((a) => a.length >= 2 && Number.isFinite(a[0]) && Number.isFinite(a[1]))
      .map(([x, y]) => ({ x: toMm(x, u), y: toMm(y, u) }));
    if (verts.length < 2) {
      alert('Enter at least two points for the line path.');
      return;
    }
    const t = toMm(pathThk, u);
    const { geometry, cx, cy } = centrePolySet(cleanPolySet(strokePath(verts, t, false)));
    const localPts = verts.map((p) => ({ x: p.x - cx, y: p.y - cy }));
    const comp: SectionComponent = {
      id: `path-${Date.now().toString(36)}`,
      name: customName.trim() || `Line profile (t = ${fmt(len(t, u), 1)} ${UNIT_LABEL[u]})`,
      color: '#3F8FBF',
      visible: true,
      locked: false,
      materialId: project.referenceMaterialId,
      transform: { dx: cx, dy: cy, rot: 0, mirrorX: false, mirrorY: false },
      source: { kind: 'custom', label: 'Line profile', points: localPts, paths: [{ points: localPts, thickness: t }] },
      geometry,
    };
    addComponent(comp);
  };

  const preset = (kind: string) => {
    const mk = (name: string, template: TemplateId, params: Record<string, number>, dx: number, dy: number, rot = 0, color = '#1F7A8C'): SectionComponent => ({
      id: `c-${Math.random().toString(36).slice(2, 9)}`,
      name,
      color,
      visible: true,
      locked: false,
      materialId: project.referenceMaterialId,
      transform: { dx, dy, rot, mirrorX: false, mirrorY: false },
      source: { kind: 'template', template, params },
      geometry: buildTemplate(template, params),
    });
    const mm = (v: number) => v;
    if (kind === 'double-i') {
      const params = { h: 400, b: 180, tw: 10, tf: 16, r1: 12, r2: 0, alpha: 0 };
      addComponent(mk('I-section left', 'ibeam', params, -140, 0));
      addComponent(mk('I-section right', 'ibeam', params, 140, 0, 0, '#3F8FBF'));
    } else if (kind === 'plate-girder') {
      addComponent(mk('Web', 'rect', { b: 12, h: 1200 }, 0, 0));
      addComponent(mk('Top flange', 'rect', { b: 400, h: 20 }, 0, 610, 0, '#3F8FBF'));
      addComponent(mk('Bottom flange', 'rect', { b: 400, h: 20 }, 0, -610, 0, '#3F8FBF'));
    } else if (kind === 'box') {
      addComponent(mk('Top plate', 'rect', { b: 400, h: 16 }, 0, 292, 0, '#1F7A8C'));
      addComponent(mk('Bottom plate', 'rect', { b: 400, h: 16 }, 0, -292, 0, '#1F7A8C'));
      addComponent(mk('Left web', 'rect', { b: 12, h: 600 }, -194, 0, 0, '#3F8FBF'));
      addComponent(mk('Right web', 'rect', { b: 12, h: 600 }, 194, 0, 0, '#3F8FBF'));
    } else if (kind === 'cellular') {
      const base = bt('ibeam', { h: 600, b: 220, tw: 12, tf: 20, r1: 14, r2: 0, alpha: 0 });
      const holes: { x: number; y: number }[][] = [];
      for (let i = 0; i < 7; i++) {
        const cx = -420 + i * 140;
        holes.push(circleRing(cx, 0, 90, 48));
      }
      const geometry = differenceSets(base, holes.map((h) => [h]));
      addComponent({
        id: `cell-${Date.now().toString(36)}`,
        name: 'Cellular beam (7 openings)',
        color: '#1F7A8C',
        visible: true,
        locked: false,
        materialId: project.referenceMaterialId,
        transform: { dx: 0, dy: 0, rot: 0, mirrorX: false, mirrorY: false },
        source: { kind: 'custom', label: 'Cellular beam', points: [] },
        geometry,
      });
    } else if (kind === 'star-column') {
      const leg = 150;
      const off = leg * 0.5;
      const p = { b: leg, t: 12, r1: 10, r2: 4 };
      addComponent(mk('Angle SW', 'angle_eq', p, -off, -off, 0));
      addComponent(mk('Angle SE', 'angle_eq', p, off, -off, 90, '#3F8FBF'));
      addComponent(mk('Angle NE', 'angle_eq', p, off, off, 180, '#7B6BB0'));
      addComponent(mk('Angle NW', 'angle_eq', p, -off, off, 270, '#C08457'));
    } else if (kind === 'crane-girder') {
      addComponent(mk('Web', 'rect', { b: 14, h: 1000 }, 0, 0));
      addComponent(mk('Top flange', 'rect', { b: 350, h: 24 }, 0, 512, 0, '#3F8FBF'));
      addComponent(mk('Bottom flange', 'rect', { b: 300, h: 20 }, 0, -510, 0, '#3F8FBF'));
      addComponent(mk('Rail pad', 'rect', { b: 90, h: 18 }, 0, 533, 0, '#C08457'));
    } else if (kind === 'rcc-beam') {
      const concId = project.materials.some((m) => m.id === 'concrete-m30') ? 'concrete-m30' : BUILTIN_MATERIALS[0].id;
      const steelId = project.materials.some((m) => m.id === 'steel-s355') ? 'steel-s355' : project.referenceMaterialId;
      addComponent({ ...mk('Concrete 300×500', 'rect', { b: 300, h: 500 }, 0, 0, 0, '#94A3B8'), materialId: concId });
      for (const [idx, x] of ([-90, 0, 90] as const).entries()) {
        addComponent({ ...mk(`Rebar ${idx + 1} Ø20`, 'circle', { d: 20 }, x, -200, 0, '#C05621'), materialId: steelId });
      }
      commit({ composite: true, referenceMaterialId: concId });
    }
    void mm;
  };

  const toggleComposite = () => {
    commit({ composite: !project.composite });
  };

  return (
    <aside className="flex h-full shrink-0 flex-col overflow-y-auto border-r border-line bg-white" style={{ width }}>
      <div className="sticky top-0 z-10 flex items-center justify-between border-b border-line bg-bg px-3 py-1.5">
        <span className="text-2xs font-semibold uppercase tracking-wide text-navy">Geometry &amp; Tools</span>
        <Pill tone={derived.world.length ? 'ok' : 'warn'}>{derived.world.length ? 'Valid' : 'Empty'}</Pill>
      </div>

      <Section title="Section Templates" defaultOpen icon={<Box size={13} />} badge={TEMPLATES.length}>
        <div className="grid grid-cols-2 gap-1">
          {TEMPLATES.map((t) => (
            <button
              key={t.id}
              onClick={() => addTemplate(t.id)}
              className="flex items-center gap-1.5 rounded border border-line bg-white px-1.5 py-1 text-left hover:border-teal hover:bg-accent/20"
              title={`Add ${t.name} with default dimensions`}
            >
              <svg width="26" height="26" viewBox="0 0 28 28" className="shrink-0" aria-hidden>
                <path d={TEMPLATE_THUMBS[t.id]} fill="rgba(31,122,140,0.22)" fillRule="evenodd" stroke="#1F7A8C" strokeWidth="1.4" strokeLinejoin="round" />
              </svg>
              <div className="min-w-0">
                <div className="truncate text-3xs font-semibold text-ink leading-tight">{t.name}</div>
                <div className="truncate text-3xs text-ink/40">{t.params.map((p) => `${p.key}`).join(' · ')}</div>
              </div>
            </button>
          ))}
        </div>
        <p className="text-3xs leading-snug text-ink/45">Click a template to add it with default dimensions, then edit every dimension in the properties panel.</p>
      </Section>

      <Section title="Standard Section Database" defaultOpen icon={<Database size={13} />}>
        <Btn variant="primary" onClick={() => setModal('database')} className="w-full">
          <Database size={12} /> Browse 4,003 Sections
        </Btn>
        <p className="text-3xs leading-snug text-ink/45">
          AISC v15.0, EN (IPE/HEA/HEB/HEM/UPN/SHS/RHS/CHS/angles) and IS 808 are bundled with their published properties. Other libraries are marked as not bundled and can be imported from CSV or JSON.
        </p>
      </Section>

      <Section title="Custom Geometry" icon={<PencilRuler size={13} />}>
        <Btn variant={tool === 'draw' ? 'primary' : 'default'} className="w-full" onClick={() => setTool(tool === 'draw' ? 'select' : 'draw')}>
          <PencilRuler size={12} /> {tool === 'draw' ? 'Drawing on Canvas (Click to Stop)' : 'Draw Freehand on Canvas'}
        </Btn>
        <Field label="Custom Name (Optional)">
          <TextInput value={customName} onChange={setCustomName} placeholder="Auto-named if blank" />
        </Field>
        <Field label={`Vertices — x, y (${UNIT_LABEL[u]})`} hint="One vertex per line; the polygon closes automatically.">
          <textarea
            className="h-24 w-full resize-y rounded border border-line bg-white p-1 font-mono text-3xs text-ink outline-none focus:border-teal"
            value={pts}
            onChange={(e) => setPts(e.target.value)}
          />
        </Field>
        <Btn onClick={createPolygon} className="w-full">Create Polygon</Btn>
        <div className="mt-2 border-t border-line pt-2">
          <Field label={`Line Path — x, y (${UNIT_LABEL[u]})`}>
            <textarea
              className="h-16 w-full resize-y rounded border border-line bg-white p-1 font-mono text-3xs text-ink outline-none focus:border-teal"
              value={pathPts}
              onChange={(e) => setPathPts(e.target.value)}
            />
          </Field>
          <div className="mt-1 flex items-end gap-1">
            <div className="flex-1">
              <Field label={`Thickness (${UNIT_LABEL[u]})`}>
                <NumberInput value={pathThk} onChange={setPathThk} min={0.01} step={1} />
              </Field>
            </div>
            <Btn onClick={createPath}>Create</Btn>
          </div>
        </div>
        <Btn variant="default" className="w-full" onClick={() => setModal('dxf')}>Import DXF…</Btn>
      </Section>

      <Section title="Built-Up Sections" icon={<Layers size={13} />}>
        <div className="grid grid-cols-2 gap-1">
          {[
            ['double-i', 'Double I'],
            ['plate-girder', 'Plate Girder'],
            ['box', 'Box (4 Plates)'],
            ['cellular', 'Cellular Beam'],
            ['star-column', 'Star Column'],
            ['crane-girder', 'Crane Girder'],
            ['rcc-beam', 'RCC Beam'],
          ].map(([k, label]) => (
            <Btn key={k} size="sm" onClick={() => preset(k)}>{label}</Btn>
          ))}
        </div>
        <p className="text-3xs leading-snug text-ink/45">Presets add individual components — position, rotate, mirror and assign materials to each one.</p>
      </Section>

      <Section title="Composite Sections" icon={<Layers size={13} />}>
        <label className="flex items-center justify-between gap-2 rounded border border-line px-2 py-1.5">
          <span className="text-2xs text-ink">Multi-Material (Transformed)</span>
          <input type="checkbox" checked={project.composite} onChange={toggleComposite} className="accent-teal" />
        </label>
        <Field label="Reference Material">
          <Select
            value={project.referenceMaterialId}
            onChange={(v) => commit({ referenceMaterialId: v })}
            options={project.materials.map((m) => ({ value: m.id, label: `${m.name} — E ${fmt(m.E, 0)} MPa` }))}
          />
        </Field>
        {derived.composite && (
          <div className="rounded bg-bg p-1.5 font-mono text-3xs text-ink/70">
            <div>Geometric A = {fmt(derived.composite.areaGeometric / 100, 2)} cm²</div>
            <div>Transformed A* = {fmt(derived.composite.areaTransformed / 100, 2)} cm²</div>
            <div>Modular ratio n range = {derived.composite.parts.length ? `${Math.min(...derived.composite.parts.map((p) => p.n)).toFixed(3)} – ${Math.max(...derived.composite.parts.map((p) => p.n)).toFixed(3)}` : '—'}</div>
          </div>
        )}
      </Section>

      <Section title="Materials" icon={<Circle size={13} />} badge={project.materials.length}>
        <div className="space-y-1">
          {project.materials.map((m) => {
            const inUse = project.components.some((c) => c.visible && c.materialId === m.id);
            const isRef = project.referenceMaterialId === m.id;
            return (
              <button
                key={m.id}
                type="button"
                onClick={() => setModal('materials', m.id)}
                title={`Click to edit ${m.name} properties in detail`}
                className="flex w-full items-center justify-between gap-1.5 rounded border border-line bg-white px-2 py-1 text-left transition-colors hover:border-teal hover:bg-accent/20"
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="h-2.5 w-2.5 shrink-0 rounded-sm border border-black/10" style={{ background: m.color }} />
                  <span className="truncate text-3xs font-medium text-ink">{m.name}</span>
                </span>
                <span className="flex shrink-0 items-center gap-1 font-mono text-[10px] text-ink/55">
                  {fmt(m.E / 1000, 0)} GPa · fy {fmt(m.fy, 0)}
                  {inUse && <span className="rounded bg-teal/15 px-1 text-[9px] font-semibold text-teal">Used</span>}
                  {!inUse && isRef && <span className="rounded bg-navy/10 px-1 text-[9px] font-semibold text-navy">Ref</span>}
                </span>
              </button>
            );
          })}
          <div className="flex gap-1 pt-0.5">
            <Btn size="sm" className="flex-1" onClick={() => setModal('materials')}>
              Configure Materials…
            </Btn>
            <Btn
              size="sm"
              onClick={() => {
                const id = `user-${Date.now().toString(36)}`;
                addMaterial(makeCustomMaterial(id, `User Material ${project.materials.length + 1}`));
                setModal('materials', id);
              }}
              title="Add a new custom material and edit its properties"
            >
              + Add
            </Btn>
          </div>
        </div>
      </Section>

      <Section title="Meshing &amp; Analysis" icon={<Grid3x3 size={13} />}>
        <Field label="Element Type">
          <Select
            value={project.mesh.elementType ?? 'tri'}
            onChange={(v) => setMesh({ elementType: v as 'tri' | 'quad' })}
            options={[
              { value: 'tri', label: 'Triangular (T3)' },
              { value: 'quad', label: 'Quadrilateral (Q4)' },
            ]}
          />
        </Field>
        <Field label={`Target Element Size (${UNIT_LABEL[u]})`} hint="Smaller elements give a better J and stress field but take longer.">
          <NumberInput value={len(project.mesh.targetSize, u)} onChange={(v) => setMesh({ targetSize: toMm(v, u) })} min={0.2} step={1} suffix={UNIT_LABEL[u]} />
        </Field>
        <label className="flex items-center justify-between gap-2 rounded border border-line px-2 py-1.5">
          <span className="text-2xs text-ink">Refine Near Boundaries</span>
          <input type="checkbox" checked={project.mesh.boundaryRefine} onChange={(e) => setMesh({ boundaryRefine: e.target.checked })} className="accent-teal" />
        </label>
        <Btn variant="primary" className="w-full" disabled={!derived.world.length || analysing} onClick={() => void runAnalysis()}>
          {analysing ? <Loader2 size={12} className="animate-spin" /> : <Play size={12} />} {analysing ? 'Running…' : 'Generate Mesh & Run'}
        </Btn>
        {analysis && (
          <div className="rounded bg-bg p-1.5 font-mono text-3xs leading-relaxed text-ink/70">
            <div>{analysis.stats.nodeCount} Nodes · {analysis.stats.elementCount} Elem ({analysis.stats.quadCount}Q / {analysis.stats.triCount}T)</div>
            <div>Min Angle {analysis.stats.minAngle.toFixed(1)}° · {analysis.stats.badElements} Poor</div>
            <div>Area Error {(analysis.stats.areaError * 100).toFixed(3)}%</div>
            <div>J = {fmt(analysis.torsion.J, 4)} mm⁴</div>
          </div>
        )}
        <Btn size="sm" className="w-full" onClick={() => setModal('verify')}>
          <FlaskConical size={11} /> Verification Suite
        </Btn>
      </Section>

      <div className="mt-auto space-y-1 border-t border-line p-2 text-3xs leading-snug text-ink/45">
        <div>Structwise Section Builder · All calculations run locally in your browser.</div>
        <div className="flex items-center justify-between gap-2">
          <a
            href="./Structwise_User_Manual.pdf"
            target="_blank"
            rel="noopener noreferrer"
            className="font-semibold text-teal hover:underline"
          >
            User Manual (PDF) ↗
          </a>
          <button
            type="button"
            onClick={() => setModal('help')}
            className="text-ink/60 hover:text-navy hover:underline"
          >
            In-App Help Guide
          </button>
        </div>
      </div>
    </aside>
  );
}

export function templatePreviewParams(id: TemplateId) {
  return defaultParams(id);
}

export function templateName(id: TemplateId) {
  return templateById(id).name;
}

export const allTemplates = TEMPLATES;
export const unionHelper = unionSets;
