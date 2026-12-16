/** Export helpers: CSV, Excel, DXF, PDF and project JSON. */
import * as XLSX from 'xlsx';
import type { AppState } from './store';
import { activeLoadCase } from './store';
import { downloadBlob } from '../core/project/project';
import { exportDxf } from '../core/geometry/dxf';
import { buildReport } from '../core/report/report';
import { applyTransform } from '../core/geometry/ops';
import { UNIT_LABEL, UNIT_FACTOR } from './format';
import type { PolySet } from '../core/types';

const F = () => UNIT_FACTOR;

export function propertyRows(s: AppState): [string, string, string][] {
  const p = s.derived.props;
  const u = s.project.units;
  const f = F()[u];
  if (!p) return [];
  const a = f * f;
  const i = f ** 4;
  const m = f ** 3;
  const w = f ** 6;
  const L = UNIT_LABEL[u];
  const rows: [string, string, string][] = [
    ['Area A', (p.area * a).toPrecision(8), `${L}²`],
    ['Perimeter', (p.perimeter * f).toPrecision(8), L],
    ['Centroid x', (p.cx * f).toPrecision(8), L],
    ['Centroid y', (p.cy * f).toPrecision(8), L],
    ['Ixx', (p.Ix * i).toPrecision(8), `${L}⁴`],
    ['Iyy', (p.Iy * i).toPrecision(8), `${L}⁴`],
    ['Ixy', (p.Ixy * i).toPrecision(8), `${L}⁴`],
    ['Polar Jp = Ixx + Iyy', (p.Jp * i).toPrecision(8), `${L}⁴`],
    ['rx', (p.rx * f).toPrecision(8), L],
    ['ry', (p.ry * f).toPrecision(8), L],
    ['Sx top', (p.SxTop * m).toPrecision(8), `${L}³`],
    ['Sx bottom', (p.SxBot * m).toPrecision(8), `${L}³`],
    ['Sy left', (p.SyLeft * m).toPrecision(8), `${L}³`],
    ['Sy right', (p.SyRight * m).toPrecision(8), `${L}³`],
    ['Zx plastic', (p.Zx * m).toPrecision(8), `${L}³`],
    ['Zy plastic', (p.Zy * m).toPrecision(8), `${L}³`],
    ['I1 principal', (p.I1 * i).toPrecision(8), `${L}⁴`],
    ['I2 principal', (p.I2 * i).toPrecision(8), `${L}⁴`],
    ['Principal angle alpha', ((p.alpha * 180) / Math.PI).toFixed(6), 'deg'],
    ['S1 principal', (p.S1 * m).toPrecision(8), `${L}³`],
    ['S2 principal', (p.S2 * m).toPrecision(8), `${L}³`],
    ['Bounding width', (p.bbox.w * f).toPrecision(8), L],
    ['Bounding height', (p.bbox.h * f).toPrecision(8), L],
  ];
  if (s.analysis) {
    rows.push(
      ['J torsion (FE)', (s.analysis.torsion.J * i).toPrecision(8), `${L}⁴`],
      ['Cw warping (FE)', (s.analysis.torsion.Cw * w).toPrecision(8), `${L}⁶`],
      ['Shear centre x', (s.analysis.torsion.shearCentre.x * f).toPrecision(8), L],
      ['Shear centre y', (s.analysis.torsion.shearCentre.y * f).toPrecision(8), L],
      ['Asx shear area', (s.analysis.shear.Asx * a).toPrecision(8), `${L}²`],
      ['Asy shear area', (s.analysis.shear.Asy * a).toPrecision(8), `${L}²`],
    );
  }
  return rows;
}

export function exportCsv(s: AppState) {
  const lines = [
    `Project,${csv(s.project.name)}`,
    `Section,${csv(s.project.designation)}`,
    `Units,${UNIT_LABEL[s.project.units]}`,
    `Date,${new Date().toISOString()}`,
    '',
    'Property,Value,Unit',
    ...propertyRows(s).map((r) => `${csv(r[0])},${r[1]},${csv(r[2])}`),
  ];
  downloadBlob(lines.join('\n'), `${safe(s.project.designation)}-properties.csv`, 'text/csv');
}

