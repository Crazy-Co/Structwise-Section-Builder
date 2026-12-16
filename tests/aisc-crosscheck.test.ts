import { it } from 'vitest';
import fs from 'node:fs';
import { generateMesh } from '../src/core/mesh/mesh';
import { solveTorsion } from '../src/core/props/torsion';
import { computeProperties } from '../src/core/props/properties';
import { geometryFromDb } from '../src/core/geometry/shapes';

it('AISC cross-check', () => {
  const data = JSON.parse(fs.readFileSync('src/core/db/data/aisc.json', 'utf8'));
  const want = ['W310X97', 'W200X46', 'W360X39', 'C310X45', 'C200X21', 'W150X24'];
  for (const s of data.sections) {
    if (!want.includes(s.desig)) continue;
    const ps = geometryFromDb(s.gen, s.dims);
    const p = computeProperties(ps);
    const m = generateMesh(ps, Math.max(1.5, (s.dims.d || 200) / 90));
    const t = solveTorsion(m, ps, { x: p.cx, y: p.cy }, p.Ix, p.Iy, p.Ixy);
    console.log(`${s.desig} gen=${s.gen} A=${(p.area/100).toFixed(2)}/${(s.props.A/100).toFixed(2)}cm2 Ix=${(p.Ix/1e6).toFixed(1)}/${(s.props.Ix/1e6).toFixed(1)}e6 J=${(t.J/1e3).toFixed(1)}/${(s.props.J/1e3).toFixed(1)}e3 (${((t.J/s.props.J-1)*100).toFixed(1)}%) Cw=${(t.Cw/1e9).toFixed(1)}/${(s.props.Cw? s.props.Cw/1e9:0).toFixed(1)}e9 SCx=${t.shearCentre.x.toFixed(2)} eo=${s.props.eo ?? '-'} x=${s.props.xbar ?? '-'} nodes=${m.nodes.length}`);
  }
});
