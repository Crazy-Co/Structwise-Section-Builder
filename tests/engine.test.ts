import { describe, it, expect } from 'vitest';
import { runVerification } from '../src/core/verify/cases';

describe('verification suite', () => {
  it('matches closed-form solutions', () => {
    const cases = runVerification({ includeFEM: true, meshSize: 6 });
    for (const c of cases) {
      for (const k of c.checks) {
        console.log(
          `${c.pass ? 'PASS' : 'FAIL'} | ${c.id.padEnd(10)} ${k.key.padEnd(4)} computed=${k.computed.toPrecision(8)} expected=${k.expected.toPrecision(8)} err=${k.errorPct.toFixed(4)}% tol=${(k.tol*100).toFixed(2)}%`,
        );
      }
    }
    const failed = cases.filter((c) => !c.pass);
    expect(failed.map((f) => f.id)).toEqual([]);
  }, 120000);
});

import { buildTemplate as bt } from '../src/core/geometry/shapes';
import { computeProperties as cp2 } from '../src/core/props/properties';

describe('fillet geometry', () => {
  it('I-section with root fillets has the expected area', () => {
    const h = 400, b = 200, tw = 10, tf = 16, r1 = 15;
    const p = cp2(bt('ibeam', { h, b, tw, tf, r1, r2: 0, alpha: 0 }));
    const plain = 2 * b * tf + (h - 2 * tf) * tw;
    const fillet = 4 * (r1 * r1 - (Math.PI * r1 * r1) / 4);
    const err = Math.abs(p.area - (plain + fillet)) / (plain + fillet);
    console.log(`ibeam fillets: A=${p.area.toFixed(3)} expected=${(plain + fillet).toFixed(3)} err=${(err * 100).toFixed(3)}%`);
    expect(err).toBeLessThan(0.005);
  });
  it('channel with root fillets has the expected area', () => {
    const h = 200, b = 80, tw = 7, tf = 11, r1 = 9;
    const p = cp2(bt('channel', { h, b, tw, tf, r1 }));
    const plain = 2 * b * tf + (h - 2 * tf) * tw;
    const fillet = 2 * (r1 * r1 - (Math.PI * r1 * r1) / 4);
    const err = Math.abs(p.area - (plain + fillet)) / (plain + fillet);
    console.log(`channel fillets: A=${p.area.toFixed(3)} expected=${(plain + fillet).toFixed(3)} err=${(err * 100).toFixed(3)}%`);
    expect(err).toBeLessThan(0.02);
  });
});
