/**
 * Cross-sectional stress engine.
 *
 * Normal stress uses the general unsymmetric bending relation, solved from
 *     [Ix  Ixy][b]   [Mx]
 *     [Ixy Iy ][a] = [My]      sigma = N/A + a·x + b·y
 * which reduces to Mx·y/Ix for a section with Ixy = 0. Transverse shear comes
 * from the Jourawski strip solution; torsional shear from the finite element
 * Prandtl stress function. Nothing here assumes a doubly symmetric shape.
 */
import type { DesignLimits, LoadCase, Material, PolySet } from '../types';
import { meshTriView, type Mesh } from '../mesh/mesh';
import type { GeoProps } from '../props/properties';
import type { TorsionResult } from '../props/torsion';
import type { ComponentGeometry, CompositeResult } from '../material/materials';
import { materialById } from '../material/materials';
import { pointInPolySet } from '../geometry/poly';
import { shearStressAt } from '../props/shear';

export interface StressResultants {
  /** Net normal stress (axial + bending) resultants */
  netTensionForce: number; // kN (>= 0)
  netCompressionForce: number; // kN (<= 0)
  netForceSum: number; // kN (should equal applied N)
  netTensionArea: number; // mm²
  netCompressionArea: number; // mm²
  tensionCentroid: { x: number; y: number } | null;
  compressionCentroid: { x: number; y: number } | null;
  leverArm: number; // mm between tension & compression centroids
  /** Direct axial force N */
  axialForce: number; // kN
  /** Induced axial tension/compression forces from bending about x (Mx) & y (My) individually */
  bendXTensionForce: number; // kN (>= 0)
  bendXCompressionForce: number; // kN (<= 0)
  bendXLeverArm: number; // mm
  bendYTensionForce: number; // kN (>= 0)
  bendYCompressionForce: number; // kN (<= 0)
  bendYLeverArm: number; // mm
  /** Bending-only (excluding axial N) resultants */
  bendTensionForce: number; // kN (>= 0)
  bendCompressionForce: number; // kN (<= 0)
  bendLeverArm: number; // mm
  bendCouple: number; // kNm (= bendTensionForce * bendLeverArm / 1000)
  /** Neutral axis where sigmaNormal = 0: a*(x - cx) + b*(y - cy) + axial = 0 */
  neutralAxis: { active: boolean; p0: { x: number; y: number }; p1: { x: number; y: number }; angleDeg: number } | null;
}

export interface StressField {
  sigmaAxial: Float64Array;
  sigmaBendX: Float64Array;
  sigmaBendY: Float64Array;
  sigmaBend: Float64Array;
  sigmaTension: Float64Array;
  sigmaCompression: Float64Array;
  sigmaNormal: Float64Array;
  tauVx: Float64Array;
  tauVy: Float64Array;
  tauShear: Float64Array;
  tauTorsion: Float64Array;
  tauTotal: Float64Array;
  sigmaVm: Float64Array;
  extremes: {
    sigmaMin: number;
    sigmaMax: number;
    tauMax: number;
    vmMax: number;
    sigmaMinAt: { x: number; y: number };
    sigmaMaxAt: { x: number; y: number };
    tauMaxAt: { x: number; y: number };
    vmMaxAt: { x: number; y: number };
  };
  resultants: StressResultants;
  /** Optional per-node material yield strength (MPa) populated on multi-material models */
  nodeFy?: Float64Array;
  /** coefficients of the linear bending stress field */
  a: number;
  b: number;
  axial: number;
  /** closed-form extremes used as an independent check */
  analytic: { sigmaMax: number; sigmaMin: number; tauTorsionMax: number };
  notes: string[];
}

const N_TO_MM = 1000; // kN -> N
const KNM_TO_NMM = 1e6; // kNm -> N·mm

export interface CompositeStressOptions {
  composite: CompositeResult;
  comps: ComponentGeometry[];
  materials: Material[];
  referenceMaterialId: string;
}

