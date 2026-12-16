import { it, expect } from 'vitest';
import fs from 'node:fs';
import { buildReport } from '../src/core/report/report';
import { buildTemplate } from '../src/core/geometry/shapes';
import { computeProperties } from '../src/core/props/properties';
import { generateMesh, meshStats } from '../src/core/mesh/mesh';
import { solveTorsion } from '../src/core/props/torsion';
import { shearAreas } from '../src/core/props/shear';
import { computeStressField } from '../src/core/stress/stress';
import { emptyProject } from '../src/core/project/project';

it('builds a multi-page PDF report', () => {
  const geo = buildTemplate('ibeam', { h: 400, b: 200, tw: 10, tf: 16, r1: 15, r2: 0, alpha: 0 });
  const p = computeProperties(geo);
  const mesh = generateMesh(geo, 6);
  const stats = meshStats(mesh, geo);
  const torsion = solveTorsion(mesh, geo, { x: p.cx, y: p.cy }, p.Ix, p.Iy, p.Ixy);
  const shear = shearAreas(geo, p);
  const project = emptyProject();
  const stress = computeStressField(mesh, geo, p, torsion, project.loadCases[0]);
  const doc = buildReport({
    project,
    geometry: geo,
    components: [{ name: 'I-beam', material: 'Structural Steel S355', color: '#1F7A8C', area: p.area, geometry: geo }],
    props: p,
    composite: null,
    torsion,
    shear,
    stress,
    meshStats: stats,
    loadCase: project.loadCases[0],
    warnings: ['Test warning'],
    units: 'mm',
  });
  const pages = doc.getNumberOfPages();
  console.log('pages', pages, 'J', torsion.J.toExponential(4));
  expect(pages).toBeGreaterThanOrEqual(2);
  const buf = Buffer.from(doc.output('arraybuffer'));
  fs.writeFileSync('/scratch/work/report-test.pdf', buf);
  expect(buf.length).toBeGreaterThan(10000);
});
