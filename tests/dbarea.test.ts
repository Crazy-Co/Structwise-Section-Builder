import { it } from 'vitest';
import fs from 'node:fs';
import { computeProperties } from '../src/core/props/properties';
import { geometryFromDb } from '../src/core/geometry/shapes';

it('generated geometry area vs catalogue', () => {
  for (const lib of ['aisc', 'en', 'is']) {
    const data = JSON.parse(fs.readFileSync(`src/core/db/data/${lib}.json`, 'utf8'));
    const errs: number[] = [];
    let worst = { d: '', e: 0 };
    for (const s of data.sections) {
      if (!s.props?.A) continue;
      const p = computeProperties(geometryFromDb(s.gen, s.dims));
      const e = (p.area / s.props.A - 1) * 100;
      errs.push(e);
      if (Math.abs(e) > Math.abs(worst.e)) worst = { d: s.desig, e };
    }
    errs.sort((a, b) => a - b);
    const med = errs[Math.floor(errs.length / 2)];
    const p90 = errs[Math.floor(errs.length * 0.9)];
    console.log(`${lib}: n=${errs.length} median=${med.toFixed(2)}% p90=${p90.toFixed(2)}% worst=${worst.d} ${worst.e.toFixed(1)}%`);
  }
});