export function computeStressField(
  mesh: Mesh,
  ps: PolySet,
  props: GeoProps,
  torsion: TorsionResult | null,
  load: LoadCase,
  compositeOpts?: CompositeStressOptions,
  nodeMatOpts?: { comps: ComponentGeometry[]; materials: Material[] },
): StressField {
  const notes: string[] = [];
  const n = mesh.nodes.length;
  const sigmaAxial = new Float64Array(n);
  const sigmaBendX = new Float64Array(n);
  const sigmaBendY = new Float64Array(n);
  const sigmaBend = new Float64Array(n);
  const sigmaTension = new Float64Array(n);
  const sigmaCompression = new Float64Array(n);
  const sigmaNormal = new Float64Array(n);
  const tauVx = new Float64Array(n);
  const tauVy = new Float64Array(n);
  const tauShear = new Float64Array(n);
  const tauTorsion = new Float64Array(n);
  const tauTotal = new Float64Array(n);
  const sigmaVm = new Float64Array(n);

  const useComp = Boolean(compositeOpts && compositeOpts.composite.multiMaterial);
  const compRes = compositeOpts?.composite;
  const refMat = compositeOpts ? materialById(compositeOpts.materials, compositeOpts.referenceMaterialId) : null;
  const compRatios = compositeOpts
    ? compositeOpts.comps.map((cg) => ({
        cg,
        n: refMat && refMat.E > 0 ? materialById(compositeOpts.materials, cg.materialId).E / refMat.E : 1,
      }))
    : [];

  const A = useComp && compRes ? compRes.areaTransformed : props.area;
  const cxRef = useComp && compRes ? compRes.cx : props.cx;
  const cyRef = useComp && compRes ? compRes.cy : props.cy;
  const IxRef = useComp && compRes ? compRes.Ix : props.Ix;
  const IyRef = useComp && compRes ? compRes.Iy : props.Iy;
  const IxyRef = useComp && compRes ? compRes.Ixy : props.Ixy;

  const axial = A > 0 ? (load.N * N_TO_MM) / A : 0;
  const Mx = load.Mx * KNM_TO_NMM;
  const My = load.My * KNM_TO_NMM;
  const det = IxRef * IyRef - IxyRef * IxyRef;
  let a = 0;
  let b = 0;
  if (Math.abs(det) > 1e-9) {
    b = (Mx * IyRef - My * IxyRef) / det;
    a = (My * IxRef - Mx * IxyRef) / det;
  } else if (Math.abs(IxRef) > 1e-9) {
    b = Mx / IxRef;
    notes.push('Ixy is not zero but the section is nearly degenerate; bending stress uses Mx/Ix only.');
  }
  const Vx = load.Vx * N_TO_MM;
  const Vy = load.Vy * N_TO_MM;
  const T = load.T * KNM_TO_NMM;
  const J = torsion?.J ?? 0;
  const Gtheta = J > 1e-12 ? T / J : 0;
  if (Math.abs(load.T) > 1e-12 && J <= 1e-12) notes.push('A torque was applied but J is not available — torsional shear is not computed.');

  let sigmaMin = Infinity;
  let sigmaMax = -Infinity;
  let tauMax = 0;
  let vmMax = 0;
  let sigmaMinAt = { x: 0, y: 0 };
  let sigmaMaxAt = { x: 0, y: 0 };
  let tauMaxAt = { x: 0, y: 0 };
  let vmMaxAt = { x: 0, y: 0 };

  const modularRatioAt = (p: { x: number; y: number }): number => {
    if (!useComp) return 1;
    for (const item of compRatios) {
      if (item.cg.net.length && pointInPolySet(p, item.cg.net)) return item.n;
    }
    for (const item of compRatios) {
      if (item.cg.world.length && pointInPolySet(p, item.cg.world)) return item.n;
    }
    return 1;
  };

  const nodeComps = nodeMatOpts?.comps ?? compositeOpts?.comps;
  const nodeMats = nodeMatOpts?.materials ?? compositeOpts?.materials;
  const compFyList =
    nodeComps && nodeMats
      ? nodeComps.map((cg) => ({ cg, fy: materialById(nodeMats, cg.materialId).fy }))
      : [];
  const multiFy = compFyList.length >= 2 && new Set(compFyList.map((x) => x.fy)).size > 1;
  const nodeFy = multiFy ? new Float64Array(n) : undefined;
  const defaultFy = compFyList[0]?.fy ?? refMat?.fy ?? 355;

  const fyAt = (p: { x: number; y: number }): number => {
    for (const item of compFyList) {
      if (item.cg.net.length && pointInPolySet(p, item.cg.net)) return item.fy;
    }
    for (const item of compFyList) {
      if (item.cg.world.length && pointInPolySet(p, item.cg.world)) return item.fy;
    }
    return defaultFy;
  };

  for (let i = 0; i < n; i++) {
    const p = mesh.nodes[i];
    if (nodeFy) nodeFy[i] = fyAt(p);
    const x = p.x - cxRef;
    const y = p.y - cyRef;
    const modN = modularRatioAt(p);
    sigmaAxial[i] = modN * axial;
    sigmaBendX[i] = modN * (b * y);
    sigmaBendY[i] = modN * (a * x);
    sigmaBend[i] = sigmaBendX[i] + sigmaBendY[i];
    sigmaNormal[i] = sigmaAxial[i] + sigmaBend[i];
    sigmaTension[i] = Math.max(0, sigmaNormal[i]);
    sigmaCompression[i] = Math.min(0, sigmaNormal[i]);
    const sh = shearStressAt(ps, props, p.x, p.y, Vx, Vy);
    tauVx[i] = sh.tauX;
    tauVy[i] = sh.tauY;
    tauShear[i] = Math.hypot(sh.tauX, sh.tauY);
    tauTorsion[i] = torsion ? Math.abs(Gtheta) * torsion.tauUnit[i] : 0;
    tauTotal[i] = Math.hypot(tauShear[i], tauTorsion[i]);
    sigmaVm[i] = Math.sqrt(sigmaNormal[i] * sigmaNormal[i] + 3 * tauTotal[i] * tauTotal[i]);
    if (sigmaNormal[i] < sigmaMin) {
      sigmaMin = sigmaNormal[i];
      sigmaMinAt = { x: p.x, y: p.y };
    }
    if (sigmaNormal[i] > sigmaMax) {
      sigmaMax = sigmaNormal[i];
      sigmaMaxAt = { x: p.x, y: p.y };
    }
    if (tauTotal[i] > tauMax) {
      tauMax = tauTotal[i];
      tauMaxAt = { x: p.x, y: p.y };
    }
    if (sigmaVm[i] > vmMax) {
      vmMax = sigmaVm[i];
      vmMaxAt = { x: p.x, y: p.y };
    }
  }

  // independent closed-form check on the normal stress extremes
  const sxTop = props.SxTop > 1e-9 ? (Mx / props.SxTop) : 0;
  const sxBot = props.SxBot > 1e-9 ? (Mx / props.SxBot) : 0;
  const syR = props.SyRight > 1e-9 ? My / props.SyRight : 0;
  const syL = props.SyLeft > 1e-9 ? My / props.SyLeft : 0;
  const analyticMax = axial + Math.max(sxTop, sxBot, 0) + Math.max(syR, syL, 0);
  const analyticMin = axial - Math.max(Math.abs(sxTop), Math.abs(sxBot), 0) - Math.max(Math.abs(syR), Math.abs(syL), 0);
  if (Math.abs(props.Ixy) > 1e-6 * Math.sqrt(props.Ix * props.Iy) && Math.abs(props.Ixy) > 0) {
    notes.push('Ixy is significant: the section is unsymmetric, so the principal axes are inclined and the per-axis section moduli do not bound the stress.');
  }
  if (props.area <= 0) notes.push('Section area is zero — stresses cannot be evaluated.');

  const triMod = useComp
    ? (() => {
        const tm: number[] = [];
        meshTriView(mesh, (i0, i1, i2) => {
          const p0 = mesh.nodes[i0];
          const p1 = mesh.nodes[i1];
          const p2 = mesh.nodes[i2];
          tm.push(modularRatioAt({ x: (p0.x + p1.x + p2.x) / 3, y: (p0.y + p1.y + p2.y) / 3 }));
        });
        return new Float64Array(tm);
      })()
    : undefined;
  const resultants = computeResultants(
    mesh,
    ps,
    { ...props, cx: cxRef, cy: cyRef },
    sigmaNormal,
    sigmaBend,
    sigmaBendX,
    sigmaBendY,
    load.N,
    a,
    b,
    axial,
    triMod,
  );

  return {
    sigmaAxial,
    sigmaBendX,
    sigmaBendY,
    sigmaBend,
    sigmaTension,
    sigmaCompression,
    sigmaNormal,
    tauVx,
    tauVy,
    tauShear,
    tauTorsion,
    tauTotal,
    sigmaVm,
    nodeFy,
    extremes: {
      sigmaMin: Number.isFinite(sigmaMin) ? sigmaMin : 0,
      sigmaMax: Number.isFinite(sigmaMax) ? sigmaMax : 0,
      tauMax,
      vmMax,
      sigmaMinAt,
      sigmaMaxAt,
      tauMaxAt,
      vmMaxAt,
    },
    resultants,
    a,
    b,
    axial,
    analytic: {
      sigmaMax: analyticMax,
      sigmaMin: analyticMin,
      tauTorsionMax: torsion ? Math.abs(Gtheta) * maxOf(torsion.tauUnit) : 0,
    },
    notes,
  };
}

