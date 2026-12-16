import { it, expect } from 'vitest';
import { parseDxf, assembleRings, ringsToPolySet, exportDxf } from '../src/core/geometry/dxf';
import { computeProperties } from '../src/core/props/properties';

const SAMPLE = `0
SECTION
2
HEADER
9
$INSUNITS
70
4
0
ENDSEC
0
SECTION
2
ENTITIES
0
LWPOLYLINE
8
OUTLINE
90
4
70
1
10
0
20
0
10
200
20
0
10
200
20
100
10
0
20
100
0
LWPOLYLINE
8
VOID
90
4
70
1
10
50
20
30
10
150
20
30
10
150
20
70
10
50
20
70
0
LINE
8
EXTRA
10
300
20
0
11
400
21
0
0
ENDSEC
0
EOF`;

it('parses a DXF with a void and an open line', () => {
  const r = parseDxf(SAMPLE);
  expect(r.loops.length).toBe(3);
  expect(r.layers.map((l) => l.name).sort()).toEqual(['EXTRA', 'OUTLINE', 'VOID']);
  const closed = r.loops.filter((l) => l.closed);
  expect(closed.length).toBe(2);
  const asm = assembleRings(closed);
  expect(asm.rings.length).toBe(2);
  const ps = ringsToPolySet(asm.rings);
  expect(ps.length).toBe(1);
  expect(ps[0].length).toBe(2); // outer + one hole
  const p = computeProperties(ps);
  expect(Math.abs(p.area - (200 * 100 - 100 * 40))).toBeLessThan(1e-6);
});

it('round-trips exported DXF', () => {
  const ps = [[[{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 0, y: 50 }]]];
  const text = exportDxf([{ name: 'A', color: '#fff', geometry: ps }]);
  const r = parseDxf(text);
  const asm = assembleRings(r.loops, 0.001);
  const back = ringsToPolySet(asm.rings);
  expect(Math.abs(computeProperties(back).area - 5000)).toBeLessThan(1e-6);
});
