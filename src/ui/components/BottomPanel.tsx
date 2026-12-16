/** Bottom results panel: geometric, section, principal, stress, torsion, FEA and warnings. */
import { useMemo } from 'react';
import { useStore, activeLoadCase, type BottomTab } from '../store';
import { Tabs, Row, Btn, NumberInput, TextInput, Field, Pill, Select } from './ui';
import { buildWarnings } from '../exporters';
import { legendGradient } from './Canvas';
import { stressComponentSummary, stressFieldStats, stressFieldValues, type StressFieldKey } from '../../core/stress/stress';
import { resolveModelMaterial } from '../../core/material/materials';
import {
  fmt, len, area as areaU, inertia as inertiaU, modulus as modulusU, warp as warpU, UNIT_LABEL, toMm,
} from '../format';

const TABS: { id: BottomTab; label: string }[] = [
  { id: 'geometry', label: 'Geometric' },
  { id: 'section', label: 'Section Properties' },
  { id: 'principal', label: 'Principal Axes' },
  { id: 'stress', label: 'Stress Analysis' },
  { id: 'torsion', label: 'Torsional Properties' },
  { id: 'fea', label: 'FEA Results' },
  { id: 'warnings', label: 'Warnings & Validation' },
];

export function BottomPanel({ height = 262 }: { height?: number }) {
  const tab = useStore((s) => s.bottomTab);
  const setTab = useStore((s) => s.setBottomTab);
  const project = useStore((s) => s.project);
  const derived = useStore((s) => s.derived);
  const analysis = useStore((s) => s.analysis);
  const u = project.units;
  const L = UNIT_LABEL[u];
  const p = derived.props;
  const warnings = useMemo(() => buildWarnings(useStore.getState()), [project, derived, analysis]);

  return (
    <section className="flex shrink-0 flex-col border-t border-line bg-white" style={{ height }}>
      <div className="flex items-center justify-between border-b border-line bg-bg px-2">
        <Tabs value={tab} onChange={setTab} tabs={TABS} />
        <div className="flex items-center gap-2 pr-1">
          <span className="font-mono text-3xs text-ink/40">
            Units: {L} · {project.precision} dp
          </span>
          {!analysis && <Pill tone="warn">FEA Not Run</Pill>}
          {analysis && (
            <button
              type="button"
              onClick={() => useStore.getState().setModal('feaPreview')}
              className="rounded-full bg-emerald-100 px-2 py-0.5 text-3xs font-semibold uppercase tracking-wide text-emerald-700 hover:bg-emerald-200"
              title="Open dedicated FEA Preview & Results window"
            >
              FEA {analysis.ms} ms · Preview ↗
            </button>
          )}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2">
        {!p && tab !== 'warnings' && (
          <EmptyState />
        )}
        {p && tab === 'geometry' && <GeometricTab />}
        {p && tab === 'section' && <SectionTab />}
        {p && tab === 'principal' && <PrincipalTab />}
        {tab === 'stress' && <StressTab />}
        {tab === 'torsion' && <TorsionTab />}
        {tab === 'fea' && <FeaTab />}
        {tab === 'warnings' && <WarningsTab warnings={warnings} />}
      </div>
      <div className="flex items-center justify-between border-t border-line bg-bg px-3 py-1 text-3xs text-ink/45">
        <span>Calculated live from the current geometry — geometry engine v1.0</span>
        <span className="font-mono">{fmt(len(p?.bbox.w ?? 0, u), 2)} × {fmt(len(p?.bbox.h ?? 0, u), 2)} {L} envelope</span>
      </div>
    </section>
  );
}

function EmptyState() {
  return (
    <div className="flex h-full items-center justify-center">
      <div className="max-w-md text-center">
        <p className="text-2xs text-ink/60">
          No geometry yet. Add a section template, import a standard section from the database, or build a custom polygon — the section properties update as you edit.
        </p>
      </div>
    </div>
  );
}