function integrateSignedField(mesh: Mesh, valAt: (nodeIdx: number) => number, triMod?: Float64Array) {
  let areaPos = 0;
  let areaNeg = 0;
  let forcePos = 0; // N
  let forceNeg = 0; // N
  let mxPos = 0;
  let myPos = 0;
  let mxNeg = 0;
  let myNeg = 0;

  const clipSide = (pts: { x: number; y: number; v: number }[], keepPos: boolean) => {
    const inside = (v: number) => (keepPos ? v >= 0 : v <= 0);
    const res: { x: number; y: number; v: number }[] = [];
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      const q = pts[(i + 1) % pts.length];
      const pi = inside(p.v);
      const qi = inside(q.v);
      if (pi) res.push(p);
      if (pi !== qi) {
        const t = p.v / (p.v - q.v || 1e-18);
        res.push({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t, v: 0 });
      }
    }
    return res;
  };

  let ti = 0;
  meshTriView(mesh, (i0, i1, i2) => {
    const s = triMod ? triMod[ti++] : 1;
    const tri = [
      { x: mesh.nodes[i0].x, y: mesh.nodes[i0].y, v: valAt(i0) * s },
      { x: mesh.nodes[i1].x, y: mesh.nodes[i1].y, v: valAt(i1) * s },
      { x: mesh.nodes[i2].x, y: mesh.nodes[i2].y, v: valAt(i2) * s },
    ];
    for (const keepPos of [true, false]) {
      const poly = clipSide(tri, keepPos);
      if (poly.length < 3) continue;
      const q0 = poly[0];
      for (let j = 1; j < poly.length - 1; j++) {
        const q1 = poly[j];
        const q2 = poly[j + 1];
        const dA = Math.abs((q1.x - q0.x) * (q2.y - q0.y) - (q2.x - q0.x) * (q1.y - q0.y)) / 2;
        if (dA < 1e-12) continue;
        const f = (dA * (q0.v + q1.v + q2.v)) / 3;
        const m01x = (q0.x + q1.x) / 2, m01y = (q0.y + q1.y) / 2, w01 = (q0.v + q1.v) / 2;
        const m12x = (q1.x + q2.x) / 2, m12y = (q1.y + q2.y) / 2, w12 = (q1.v + q2.v) / 2;
        const m20x = (q2.x + q0.x) / 2, m20y = (q2.y + q0.y) / 2, w20 = (q2.v + q0.v) / 2;
        const mx = (dA / 3) * (m01x * w01 + m12x * w12 + m20x * w20);
        const my = (dA / 3) * (m01y * w01 + m12y * w12 + m20y * w20);
        if (keepPos) {
          areaPos += dA;
          forcePos += f;
          mxPos += mx;
          myPos += my;
        } else {
          areaNeg += dA;
          forceNeg += f;
          mxNeg += mx;
          myNeg += my;
        }
      }
    }
  });

  const tensionCentroid = Math.abs(forcePos) > 1e-9 ? { x: mxPos / forcePos, y: myPos / forcePos } : null;
  const compressionCentroid = Math.abs(forceNeg) > 1e-9 ? { x: mxNeg / forceNeg, y: myNeg / forceNeg } : null;
  const leverArm =
    tensionCentroid && compressionCentroid
      ? Math.hypot(tensionCentroid.x - compressionCentroid.x, tensionCentroid.y - compressionCentroid.y)
      : 0;

  return {
    areaPos,
    areaNeg,
    tensionForce: forcePos / 1000,
    compressionForce: forceNeg / 1000,
    tensionCentroid,
    compressionCentroid,
    leverArm,
  };
}

