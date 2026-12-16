/**
 * Automated verification cases.
 *
 * Every case builds geometry, runs the real engine, and compares the result with
 * an independently evaluated closed-form solution. Nothing is compared against a
 * stored number produced by this same code.
 */
import type { PolySet } from '../types';
import { computeProperties } from '../props/properties';
import { buildTemplate } from '../geometry/shapes';
import { generateMesh } from '../mesh/mesh';
import { solveTorsion } from '../props/torsion';
import { compositeSection, BUILTIN_MATERIALS, resolveComponents } from '../material/materials';
import { circleRing, rectRing } from '../geometry/poly';
import type { SectionComponent } from '../types';

export interface VerifyCheck {
  key: string;
  label: string;
  computed: number;
  expected: number;
  tol: number; // relative tolerance
  unit: string;
  pass: boolean;
  errorPct: number;
}

export interface VerifyCase {
  id: string;
  name: string;
  reference: string;
  checks: VerifyCheck[];
  pass: boolean;
}

function check(key: string, label: string, computed: number, expected: number, tol: number, unit: string): VerifyCheck {
  const denom = Math.abs(expected) > 1e-12 ? Math.abs(expected) : 1;
  const errorPct = ((computed - expected) / denom) * 100;
  return { key, label, computed, expected, tol, unit, pass: Math.abs(errorPct) <= tol * 100, errorPct };
}

function rect(b: number, h: number): PolySet {
  return [[rectRing(-b / 2, -h / 2, b / 2, h / 2)]];
}

/** Saint-Venant torsion constant of a solid rectangle, series solution. */
export function rectJ(a: number, b: number): number {
  const [big, small] = a >= b ? [a, b] : [b, a];
  return (1 / 3) * big * small ** 3 * (1 - (0.63 * small) / big + 0.052 * (small / big) ** 5);
}

export interface VerifyOptions {
  includeFEM: boolean;
  meshSize: number;
}