export function exportXlsx(s: AppState) {
  const wb = XLSX.utils.book_new();
  const props = [['Property', 'Value', 'Unit'], ...propertyRows(s)];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Structwise Section Builder'], [`Project: ${s.project.name}`], [`Section: ${s.project.designation}`], [], ...props]), 'Properties');
  const comps = [
    ['Component', 'Material', 'Area', 'Visible', 'dx', 'dy', 'Rotation deg', 'Mirror X', 'Mirror Y'],
    ...s.project.components.map((c) => [
      c.name,
      s.project.materials.find((m) => m.id === c.materialId)?.name ?? '',
      s.derived.comps.find((x) => x.id === c.id)?.net.reduce((acc, reg) => acc, 0) ?? '',
      c.visible,
      c.transform.dx,
      c.transform.dy,
      c.transform.rot,
      c.transform.mirrorX,
      c.transform.mirrorY,
    ]),
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(comps), 'Components');
  if (s.derived.composite) {
    const cp = [
      ['Component', 'Material', 'E (MPa)', 'Modular ratio n', 'Area', 'Transformed area', 'cx', 'cy'],
      ...s.derived.composite.parts.map((p) => [p.name, p.materialName, p.E, p.n, p.area, p.areaTransformed, p.cx, p.cy]),
    ];
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(cp), 'Composite');
  }
  if (s.analysis) {
    const st = s.analysis.stress;
    const lc = activeLoadCase(s);
    const stress = [
      ['Load case', lc.name],
      ['N (kN)', lc.N], ['Mx (kNm)', lc.Mx], ['My (kNm)', lc.My], ['Vx (kN)', lc.Vx], ['Vy (kN)', lc.Vy], ['T (kNm)', lc.T],
      [],
      ['sigma max (MPa)', st.extremes.sigmaMax],
      ['sigma min (MPa)', st.extremes.sigmaMin],
      ['tau max (MPa)', st.extremes.tauMax],
      ['von Mises max (MPa)', st.extremes.vmMax],
      [],
      ['J (mm4)', s.analysis.torsion.J],
      ['Cw (mm6)', s.analysis.torsion.Cw],
      ['Shear centre x (mm)', s.analysis.torsion.shearCentre.x],
      ['Shear centre y (mm)', s.analysis.torsion.shearCentre.y],
    ];
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(stress), 'Analysis');
  }
  const out = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
  downloadBlob(new Blob([out], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), `${safe(s.project.designation)}-properties.xlsx`);
}

export function exportDxfFile(s: AppState) {
  const sets = s.project.components
    .filter((c) => c.visible)
    .map((c) => ({ name: c.name, color: c.color, geometry: applyTransform(c.geometry, c.transform) }));
  if (!sets.length) return;
  const text = exportDxf(sets, 1 / UNIT_FACTOR[s.project.units]);
  downloadBlob(text, `${safe(s.project.designation)}.dxf`, 'application/dxf');
}

export function exportPdf(s: AppState) {
  const p = s.derived.props;
  if (!p) return;
  const u = s.project.units;
  const f = UNIT_FACTOR[u];
  const L = UNIT_LABEL[u];
  const groups = s.project.groups ?? [];
  const comps = s.project.components
    .filter((c) => c.visible)
    .map((c) => {
      const cg = s.derived.comps.find((x) => x.id === c.id);
      let sourceDesc = 'Imported';
      if (c.source.kind === 'template') {
        const paramText = Object.entries(c.source.params)
          .slice(0, 5)
          .map(([k, v]) => `${k}=${Number((v * f).toPrecision(4))}`)
          .join(', ');
        sourceDesc = `${c.source.template} (${paramText} ${L})`;
      } else if (c.source.kind === 'database') {
        sourceDesc = `${c.source.lib} ${c.source.designation}`;
      } else if (c.source.kind === 'custom') {
        sourceDesc = `${c.source.label} (${c.source.points.length} pts)`;
      }
      return {
        name: c.name,
        material: s.project.materials.find((m) => m.id === c.materialId)?.name ?? '—',
        color: c.color,
        area: cg ? cg.net.reduce((a, reg) => a + Math.abs(regArea(reg)), 0) : 0,
        geometry: applyTransform(c.geometry, c.transform),
        sourceDesc,
        position: `(${Number((c.transform.dx * f).toFixed(2))}, ${Number((c.transform.dy * f).toFixed(2))}) ${L}, ${c.transform.rot.toFixed(1)}°`,
        group: c.groupId ? groups.find((g) => g.id === c.groupId)?.name : undefined,
      };
    });
  const doc = buildReport({
    project: s.project,
    geometry: s.derived.world,
    components: comps,
    props: p,
    composite: s.derived.composite,
    torsion: s.analysis?.torsion ?? null,
    shear: s.analysis?.shear ?? null,
    stress: s.analysis?.stress ?? null,
    meshStats: s.analysis?.stats ?? null,
    mesh: s.analysis?.mesh ?? null,
    loadCase: activeLoadCase(s),
    warnings: buildWarnings(s),
    units: UNIT_LABEL[s.project.units],
  });
  doc.save(`${safe(s.project.designation)}-report.pdf`);
}