function computeResultants(
  mesh: Mesh,
  ps: PolySet,
  props: GeoProps,
  sigmaNormal: Float64Array,
  sigmaBend: Float64Array,
  sigmaBendX: Float64Array,
  sigmaBendY: Float64Array,
  axialForce: number,
  a: number,
  b: number,
  axial: number,
  triMod?: Float64Array,
): StressResultants {
  const strainBendX = (i: number) => b * (mesh.nodes[i].y - props.cy);
  const strainBendY = (i: number) => a * (mesh.nodes[i].x - props.cx);
  const strainBend = (i: number) => strainBendX(i) + strainBendY(i);
  const net = integrateSignedField(mesh, triMod ? (i) => axial + strainBend(i) : (i) => sigmaNormal[i], triMod);
  const bend = integrateSignedField(mesh, triMod ? strainBend : (i) => sigmaBend[i], triMod);
  const bendX = integrateSignedField(mesh, triMod ? strainBendX : (i) => sigmaBendX[i], triMod);
  const bendY = integrateSignedField(mesh, triMod ? strainBendY : (i) => sigmaBendY[i], triMod);

  let neutralAxis: StressResultants['neutralAxis'] = null;
  const grad = Math.hypot(a, b);
  if (grad > 1e-12 && ps.length) {
    const span = Math.max(props.bbox.w, props.bbox.h, 100) * 1.4;
    // Closest point on a*(x - cx) + b*(y - cy) + axial = 0 to centroid
    const t0 = -axial / (a * a + b * b);
    const px = props.cx + a * t0;
    const py = props.cy + b * t0;
    const tx = -b / grad;
    const ty = a / grad;
    neutralAxis = {
      active: true,
      p0: { x: px - tx * span, y: py - ty * span },
      p1: { x: px + tx * span, y: py + ty * span },
      angleDeg: (Math.atan2(ty, tx) * 180) / Math.PI,
    };
  }

  return {
    netTensionForce: net.tensionForce,
    netCompressionForce: net.compressionForce,
    netForceSum: net.tensionForce + net.compressionForce,
    netTensionArea: net.areaPos,
    netCompressionArea: net.areaNeg,
    tensionCentroid: net.tensionCentroid,
    compressionCentroid: net.compressionCentroid,
    leverArm: net.leverArm,
    axialForce,
    bendXTensionForce: bendX.tensionForce,
    bendXCompressionForce: bendX.compressionForce,
    bendXLeverArm: bendX.leverArm,
    bendYTensionForce: bendY.tensionForce,
    bendYCompressionForce: bendY.compressionForce,
    bendYLeverArm: bendY.leverArm,
    bendTensionForce: bend.tensionForce,
    bendCompressionForce: bend.compressionForce,
    bendLeverArm: bend.leverArm,
    bendCouple: (bend.tensionForce * bend.leverArm) / 1000,
    neutralAxis,
  };
}