function Grid({ children, cols = 3 }: { children: React.ReactNode; cols?: number }) {
  return <div className="grid gap-x-6 gap-y-0" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0,1fr))` }}>{children}</div>;
}

function GeometricTab() {
  const s = useStore();
  const p = s.derived.props!;
  const u = s.project.units;
  const L = UNIT_LABEL[u];
  return (
    <Grid>
      <div>
        <Row label="Area A" value={fmt(areaU(p.area, u), 4)} unit={`${L}²`} />
        <Row label="Perimeter" value={fmt(len(p.perimeter, u), 4)} unit={L} />
        <Row label="Centroid x̄" value={fmt(len(p.cx, u), 4)} unit={L} />
        <Row label="Centroid ȳ" value={fmt(len(p.cy, u), 4)} unit={L} />
      </div>
      <div>
        <Row label="Bounding width" value={fmt(len(p.bbox.w, u), 4)} unit={L} />
        <Row label="Bounding height" value={fmt(len(p.bbox.h, u), 4)} unit={L} />
        <Row label="y to top fibre" value={fmt(len(p.yTop, u), 4)} unit={L} />
        <Row label="y to bottom fibre" value={fmt(len(p.yBot, u), 4)} unit={L} />
      </div>
      <div>
        <Row label="x to left fibre" value={fmt(len(p.xLeft, u), 4)} unit={L} />
        <Row label="x to right fibre" value={fmt(len(p.xRight, u), 4)} unit={L} />
        <Row label="Components" value={s.project.components.filter((c) => c.visible).length} />
        <Row label="Regions (disconnected)" value={s.derived.world.length} />
      </div>
    </Grid>
  );
}

function SectionTab() {
  const s = useStore();
  const p = s.derived.props!;
  const u = s.project.units;
  const L = UNIT_LABEL[u];
  return (
    <div className="space-y-2">
      <Grid>
        <div>
          <Row label="Ixx (centroidal)" value={fmt(inertiaU(p.Ix, u), 4)} unit={`${L}⁴`} />
          <Row label="Iyy (centroidal)" value={fmt(inertiaU(p.Iy, u), 4)} unit={`${L}⁴`} />
          <Row label="Ixy (product)" value={fmt(inertiaU(p.Ixy, u), 4)} unit={`${L}⁴`} />
          <Row label="Polar Jp = Ixx + Iyy" value={fmt(inertiaU(p.Jp, u), 4)} unit={`${L}⁴`} />
        </div>
        <div>
          <Row label="rx" value={fmt(len(p.rx, u), 4)} unit={L} />
          <Row label="ry" value={fmt(len(p.ry, u), 4)} unit={L} />
          <Row label="Sx top" value={fmt(modulusU(p.SxTop, u), 4)} unit={`${L}³`} />
          <Row label="Sx bottom" value={fmt(modulusU(p.SxBot, u), 4)} unit={`${L}³`} />
        </div>
        <div>
          <Row label="Sy left" value={fmt(modulusU(p.SyLeft, u), 4)} unit={`${L}³`} />
          <Row label="Sy right" value={fmt(modulusU(p.SyRight, u), 4)} unit={`${L}³`} />
          <Row label="Zx (plastic)" value={fmt(modulusU(p.Zx, u), 4)} unit={`${L}³`} />
          <Row label="Zy (plastic)" value={fmt(modulusU(p.Zy, u), 4)} unit={`${L}³`} />
        </div>
      </Grid>
      <p className="text-3xs leading-snug text-ink/45">
        Plastic moduli use the equal-area axis: the plastic neutral axis is at y = {fmt(len(p.pnaX, u), 3)} {L} for bending about x and x = {fmt(len(p.pnaY, u), 3)} {L} for bending about y. Section moduli are elastic values measured to the extreme fibre on each side.
      </p>
      {s.derived.composite && s.project.composite && s.derived.composite.multiMaterial && (
        <div className="rounded border border-line bg-bg/60 p-2">
          <div className="mb-1 text-3xs font-semibold uppercase tracking-wide text-navy">Transformed (composite) properties</div>
          <Grid>
            <div>
              <Row label="Reference E" value={fmt(s.derived.composite.Eref, 0)} unit="MPa" />
              <Row label="Transformed area A*" value={fmt(areaU(s.derived.composite.areaTransformed, u), 4)} unit={`${L}²`} />
            </div>
            <div>
              <Row label="Composite centroid" value={`${fmt(len(s.derived.composite.cx, u), 2)}, ${fmt(len(s.derived.composite.cy, u), 2)}`} unit={L} />
              <Row label="Transformed Ixx*" value={fmt(inertiaU(s.derived.composite.Ix, u), 4)} unit={`${L}⁴`} />
            </div>
            <div>
              <Row label="Geometric Ixx" value={fmt(inertiaU(s.derived.composite.IxGeometric, u), 4)} unit={`${L}⁴`} />
              <Row label="Geometric area" value={fmt(areaU(s.derived.composite.areaGeometric, u), 4)} unit={`${L}²`} />
            </div>
          </Grid>
        </div>
      )}
    </div>
  );
}

function PrincipalTab() {
  const s = useStore();
  const p = s.derived.props!;
  const u = s.project.units;
  const L = UNIT_LABEL[u];
  const deg = (p.alpha * 180) / Math.PI;
  return (
    <Grid>
      <div>
        <Row label="I1 (major principal)" value={fmt(inertiaU(p.I1, u), 4)} unit={`${L}⁴`} />
        <Row label="I2 (minor principal)" value={fmt(inertiaU(p.I2, u), 4)} unit={`${L}⁴`} />
        <Row label="Principal angle α" value={`${deg.toFixed(3)}°`} />
      </div>
      <div>
        <Row label="S1 (principal modulus)" value={fmt(modulusU(p.S1, u), 4)} unit={`${L}³`} />
        <Row label="S2 (principal modulus)" value={fmt(modulusU(p.S2, u), 4)} unit={`${L}³`} />
        <Row label="r1 / r2" value={`${fmt(len(p.r1, u), 3)} / ${fmt(len(p.r2, u), 3)}`} unit={L} />
      </div>
      <div>
        <Row label="I1 + I2" value={fmt(inertiaU(p.I1 + p.I2, u), 4)} unit={`${L}⁴`} />
        <Row label="Ixx + Iyy (check)" value={fmt(inertiaU(p.Ix + p.Iy, u), 4)} unit={`${L}⁴`} />
        <Row label="Symmetry" value={Math.abs(p.Ixy) < 1e-6 * Math.sqrt(Math.abs(p.Ix * p.Iy)) ? 'principal axes coincide with x-y' : 'axes inclined'} />
      </div>
    </Grid>
  );
}

function StressTab() {
  const s = useStore();
  const lc = activeLoadCase(s);
  const u = s.project.units;
  const L = UNIT_LABEL[u];
  const a = s.analysis;
  const f = a?.stress;
  const modelMat = resolveModelMaterial(s.project);
  const summary = f ? stressComponentSummary(f, s.project.designLimits, modelMat.fy) : [];
  const codeTag =
    s.project.designLimits?.code === 'AISC-360-ASD'
      ? 'ASD'
      : s.project.designLimits?.code === 'AISC-360-LRFD'
        ? 'LRFD'
        : s.project.designLimits?.code === 'Custom'
          ? 'Custom'
          : 'Allow';

  return (
    <div className="grid grid-cols-[290px_1fr_240px] gap-3">
      <div>
        <div className="mb-1 flex items-center gap-1">
          <span className="shrink-0 text-3xs font-semibold uppercase tracking-wide text-navy">Load Case</span>
          <Select
            className="!w-auto min-w-[78px]"
            value={lc.id}
            onChange={(v) => s.setLoadCase(v)}
            options={s.project.loadCases.map((l) => ({ value: l.id, label: l.name }))}
          />
          <TextInput
            value={lc.name}
            onChange={(name) => s.updateLoadCase(lc.id, { name })}
            className="min-w-0 flex-1 !py-0.5 text-3xs"
            placeholder="Name"
          />
          <Btn size="sm" onClick={s.addLoadCase} title="Add Load Case">+</Btn>
          <Btn
            size="sm"
            disabled={s.project.loadCases.length <= 1}
            onClick={() => s.removeLoadCase(lc.id)}
            title={s.project.loadCases.length <= 1 ? 'At least one load case is required' : `Remove ${lc.name}`}
            className="text-red-600"
          >
            −
          </Btn>
        </div>
        <div className="grid grid-cols-2 gap-1">
          {([
            ['N', 'Axial N (kN)'],
            ['Mx', 'Moment Mx (kNm)'],
            ['My', 'Moment My (kNm)'],
            ['Vx', 'Shear Vx (kN)'],
            ['Vy', 'Shear Vy (kN)'],
            ['T', 'Torque T (kNm)'],
          ] as const).map(([k, label]) => (
            <Field key={k} label={label}>
              <NumberInput value={lc[k]} step={k.startsWith('M') || k === 'T' ? 5 : 10} onChange={(v) => s.updateLoadCase(lc.id, { [k]: v } as never)} />
            </Field>
          ))}
        </div>
        <div className="mt-1 flex gap-1">
          <Btn size="sm" onClick={() => s.updateLoadCase(lc.id, { N: 0, Mx: 0, My: 0, Vx: 0, Vy: 0, T: 0 })}>Clear</Btn>
        </div>
        <p className="mt-1 text-3xs leading-snug text-ink/45">Sign convention: +N tension, +Mx tension at +y, +My tension at +x.</p>
      </div>

      <div className="min-w-0">
        {f ? (
          <div className="space-y-1.5">
            <div className="max-h-[155px] overflow-y-auto rounded border border-line">
              <table className="w-full text-left font-mono text-3xs">
                <thead className="sticky top-0 bg-bg text-ink/60">
                  <tr>
                    <th className="px-2 py-1 font-semibold">Component (click to plot)</th>
                    <th className="px-1.5 py-1 text-right font-semibold">Min</th>
                    <th className="px-1.5 py-1 text-right font-semibold">Max</th>
                    <th className="px-1.5 py-1 text-right font-semibold">Peak |·|</th>
                    <th className="px-1.5 py-1 text-right font-semibold" title={modelMat.label}>Allow ({fmt(modelMat.fy, 0)})</th>
                    <th className="px-1.5 py-1 text-right font-semibold">UC ({codeTag})</th>
                  </tr>
                </thead>
                <tbody>
                  {summary.map((row) => {
                    const active = s.stressField === row.key;
                    return (
                      <tr
                        key={row.key}
                        onClick={() => { s.setStressField(row.key); s.setView('stress'); }}
                        className={`cursor-pointer border-t border-line/60 hover:bg-accent/25 ${active ? 'bg-teal/15 font-semibold text-navy' : 'text-ink/85'}`}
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
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="flex flex-wrap gap-x-3 gap-y-0.5 font-mono text-3xs text-ink/70">
              <span>N = <strong>{fmt(f.resultants.axialForce, 2)} kN</strong></span>
              <span>Mx→T_x/C_x = <strong>+{fmt(f.resultants.bendXTensionForce, 2)} / {fmt(f.resultants.bendXCompressionForce, 2)} kN</strong></span>
              <span>My→T_y/C_y = <strong>+{fmt(f.resultants.bendYTensionForce, 2)} / {fmt(f.resultants.bendYCompressionForce, 2)} kN</strong></span>
              <span>Net T = <strong className="text-red-700">+{fmt(f.resultants.netTensionForce, 2)} kN</strong></span>
              <span>Net C = <strong className="text-blue-700">{fmt(f.resultants.netCompressionForce, 2)} kN</strong></span>
              <span>z = {fmt(len(f.resultants.leverArm, u), 1)} {L}</span>
            </div>
          </div>
        ) : (
          <div className="rounded border border-dashed border-line p-4 text-center text-2xs text-ink/50">
            Run the analysis to compute stresses. The mesh is generated from the current geometry and the active load case is applied.
          </div>
        )}
      </div>

      <div>
        {f && <Legend field={s.stressField} />}
        <div className="mt-2 rounded bg-bg p-2 text-3xs leading-snug text-ink/55">
          Click any stress row to plot its contour on the canvas or open FEA Preview for full zoomed inspection.
        </div>
      </div>
    </div>
  );
}

function Legend({ field }: { field: StressFieldKey }) {
  const s = useStore();
  const a = s.analysis;
  if (!a) return null;
  const { min: mn, max: mx } = stressFieldStats(stressFieldValues(a.stress, field));
  return (
    <div>
      <div className="mb-1 flex justify-between text-3xs text-ink/60">
        <span>Min {fmt(mn, 2)} MPa</span>
        <span>Max {fmt(mx, 2)} MPa</span>
      </div>
      <div className="h-3 w-full rounded" style={{ background: legendGradient }} />
      <div className="mt-0.5 flex justify-between font-mono text-3xs text-ink/40">
        <span>{fmt(mn, 1)}</span>
        <span>{fmt((mn + mx) / 2, 1)}</span>
        <span>{fmt(mx, 1)}</span>
      </div>
      <div className="mt-2 text-3xs text-ink/50">Click the section to probe a point.</div>
    </div>
  );
}

function TorsionTab() {
  const s = useStore();
  const u = s.project.units;
  const L = UNIT_LABEL[u];
  const a = s.analysis;
  if (!a) return <RunPrompt />;
  const t = a.torsion;
  return (
    <div className="space-y-2">
      <Grid>
        <div>
          <Row label="J (Saint-Venant, FE)" value={fmt(inertiaU(t.J, u), 5)} unit={`${L}⁴`} />
          <Row label="J / polar second moment" value={fmt(t.J / t.Jpolar, 5)} />
          <Row label="Polar second moment (Ixx+Iyy)" value={fmt(inertiaU(t.Jpolar, u), 5)} unit={`${L}⁴`} />
        </div>
        <div>
          <Row label="Cw (warping constant)" value={fmt(warpU(t.Cw, u), 5)} unit={`${L}⁶`} />
          <Row label="Shear centre x" value={fmt(len(t.shearCentre.x, u), 4)} unit={L} />
          <Row label="Shear centre y" value={fmt(len(t.shearCentre.y, u), 4)} unit={L} />
        </div>
        <div>
          <Row label="Shear area Asx" value={fmt(areaU(a.shear.Asx, u), 4)} unit={`${L}²`} />
          <Row label="Shear area Asy" value={fmt(areaU(a.shear.Asy, u), 4)} unit={`${L}²`} />
          <Row label="Shear centre (absolute)" value={`${fmt(len((s.derived.props?.cx ?? 0) + t.shearCentre.x, u), 2)}, ${fmt(len((s.derived.props?.cy ?? 0) + t.shearCentre.y, u), 2)}`} unit={L} />
        </div>
      </Grid>
      <div className="rounded bg-bg p-2 text-3xs leading-relaxed text-ink/60">
        <div><strong className="text-ink/80">Method.</strong> The warping function is solved by finite elements (∇²w = 0, ∂w/∂n = y·nx − x·ny) and J = ∫(x² + y² + x·wy − y·wx)dA. This is exact for multiply-connected sections, unlike a Prandtl function forced to zero on a hole boundary.</div>
        <div className="mt-1"><strong className="text-ink/80">Why not the polar moment?</strong> For a non-circular section J is always smaller than Ixx + Iyy — here J is {(100 * t.J / t.Jpolar).toFixed(1)} % of the polar value.</div>
        <div className="mt-1"><strong className="text-ink/80">Shear areas.</strong> {a.shear.method}.</div>
      </div>
    </div>
  );
}

function FeaTab() {
  const s = useStore();
  const a = s.analysis;
  if (!a) return <RunPrompt />;
  return (
    <Grid cols={4}>
      <div>
        <Row label="Element type" value={a.mesh.elementType === 'quad' ? 'Quad-dominant (Q4)' : 'Triangular (T3)'} />
        <Row label="Nodes" value={a.stats.nodeCount} />
        <Row label="Elements (Tri / Quad)" value={`${a.stats.elementCount} (${a.stats.triCount}t / ${a.stats.quadCount}q)`} />
        <Row label="Element size" value={fmt(len(a.mesh.size, s.project.units), 3)} unit={UNIT_LABEL[s.project.units]} />
      </div>
      <div>
        <Row label="Mesh area" value={fmt(a.stats.totalArea, 2)} unit="mm²" />
        <Row label="Section area" value={fmt(a.stats.sectionArea, 2)} unit="mm²" />
        <Row label="Area error" value={`${(a.stats.areaError * 100).toFixed(4)} %`} />
      </div>
      <div>
        <Row label="Minimum angle" value={`${a.stats.minAngle.toFixed(2)}°`} />
        <Row label="Elements < 15°" value={a.stats.badElements} />
        <Row label="Mean aspect ratio" value={a.stats.meanAspect.toFixed(2)} />
      </div>
      <div>
        <Row label="CG iterations" value={a.torsion.iterations} />
        <Row label="Residual" value={a.torsion.residual.toExponential(2)} />
        <Row label="Solve time" value={`${a.ms} ms`} />
      </div>
      <div className="col-span-4 mt-1 rounded bg-bg p-2 text-3xs leading-snug text-ink/55">
        Conforming 2D grid mesh using linear triangular (T3) or 2×2 Gauss bilinear quadrilateral (Q4) elements; the Laplacian is assembled as K = ∫∇Ni·∇Nj and solved by Jacobi-preconditioned conjugate gradients. Mesh quality figures come from the generated mesh itself, so a large area error or many poor elements is a signal to refine.
      </div>
    </Grid>
  );
}

function RunPrompt() {
  const runAnalysis = useStore((s) => s.runAnalysis);
  return (
    <div className="flex h-full items-center justify-center">
      <div className="text-center">
        <p className="mb-2 text-2xs text-ink/60">No finite element results yet.</p>
        <Btn variant="primary" onClick={() => void runAnalysis()}>Generate mesh and run</Btn>
      </div>
    </div>
  );
}

function WarningsTab({ warnings }: { warnings: string[] }) {
  return (
    <div className="space-y-1">
      {warnings.map((w, i) => {
        const err = /error/i.test(w);
        const warn = /warn|not available|approximat|differ|assumes|outside/i.test(w);
        return (
          <div key={i} className="flex items-start gap-2 rounded border border-line px-2 py-1">
            <Pill tone={err ? 'error' : warn ? 'warn' : 'neutral'}>{err ? 'error' : warn ? 'check' : 'note'}</Pill>
            <span className="text-2xs leading-snug text-ink/75">{w}</span>
          </div>
        );
      })}
      <div className="pt-1 text-3xs text-ink/40">
        Validation runs on every edit: self-intersection, degenerate rings, hole containment and zero-length edges are checked on the combined outline.
      </div>
    </div>
  );
}

export const _unused = { toMm };