function regArea(reg: PolySet[number]): number {
  let a = 0;
  for (const ring of reg) {
    let s = 0;
    for (let i = 0; i < ring.length; i++) {
      const p = ring[i];
      const q = ring[(i + 1) % ring.length];
      s += p.x * q.y - q.x * p.y;
    }
    a += s / 2;
  }
  return a;
}

export function exportProjectJson(s: AppState, filename?: string) {
  downloadBlob(JSON.stringify({ app: 'Structwise Section Builder', version: 2, savedAt: new Date().toISOString(), project: s.project }, null, 2), filename ?? `${safe(s.project.name)}.structwise.json`);
}

export function buildWarnings(s: AppState): string[] {
  const out: string[] = [];
  for (const i of s.derived.issues) out.push(`${i.level === 'error' ? 'Geometry error' : 'Geometry warning'}: ${i.message}`);
  const p = s.derived.props;
  if (p) {
    if (Math.abs(p.Ixy) > 1e-3 * Math.sqrt(Math.abs(p.Ix * p.Iy))) {
      out.push('The product of inertia Ixy is significant: the principal axes are inclined, and per-axis section moduli do not bound the bending stress. Use the general unsymmetric bending result.');
    }
    if (p.area <= 0) out.push('The section area is zero or negative — check the outline orientation and that no component has been fully subtracted.');
    if (p.Zx <= 0) out.push('The plastic modulus could not be evaluated for this geometry.');
  }
  if (s.project.composite) {
    const c = s.derived.composite;
    if (c && c.multiMaterial) {
      out.push('Transformed (multi-material) properties are reported alongside the geometric ones. The modular-ratio method assumes linear-elastic materials and full shear connection between parts.');
      if (c.parts.some((x) => x.materialName.toLowerCase().includes('concrete'))) {
        out.push('Concrete is not linear-elastic in tension; the transformed section method overestimates tensile resistance. Use it for stiffness and for compression-dominated checks only.');
      }
    }
  }
  if (s.analysis) {
    const { stats, torsion, shear } = s.analysis;
    if (Math.abs(stats.areaError) > 0.01) out.push(`The mesh covers ${(stats.areaError * 100).toFixed(2)} % of the section area; refine the mesh before relying on the FEA results.`);
    if (stats.badElements > 0) out.push(`${stats.badElements} elements have a minimum angle below 15°, which reduces local accuracy. Reduce the element size for a cleaner mesh.`);
    for (const n of torsion.notes) out.push(n);
    if (torsion.J > 0 && Math.abs(torsion.J / torsion.Jpolar - 1) < 0.002) out.push('J is almost equal to the polar second moment — expected only for circular sections.');
    if (shear.Asy > 0) out.push(`Shear areas use the strip (Jourawski) method: Asy = ${shear.Asy.toFixed(0)} mm², Asx = ${shear.Asx.toFixed(0)} mm². Exact for solid rectangles and circles, approximate for thin-walled open sections.`);
    if (s.analysis.stress.notes.length) out.push(...s.analysis.stress.notes);
  } else {
    out.push('No finite element analysis has been run yet, so J, Cw, the shear centre, shear areas and stress distributions are not available.');
  }
  out.push('Results are for the cross-section only. Member-level checks (buckling, lateral-torsional stability, connection design) are outside the scope of this tool.');
  return out;
}

function csv(v: string) {
  return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}
function safe(v: string) {
  return v.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 60) || 'section';
}