function maxOf(a: Float64Array): number {
  let m = 0;
  for (let i = 0; i < a.length; i++) if (Math.abs(a[i]) > m) m = Math.abs(a[i]);
  return m;
}

export type StressFieldKey =
  | 'sigma'
  | 'tension'
  | 'compression'
  | 'axial'
  | 'bendX'
  | 'bendY'
  | 'bend'
  | 'tauX'
  | 'tauY'
  | 'tauShear'
  | 'torsion'
  | 'tau'
  | 'vm';

export interface StressFieldDef {
  key: StressFieldKey;
  label: string;
  shortLabel: string;
  extract: (f: StressField) => Float64Array;
}

export const STRESS_FIELD_DEFS: StressFieldDef[] = [
  { key: 'tension', label: 'Tensile stress (σt)', shortLabel: 'Tensile σ+', extract: (f) => f.sigmaTension },
  { key: 'compression', label: 'Compressive stress (σc)', shortLabel: 'Comp σ−', extract: (f) => f.sigmaCompression },
  { key: 'axial', label: 'Direct axial stress (N/A)', shortLabel: 'Axial σa', extract: (f) => f.sigmaAxial },
  { key: 'bendX', label: 'Flexural bending X (Mx)', shortLabel: 'Bend σbx', extract: (f) => f.sigmaBendX },
  { key: 'bendY', label: 'Flexural bending Y (My)', shortLabel: 'Bend σby', extract: (f) => f.sigmaBendY },
  { key: 'sigma', label: 'Effective axial / normal (σeff)', shortLabel: 'Eff Axial σ', extract: (f) => f.sigmaNormal },
  { key: 'tauX', label: 'Shear along X (Vx)', shortLabel: 'Shear τx', extract: (f) => f.tauVx },
  { key: 'tauY', label: 'Shear along Y (Vy)', shortLabel: 'Shear τy', extract: (f) => f.tauVy },
  { key: 'torsion', label: 'Torsional shear (τT)', shortLabel: 'Torsion τ', extract: (f) => f.tauTorsion },
  { key: 'tau', label: 'Effective shear (τeff)', shortLabel: 'Eff Shear τ', extract: (f) => f.tauTotal },
  { key: 'vm', label: 'Equivalent / von Mises (σvm)', shortLabel: 'von Mises', extract: (f) => f.sigmaVm },
  { key: 'bend', label: 'Combined bending (σbx+σby)', shortLabel: 'Bend σb', extract: (f) => f.sigmaBend },
  { key: 'tauShear', label: 'Transverse shear √(τx²+τy²)', shortLabel: 'Transv τv', extract: (f) => f.tauShear },
];