export function runVerification(opts: VerifyOptions = { includeFEM: true, meshSize: 6 }): VerifyCase[] {
  const cases: VerifyCase[] = [];
  const fem = (ps: PolySet) => {
    if (!opts.includeFEM) return null;
    const mesh = generateMesh(ps, opts.meshSize);
    return { mesh, tors: solveTorsion(mesh, ps, { x: 0, y: 0 }, 1, 1, 0) };
  };

  // 1 — solid rectangle 200 x 300
  {
    const b = 200;
    const h = 300;
    const ps = rect(b, h);
    const p = computeProperties(ps);
    const checks = [
      check('A', 'Area', p.area, b * h, 1e-6, 'mm²'),
      check('Ix', 'Ix', p.Ix, (b * h ** 3) / 12, 1e-6, 'mm⁴'),
      check('Iy', 'Iy', p.Iy, (h * b ** 3) / 12, 1e-6, 'mm⁴'),
      check('Sx', 'Sx', p.SxTop, (b * h ** 2) / 6, 1e-6, 'mm³'),
      check('Zx', 'Zx (plastic)', p.Zx, (b * h ** 2) / 4, 1e-3, 'mm³'),
      check('Zy', 'Zy (plastic)', p.Zy, (h * b ** 2) / 4, 1e-3, 'mm³'),
      check('rx', 'rx', p.rx, h / Math.sqrt(12), 1e-6, 'mm'),
    ];
    if (opts.includeFEM) {
      const mesh = generateMesh(ps, opts.meshSize);
      const t = solveTorsion(mesh, ps, { x: p.cx, y: p.cy }, p.Ix, p.Iy, p.Ixy);
      checks.push(check('J', 'J (torsion, FE)', t.J, rectJ(b, h), 0.02, 'mm⁴'));
      checks.push(check('xs', 'Shear centre x (centroid for a symmetric shape)', t.shearCentre.x, 0, 0.02, 'mm'));
      checks.push(check('Jp', 'J is not the polar second moment', t.J / p.Jp, rectJ(b, h) / p.Jp, 0.02, '–'));
    }
    cases.push({ id: 'rect', name: 'Solid rectangle 200 × 300', reference: 'A = bh, I = bh³/12, Z = bh²/4, J by Saint-Venant series', checks, pass: checks.every((c) => c.pass) });
  }

  // 2 — hollow rectangle 300 x 200, t = 10
  {
    const B = 300;
    const H = 200;
    const t = 10;
    const ps: PolySet = [
      [
        rectRing(-B / 2, -H / 2, B / 2, H / 2),
        rectRing(-B / 2 + t, -H / 2 + t, B / 2 - t, H / 2 - t).reverse(),
      ],
    ];
    const p = computeProperties(ps);
    const checks = [
      check('A', 'Area', p.area, B * H - (B - 2 * t) * (H - 2 * t), 1e-6, 'mm²'),
      check('Ix', 'Ix', p.Ix, (B * H ** 3 - (B - 2 * t) * (H - 2 * t) ** 3) / 12, 1e-6, 'mm⁴'),
      check('Iy', 'Iy', p.Iy, (H * B ** 3 - (H - 2 * t) * (B - 2 * t) ** 3) / 12, 1e-6, 'mm⁴'),
      check('Zx', 'Zx (plastic)', p.Zx, (B * H ** 2) / 4 - ((B - 2 * t) * (H - 2 * t) ** 2) / 4, 1e-3, 'mm³'),
    ];
    cases.push({ id: 'rhs', name: 'Hollow rectangle 300 × 200 × 10', reference: 'Difference of two rectangles; holes handled by signed ring integrals', checks, pass: checks.every((c) => c.pass) });
  }

  // 3 — solid circle
  {
    const d = 200;
    const r = d / 2;
    const ps: PolySet = [[circleRing(0, 0, r, 720)]];
    const p = computeProperties(ps);
    const checks = [
      check('A', 'Area', p.area, Math.PI * r * r, 1e-4, 'mm²'),
      check('Ix', 'Ix', p.Ix, (Math.PI * d ** 4) / 64, 1e-4, 'mm⁴'),
      check('Jp', 'Polar I (Ix+Iy)', p.Jp, (Math.PI * d ** 4) / 32, 1e-4, 'mm⁴'),
    ];
    if (opts.includeFEM) {
      const mesh = generateMesh(ps, opts.meshSize);
      const t = solveTorsion(mesh, ps, { x: 0, y: 0 }, p.Ix, p.Iy, p.Ixy);
      checks.push(check('J', 'J (torsion, FE) = polar I for a circle', t.J, (Math.PI * d ** 4) / 32, 0.005, 'mm⁴'));
    }
    cases.push({
      id: 'circle',
      name: 'Solid circle ⌀200',
      reference: 'A = πr², I = πd⁴/64, J = πd⁴/32 (the only shape where J equals the polar second moment)',
      checks,
      pass: checks.every((c) => c.pass),
    });
  }

  // 4 — hollow circle
  {
    const D = 200;
    const t = 10;
    const di = D - 2 * t;
    const ps: PolySet = [[circleRing(0, 0, D / 2, 720), circleRing(0, 0, di / 2, 720).reverse()]];
    const p = computeProperties(ps);
    const checks = [
      check('A', 'Area', p.area, (Math.PI / 4) * (D ** 2 - di ** 2), 1e-4, 'mm²'),
      check('Ix', 'Ix', p.Ix, (Math.PI / 64) * (D ** 4 - di ** 4), 1e-4, 'mm⁴'),
    ];
    if (opts.includeFEM) {
      const mesh = generateMesh(ps, Math.min(opts.meshSize, 2.5));
      const tt = solveTorsion(mesh, ps, { x: 0, y: 0 }, p.Ix, p.Iy, p.Ixy);
      checks.push(check('J', 'J (torsion, FE) for a hollow circle', tt.J, (Math.PI / 32) * (D ** 4 - di ** 4), 0.02, 'mm⁴'));
    }
    cases.push({ id: 'chs', name: 'Hollow circle ⌀200 × 10', reference: 'π/4(D²−d²), π/64(D⁴−d⁴), J = π/32(D⁴−d⁴)', checks, pass: checks.every((c) => c.pass) });
  }

  // 5 — I section without fillets
  {
    const h = 400;
    const b = 200;
    const tw = 10;
    const tf = 16;
    const ps = buildTemplate('ibeam', { h, b, tw, tf, r1: 0, r2: 0, alpha: 0 });
    const p = computeProperties(ps);
    const hw = h - 2 * tf;
    const checks = [
      check('A', 'Area', p.area, 2 * b * tf + hw * tw, 1e-5, 'mm²'),
      check('Ix', 'Ix', p.Ix, (b * h ** 3 - (b - tw) * hw ** 3) / 12, 1e-5, 'mm⁴'),
      check('Iy', 'Iy', p.Iy, (2 * tf * b ** 3 + hw * tw ** 3) / 12, 1e-5, 'mm⁴'),
      check('Zx', 'Zx (plastic)', p.Zx, b * tf * (h - tf) + tw * (h / 2 - tf) ** 2, 1e-3, 'mm³'),
      check('Sx', 'Sx (elastic)', p.SxTop, (b * h ** 3 - (b - tw) * hw ** 3) / 12 / (h / 2), 1e-5, 'mm³'),
    ];
    cases.push({ id: 'ibeam', name: 'I-section 400 × 200 × 10 × 16', reference: 'Sum of three rectangles; plastic modulus from the equal-area axis', checks, pass: checks.every((c) => c.pass) });
  }

  // 6 — channel, shear centre against thin-walled theory
  {
    const h = 200;
    const b = 80;
    const tw = 7;
    const tf = 11;
    const ps = buildTemplate('channel', { h, b, tw, tf, r1: 0 });
    const p = computeProperties(ps);
    const A = 2 * b * tf + (h - 2 * tf) * tw;
    const Ix = (b * h ** 3 - (b - tw) * (h - 2 * tf) ** 3) / 12;
    const webCx = -b / 2 + tw / 2;
    const checks = [
      check('A', 'Area', p.area, A, 1e-5, 'mm²'),
      check('Ix', 'Ix', p.Ix, Ix, 1e-5, 'mm⁴'),
      check('cx', 'Centroid from web centreline', p.cx - webCx, (2 * b * tf * (b / 2 - tw / 2)) / A, 1e-4, 'mm'),
    ];
    if (opts.includeFEM) {
      const mesh = generateMesh(ps, Math.min(opts.meshSize, 3));
      const t = solveTorsion(mesh, ps, { x: p.cx, y: p.cy }, p.Ix, p.Iy, p.Ixy);
      // thin-walled open section: J ~ sum(b t^3)/3
      const jThin = (2 * b * tf ** 3 + (h - 2 * tf) * tw ** 3) / 3;
      checks.push(check('J', 'J (torsion, FE) vs thin-walled Σbt³/3', t.J, jThin, 0.25, 'mm⁴'));
      const webCentre = -b / 2 + tw / 2;
      const eFEM = Math.abs(p.cx + t.shearCentre.x - webCentre);
      checks.push(
        check('e', 'Shear centre offset from the web centreline, vs thin-walled e = 3b²tf/(6b·tf + h·tw)', eFEM, (3 * b * b * tf) / (6 * b * tf + h * tw), 0.12, 'mm'),
      );
    }
    cases.push({
      id: 'channel',
      name: 'Channel 200 × 80 × 7 × 11',
      reference: 'Elastic properties exact; shear centre compared with thin-walled theory (approximate reference)',
      checks,
      pass: checks.every((c) => c.pass),
    });
  }

  // 7 — composite: steel plate + concrete plate
  {
    const steel: SectionComponent = {
      id: 's1',
      name: 'Steel plate',
      color: '#1F7A8C',
      visible: true,
      locked: false,
      materialId: 'steel-s355',
      transform: { dx: 0, dy: -75, rot: 0, mirrorX: false, mirrorY: false },
      source: { kind: 'template', template: 'rect', params: { b: 100, h: 100 } },
      geometry: rect(100, 100),
    };
    const concrete: SectionComponent = {
      ...steel,
      id: 'c1',
      name: 'Concrete plate',
      materialId: 'concrete-m30',
      color: '#B9C4CC',
      transform: { dx: 0, dy: 75, rot: 0, mirrorX: false, mirrorY: false },
    };
    const comps = resolveComponents([steel, concrete]);
    const comp = compositeSection(comps, BUILTIN_MATERIALS, 'steel-s355');
    const n = BUILTIN_MATERIALS.find((m) => m.id === 'concrete-m30')!.E / BUILTIN_MATERIALS.find((m) => m.id === 'steel-s355')!.E;
    const A1 = 100 * 100;
    const A2 = n * 100 * 100;
    const At = A1 + A2;
    const cy = (A1 * -75 + A2 * 75) / At;
    const Ix =
      (100 * 100 ** 3) / 12 +
      A1 * (-75 - cy) ** 2 +
      n * ((100 * 100 ** 3) / 12 + A2 / n * (75 - cy) ** 2);
    const checks = [
      check('At', 'Transformed area', comp.areaTransformed, At, 1e-5, 'mm²'),
      check('cy', 'Composite centroid y', comp.cy, cy, 1e-5, 'mm'),
      check('Ix', 'Transformed Ix', comp.Ix, Ix, 1e-5, 'mm⁴'),
      check('Ageo', 'Geometric area (untransformed)', comp.areaGeometric, 2 * A1, 1e-5, 'mm²'),
    ];
    cases.push({
      id: 'composite',
      name: 'Composite: 100×100 steel + 100×100 concrete',
      reference: 'Transformed section method with n = E_concrete / E_steel',
      checks,
      pass: checks.every((c) => c.pass),
    });
  }

  // 8 — asymmetric built-up: two offset rectangles
  {
    const a = rect(60, 200);
    const bgeom = rect(120, 40);
    const comps = [
      {
        id: 'p1',
        name: 'Plate A',
        color: '#1F7A8C',
        materialId: 'steel-s355',
        transform: { dx: 0, dy: 0, rot: 0, mirrorX: false, mirrorY: false },
        source: { kind: 'template' as const, template: 'rect' as const, params: {} },
        geometry: a,
        visible: true,
        locked: false,
      },
      {
        id: 'p2',
        name: 'Plate B',
        color: '#2E8FA3',
        materialId: 'steel-s355',
        transform: { dx: 90, dy: 60, rot: 0, mirrorX: false, mirrorY: false },
        source: { kind: 'template' as const, template: 'rect' as const, params: {} },
        geometry: bgeom,
        visible: true,
        locked: false,
      },
    ];
    const comp = compositeSection(resolveComponents(comps), BUILTIN_MATERIALS, 'steel-s355');
    const A1 = 60 * 200;
    const A2 = 120 * 40;
    const A = A1 + A2;
    const cx = (A1 * 0 + A2 * 90) / A;
    const cy = (A1 * 0 + A2 * 60) / A;
    const Ix = (60 * 200 ** 3) / 12 + A1 * cy ** 2 + (120 * 40 ** 3) / 12 + A2 * (60 - cy) ** 2;
    const Iy = (200 * 60 ** 3) / 12 + A1 * cx ** 2 + (40 * 120 ** 3) / 12 + A2 * (90 - cx) ** 2;
    const Ixy = A1 * (0 - cx) * (0 - cy) + A2 * (90 - cx) * (60 - cy);
    const checks = [
      check('A', 'Area', comp.areaGeometric, A, 1e-5, 'mm²'),
      check('cx', 'Centroid x', comp.cxGeometric, cx, 1e-5, 'mm'),
      check('cy', 'Centroid y', comp.cyGeometric, cy, 1e-5, 'mm'),
      check('Ix', 'Ix', comp.IxGeometric, Ix, 1e-5, 'mm⁴'),
      check('Iy', 'Iy', comp.IyGeometric, Iy, 1e-5, 'mm⁴'),
      check('Ixy', 'Ixy', comp.IxyGeometric, Ixy, 1e-4, 'mm⁴'),
    ];
    cases.push({
      id: 'builtup',
      name: 'Asymmetric built-up: 60×200 + 120×40 at (90, 60)',
      reference: 'Parallel axis theorem on two offset plates, including the product of inertia',
      checks,
      pass: checks.every((c) => c.pass),
    });
  }

  // 9 — RCC beam (uncracked transformed section): 300×500 concrete + 3 Ø20 steel bars at cover 50mm
  {
    const b = 300;
    const h = 500;
    const dBar = 20;
    const yBar = -200; // 50mm from bottom face (-250)
    const concrete: SectionComponent = {
      id: 'rcc-c',
      name: 'Concrete 300×500',
      color: '#B9C4CC',
      materialId: 'concrete-m30',
      transform: { dx: 0, dy: 0, rot: 0, mirrorX: false, mirrorY: false },
      source: { kind: 'template', template: 'rect', params: { b, h } },
      geometry: rect(b, h),
      visible: true,
      locked: false,
    };
    const barXs = [-90, 0, 90];
    const rebars: SectionComponent[] = barXs.map((bx, idx) => ({
      id: `rcc-s${idx}`,
      name: `Rebar Ø20 #${idx + 1}`,
      color: '#1F7A8C',
      materialId: 'steel-s355',
      transform: { dx: bx, dy: yBar, rot: 0, mirrorX: false, mirrorY: false },
      source: { kind: 'template', template: 'circle', params: { d: dBar } },
      geometry: [[circleRing(0, 0, dBar / 2, 128)]],
      visible: true,
      locked: false,
    }));
    // Put concrete BEFORE rebars (standard user order) to verify overlap priority works automatically
    const comps = resolveComponents([concrete, ...rebars], BUILTIN_MATERIALS);
    const comp = compositeSection(comps, BUILTIN_MATERIALS, 'concrete-m30');
    const Ec = BUILTIN_MATERIALS.find((m) => m.id === 'concrete-m30')!.E;
    const Es = BUILTIN_MATERIALS.find((m) => m.id === 'steel-s355')!.E;
    const m = Es / Ec;
    const Ac = b * h;
    const As = 3 * Math.PI * (dBar / 2) ** 2;
    const At = Ac + (m - 1) * As;
    const cy = ((m - 1) * As * yBar) / At;
    const IbarLocal = 3 * (Math.PI * dBar ** 4) / 64;
    const Ix = (b * h ** 3) / 12 + Ac * cy ** 2 + (m - 1) * (IbarLocal + As * (yBar - cy) ** 2);
    const checks = [
      check('At', 'Transformed area A* = bh + (m−1)As', comp.areaTransformed, At, 1e-3, 'mm²'),
      check('cy', 'Transformed neutral axis ȳ', comp.cy, cy, 5e-3, 'mm'),
      check('Ix', 'Transformed Ix*', comp.Ix, Ix, 1e-3, 'mm⁴'),
    ];
    cases.push({
      id: 'rcc',
      name: 'RCC beam 300×500 + 3 Ø20 bars (M30 + S355)',
      reference: 'Uncracked transformed RCC section: A* = bh + (m−1)As, m = Es/Ec',
      checks,
      pass: checks.every((c) => c.pass),
    });
  }

  return cases;
}