export function stressFieldValues(f: StressField, key: StressFieldKey): Float64Array {
  const def = STRESS_FIELD_DEFS.find((d) => d.key === key);
  return def ? def.extract(f) : f.sigmaNormal;
}

export function stressFieldStats(arr: Float64Array): { min: number; max: number; absMax: number } {
  let min = Infinity;
  let max = -Infinity;
  let absMax = 0;
  for (let i = 0; i < arr.length; i++) {
    const v = arr[i];
    if (v < min) min = v;
    if (v > max) max = v;
    const av = Math.abs(v);
    if (av > absMax) absMax = av;
  }
  if (!Number.isFinite(min)) return { min: 0, max: 0, absMax: 0 };
  return { min, max, absMax };
}

export function allowableForKey(
  key: StressFieldKey,
  limits: DesignLimits | undefined,
  fy: number,
): { allowable: number; basis: string } {
  const code = limits?.code ?? 'Allowable';
  const pick = (v: number | null | undefined) => (v && v > 0 ? v : null);

  const fA =
    limits?.factorAxial ??
    (code === 'AISC-360-LRFD' || code === 'AISC-360-ASD' ? limits?.phiBending ?? (code === 'AISC-360-ASD' ? 0.6 : 0.9) : 0.6);
  const fB =
    limits?.factorBending ??
    (code === 'AISC-360-LRFD' || code === 'AISC-360-ASD' ? limits?.phiBending ?? (code === 'AISC-360-ASD' ? 0.6 : 0.9) : 0.66);
  const fV =
    limits?.factorShear ??
    (code === 'AISC-360-LRFD' || code === 'AISC-360-ASD' ? (limits?.phiShear ?? (code === 'AISC-360-ASD' ? 0.6 : 0.9)) * 0.6 : 0.4);
  const fVm =
    limits?.factorVm ??
    (code === 'AISC-360-LRFD' || code === 'AISC-360-ASD' ? limits?.phiBending ?? (code === 'AISC-360-ASD' ? 0.6 : 0.9) : 0.9);
  const tag =
    code === 'AISC-360-ASD' ? 'AISC-360 ASD' : code === 'AISC-360-LRFD' ? 'AISC-360 LRFD' : code === 'Custom' ? 'Custom' : 'Allowable';

  if (key === 'axial' || key === 'tension' || key === 'compression') {
    const custom = pick(limits?.allowAxial);
    return custom ? { allowable: custom, basis: 'Custom axial limit' } : { allowable: fA * fy, basis: `${tag} (${fA.toFixed(2)}·fy)` };
  }
  if (key === 'bendX' || key === 'bendY' || key === 'bend' || key === 'sigma') {
    const custom = pick(limits?.allowBending);
    return custom ? { allowable: custom, basis: 'Custom bending limit' } : { allowable: fB * fy, basis: `${tag} (${fB.toFixed(2)}·fy)` };
  }
  if (key === 'torsion') {
    const custom = pick(limits?.allowTorsion);
    return custom ? { allowable: custom, basis: 'Custom torsion limit' } : { allowable: fV * fy, basis: `${tag} (${fV.toFixed(2)}·fy)` };
  }
  if (key === 'tauX' || key === 'tauY' || key === 'tauShear' || key === 'tau') {
    const custom = pick(limits?.allowShear);
    return custom ? { allowable: custom, basis: 'Custom shear limit' } : { allowable: fV * fy, basis: `${tag} (${fV.toFixed(2)}·fy)` };
  }
  const custom = pick(limits?.allowVm);
  return custom ? { allowable: custom, basis: 'Custom vM limit' } : { allowable: fVm * fy, basis: `${tag} (${fVm.toFixed(2)}·fy)` };
}

export function stressComponentSummary(f: StressField, limits?: DesignLimits, fy = 355) {
  return STRESS_FIELD_DEFS.slice(0, 11).map((d) => {
    const arr = d.extract(f);
    const stats = stressFieldStats(arr);
    if (f.nodeFy && f.nodeFy.length === arr.length && arr.length > 0) {
      let maxUc = 0;
      let govAbs = 0;
      let govRes = allowableForKey(d.key, limits, f.nodeFy[0] || fy);
      for (let i = 0; i < arr.length; i++) {
        const val = Math.abs(arr[i]);
        const res = allowableForKey(d.key, limits, f.nodeFy[i] || fy);
        const uci = res.allowable > 0 ? val / res.allowable : 0;
        if (uci >= maxUc) {
          maxUc = uci;
          govAbs = val;
          govRes = res;
        }
      }
      return {
        ...d,
        ...stats,
        govAbs,
        allowable: govRes.allowable,
        basis: govRes.basis,
        uc: maxUc,
        pass: maxUc <= 1 + 1e-9,
      };
    }
    const { allowable, basis } = allowableForKey(d.key, limits, fy);
    const uc = allowable > 0 ? stats.absMax / allowable : 0;
    return {
      ...d,
      ...stats,
      govAbs: stats.absMax,
      allowable,
      basis,
      uc,
      pass: uc <= 1 + 1e-9,
    };
  });
}

export function stressAtPoint(field: StressField, mesh: Mesh, x: number, y: number) {
  // nearest node probe
  let best = -1;
  let bd = Infinity;
  for (let i = 0; i < mesh.nodes.length; i++) {
    const d = (mesh.nodes[i].x - x) ** 2 + (mesh.nodes[i].y - y) ** 2;
    if (d < bd) {
      bd = d;
      best = i;
    }
  }
  if (best < 0) return null;
  return {
    node: best,
    x: mesh.nodes[best].x,
    y: mesh.nodes[best].y,
    sigmaNormal: field.sigmaNormal[best],
    sigmaAxial: field.sigmaAxial[best],
    sigmaBend: field.sigmaBend[best],
    tauShear: field.tauShear[best],
    tauTorsion: field.tauTorsion[best],
    tauTotal: field.tauTotal[best],
    sigmaVm: field.sigmaVm[best],
  };
}
