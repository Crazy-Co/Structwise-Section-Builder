/**
 * Saint-Venant torsion, warping and shear-centre engine — 2D finite element
 * formulation on the meshed section.
 *
 * Warping function w satisfies
 *      ∇²w = 0  in A ,   ∂w/∂n = y·n_x − x·n_y  on the boundary
 * (coordinates from the centroid). The Neumann problem is compatible on every
 * contour, so w is single-valued even when the section has holes. Stresses and
 * the torsion constant follow from w directly:
 *      τ_xz = Gθ(w_x − y) ,  τ_yz = Gθ(w_y + x)
 *      J    = ∫ [x² + y² + x·w_y − y·w_x] dA
 * which is exact for multiply-connected sections. (The Prandtl stress function
 * is not used because it is only constant — not zero — on the boundary of a
 * hole, and imposing zero there would badly underestimate J for hollow shapes.)
 *
 * Shear centre: shifting the sectorial pole to (a,b) gives w_ab = w − b·x + a·y,
 * so requiring the normalised warping to be orthogonal to both x and y,
 *      ∫x·w_ab dA = 0 ,  ∫y·w_ab dA = 0 ,
 * is a 2×2 system whose solution is the shear centre relative to the centroid.
 * The warping constant is Cw = ∫w_ab² dA after removing the mean.
 */
import type { PolySet } from '../types';
import type { Mesh } from '../mesh/mesh';
import { integrateField, integrateProduct } from '../mesh/mesh';

const GP = 1 / Math.sqrt(3);
const Q4_GP: [number, number][] = [
  [-GP, -GP],
  [GP, -GP],
  [GP, GP],
  [-GP, GP],
];

function q4ShapeAt(xi: number, eta: number) {
  const N = [
    0.25 * (1 - xi) * (1 - eta),
    0.25 * (1 + xi) * (1 - eta),
    0.25 * (1 + xi) * (1 + eta),
    0.25 * (1 - xi) * (1 + eta),
  ];
  const dXi = [-0.25 * (1 - eta), 0.25 * (1 - eta), 0.25 * (1 + eta), -0.25 * (1 + eta)];
  const dEta = [-0.25 * (1 - xi), -0.25 * (1 + xi), 0.25 * (1 + xi), 0.25 * (1 - xi)];
  return { N, dXi, dEta };
}

export interface SparseSystem {
  n: number;
  rows: Int32Array;
  cols: Int32Array;
  vals: Float64Array;
}

export function assembleLaplacian(mesh: Mesh): SparseSystem {
  const n = mesh.nodes.length;
  const t = mesh.tris;
  const nt = t.length / 3;
  const q = mesh.quads;
  const nq = q.length / 4;
  const rows = new Int32Array(nt * 9 + nq * 16);
  const cols = new Int32Array(nt * 9 + nq * 16);
  const vals = new Float64Array(nt * 9 + nq * 16);
  let k = 0;
  for (let e = 0; e < nt; e++) {
    const i0 = t[e * 3];
    const i1 = t[e * 3 + 1];
    const i2 = t[e * 3 + 2];
    const p0 = mesh.nodes[i0];
    const p1 = mesh.nodes[i1];
    const p2 = mesh.nodes[i2];
    const area2 = (p1.x - p0.x) * (p2.y - p0.y) - (p2.x - p0.x) * (p1.y - p0.y);
    const area = Math.abs(area2) / 2;
    if (area < 1e-18) continue;
    const gx = [(p1.y - p2.y) / area2, (p2.y - p0.y) / area2, (p0.y - p1.y) / area2];
    const gy = [(p2.x - p1.x) / area2, (p0.x - p2.x) / area2, (p1.x - p0.x) / area2];
    const ids = [i0, i1, i2];
    for (let a = 0; a < 3; a++)
      for (let b = 0; b < 3; b++) {
        rows[k] = ids[a];
        cols[k] = ids[b];
        vals[k] = area * (gx[a] * gx[b] + gy[a] * gy[b]);
        k++;
      }
  }
  for (let e = 0; e < nq; e++) {
    const ids = [q[e * 4], q[e * 4 + 1], q[e * 4 + 2], q[e * 4 + 3]];
    const pts = ids.map((id) => mesh.nodes[id]);
    const Ke = new Float64Array(16);
    for (const [xi, eta] of Q4_GP) {
      const { dXi, dEta } = q4ShapeAt(xi, eta);
      let j11 = 0, j12 = 0, j21 = 0, j22 = 0;
      for (let m = 0; m < 4; m++) {
        j11 += dXi[m] * pts[m].x;
        j12 += dXi[m] * pts[m].y;
        j21 += dEta[m] * pts[m].x;
        j22 += dEta[m] * pts[m].y;
      }
      const detJ = j11 * j22 - j12 * j21;
      if (Math.abs(detJ) < 1e-18) continue;
      const wJ = Math.abs(detJ);
      const gx = [0, 0, 0, 0];
      const gy = [0, 0, 0, 0];
      for (let m = 0; m < 4; m++) {
        gx[m] = (j22 * dXi[m] - j12 * dEta[m]) / detJ;
        gy[m] = (-j21 * dXi[m] + j11 * dEta[m]) / detJ;
      }
      for (let a = 0; a < 4; a++)
        for (let b = 0; b < 4; b++) Ke[a * 4 + b] += wJ * (gx[a] * gx[b] + gy[a] * gy[b]);
    }
    for (let a = 0; a < 4; a++)
      for (let b = 0; b < 4; b++) {
        rows[k] = ids[a];
        cols[k] = ids[b];
        vals[k] = Ke[a * 4 + b];
        k++;
      }
  }
  return { n, rows: rows.slice(0, k), cols: cols.slice(0, k), vals: vals.slice(0, k) };
}

function matvec(sys: SparseSystem, x: Float64Array, out: Float64Array) {
  out.fill(0);
  const { rows, cols, vals } = sys;
  for (let i = 0; i < rows.length; i++) out[rows[i]] += vals[i] * x[cols[i]];
}

/** Conjugate gradient with Jacobi preconditioning; fixed DOFs are held at zero. */
export function solveFEM(
  sys: SparseSystem,
  b: Float64Array,
  fixed: Uint8Array,
  tol = 1e-11,
  maxIter = 8000,
): { x: Float64Array; iterations: number; residual: number } {
  const n = sys.n;
  const x = new Float64Array(n);
  const diag = new Float64Array(n);
  for (let i = 0; i < sys.rows.length; i++) if (sys.rows[i] === sys.cols[i]) diag[sys.rows[i]] += sys.vals[i];
  const free = new Uint8Array(n);
  for (let i = 0; i < n; i++) free[i] = fixed[i] ? 0 : 1;
  const rhs = new Float64Array(n);
  for (let i = 0; i < n; i++) rhs[i] = free[i] ? b[i] : 0;
  for (let i = 0; i < n; i++) if (!free[i]) diag[i] = 1;
  const r = new Float64Array(rhs);
  const z = new Float64Array(n);
  const p = new Float64Array(n);
  const Ap = new Float64Array(n);
  for (let i = 0; i < n; i++) z[i] = free[i] ? r[i] / (diag[i] || 1) : 0;
  p.set(z);
  let rz = 0;
  for (let i = 0; i < n; i++) rz += r[i] * z[i];
  const bnorm = Math.sqrt(rhs.reduce((s, v) => s + v * v, 0)) || 1;
  let iter = 0;
  let resid = 1;
  for (; iter < maxIter; iter++) {
    matvec(sys, p, Ap);
    for (let i = 0; i < n; i++) if (!free[i]) Ap[i] = p[i];
    let pAp = 0;
    for (let i = 0; i < n; i++) pAp += p[i] * Ap[i];
    if (!Number.isFinite(pAp) || Math.abs(pAp) < 1e-300) break;
    const alpha = rz / pAp;
    for (let i = 0; i < n; i++) {
      x[i] += alpha * p[i];
      r[i] -= alpha * Ap[i];
    }
    resid = Math.sqrt(r.reduce((s, v) => s + v * v, 0)) / bnorm;
    if (resid < tol) break;
    for (let i = 0; i < n; i++) z[i] = free[i] ? r[i] / (diag[i] || 1) : 0;
    let rzNew = 0;
    for (let i = 0; i < n; i++) rzNew += r[i] * z[i];
    const beta = rzNew / (rz || 1);
    rz = rzNew;
    for (let i = 0; i < n; i++) p[i] = z[i] + beta * p[i];
  }
  return { x, iterations: iter, residual: resid };
}

export interface TorsionResult {
  J: number;
  /** J computed as ∫(x²+y²)dA — the value a naive "polar" calculation would give */
  Jpolar: number;
  Cw: number;
  shearCentre: { x: number; y: number };
  psi: Float64Array;
  /** |τ| per node for unit Gθ — multiply by T/J for a torque T */
  tauUnit: Float64Array;
  /** signed components per node for unit Gθ */
  tauXUnit: Float64Array;
  tauYUnit: Float64Array;
  iterations: number;
  residual: number;
  notes: string[];
}

export function solveTorsion(
  mesh: Mesh,
  ps: PolySet,
  centroid: { x: number; y: number },
  Ix: number,
  Iy: number,
  Ixy: number,
): TorsionResult {
  const notes: string[] = [];
  const n = mesh.nodes.length;
  const sys = assembleLaplacian(mesh);
  const t = mesh.tris;
  const nt = t.length / 3;

  // --- Neumann load from the boundary edges
  const fb = new Float64Array(n);
  for (const [a, b] of mesh.edges) {
    const pa = mesh.nodes[a];
    const pb = mesh.nodes[b];
    const dx = pb.x - pa.x;
    const dy = pb.y - pa.y;
    const L = Math.hypot(dx, dy);
    if (L < 1e-12) continue;
    const nx = dy / L;
    const ny = -dx / L;
    const ga = (pa.y - centroid.y) * nx - (pa.x - centroid.x) * ny;
    const gb = (pb.y - centroid.y) * nx - (pb.x - centroid.x) * ny;
    fb[a] += (L / 6) * (2 * ga + gb);
    fb[b] += (L / 6) * (ga + 2 * gb);
  }
  // one node is pinned; w is only defined up to a constant
  const fixed = new Uint8Array(n);
  const pin = mesh.boundary.indexOf(1);
  if (pin >= 0) fixed[pin] = 1;
  const sol = solveFEM(sys, fb, fixed);
  if (sol.iterations >= 7999) notes.push('The warping solve reached its iteration limit; increase the element size or simplify the geometry.');

  const area = integrateField(mesh, ones(n));
  const mean = integrateField(mesh, sol.x) / (area || 1);
  const w = new Float64Array(n);
  for (let i = 0; i < n; i++) w[i] = sol.x[i] - mean;

  const xs = new Float64Array(n);
  const ys = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    xs[i] = mesh.nodes[i].x - centroid.x;
    ys[i] = mesh.nodes[i].y - centroid.y;
  }

  // --- element gradients, J integral and nodal shear stresses
  const tauXUnit = new Float64Array(n);
  const tauYUnit = new Float64Array(n);
  const tauUnit = new Float64Array(n);
  const cnt = new Float64Array(n);
  let J = 0;
  let Jpolar = 0;
  for (let e = 0; e < nt; e++) {
    const i0 = t[e * 3];
    const i1 = t[e * 3 + 1];
    const i2 = t[e * 3 + 2];
    const p0 = mesh.nodes[i0];
    const p1 = mesh.nodes[i1];
    const p2 = mesh.nodes[i2];
    const area2 = (p1.x - p0.x) * (p2.y - p0.y) - (p2.x - p0.x) * (p1.y - p0.y);
    const Ae = Math.abs(area2) / 2;
    if (Ae < 1e-18) continue;
    const gx = [(p1.y - p2.y) / area2, (p2.y - p0.y) / area2, (p0.y - p1.y) / area2];
    const gy = [(p2.x - p1.x) / area2, (p0.x - p2.x) / area2, (p1.x - p0.x) / area2];
    const ids = [i0, i1, i2];
    let wx = 0;
    let wy = 0;
    for (let k = 0; k < 3; k++) {
      wx += gx[k] * w[ids[k]];
      wy += gy[k] * w[ids[k]];
    }
    const xc = (xs[i0] + xs[i1] + xs[i2]) / 3;
    const yc = (ys[i0] + ys[i1] + ys[i2]) / 3;
    // ∫(x²+y²)dA over a triangle, exact
    const polar = triangleIntegralR2(xs, ys, ids);
    Jpolar += polar;
    J += polar + Ae * (xc * wy - yc * wx);
    const tx = wx - yc;
    const ty = wy + xc;
    for (const id of ids) {
      tauXUnit[id] += tx;
      tauYUnit[id] += ty;
      cnt[id] += 1;
    }
  }
  const q = mesh.quads;
  const nq = q.length / 4;
  for (let e = 0; e < nq; e++) {
    const ids = [q[e * 4], q[e * 4 + 1], q[e * 4 + 2], q[e * 4 + 3]];
    const pts = ids.map((id) => mesh.nodes[id]);
    let txSum = 0;
    let tySum = 0;
    let gpCnt = 0;
    for (const [xi, eta] of Q4_GP) {
      const { N, dXi, dEta } = q4ShapeAt(xi, eta);
      let j11 = 0, j12 = 0, j21 = 0, j22 = 0;
      let xg = 0, yg = 0;
      for (let m = 0; m < 4; m++) {
        j11 += dXi[m] * pts[m].x;
        j12 += dXi[m] * pts[m].y;
        j21 += dEta[m] * pts[m].x;
        j22 += dEta[m] * pts[m].y;
        xg += N[m] * xs[ids[m]];
        yg += N[m] * ys[ids[m]];
      }
      const detJ = j11 * j22 - j12 * j21;
      if (Math.abs(detJ) < 1e-18) continue;
      const wJ = Math.abs(detJ);
      let wx = 0, wy = 0;
      for (let m = 0; m < 4; m++) {
        const gx = (j22 * dXi[m] - j12 * dEta[m]) / detJ;
        const gy = (-j21 * dXi[m] + j11 * dEta[m]) / detJ;
        wx += gx * w[ids[m]];
        wy += gy * w[ids[m]];
      }
      const polar = wJ * (xg * xg + yg * yg);
      Jpolar += polar;
      J += polar + wJ * (xg * wy - yg * wx);
      txSum += wx - yg;
      tySum += wy + xg;
      gpCnt++;
    }
    if (gpCnt > 0) {
      for (const id of ids) {
        tauXUnit[id] += txSum / gpCnt;
        tauYUnit[id] += tySum / gpCnt;
        cnt[id] += 1;
      }
    }
  }
  for (let i = 0; i < n; i++) {
    if (cnt[i]) {
      tauXUnit[i] /= cnt[i];
      tauYUnit[i] /= cnt[i];
    }
    tauUnit[i] = Math.hypot(tauXUnit[i], tauYUnit[i]);
  }

  // --- shear centre
  const P = integrateProduct(mesh, xs, w);
  const Q = integrateProduct(mesh, ys, w);
  const det = Ix * Iy - Ixy * Ixy;
  let a = 0;
  let b = 0;
  if (Math.abs(det) > 1e-9) {
    a = (P * Ixy - Iy * Q) / det;
    b = (P * Ix - Ixy * Q) / det;
  } else {
    notes.push('The second moments are degenerate, so the shear centre could not be located.');
  }
  const wS = new Float64Array(n);
  for (let i = 0; i < n; i++) wS[i] = w[i] - b * xs[i] + a * ys[i];
  const meanS = integrateField(mesh, wS) / (area || 1);
  for (let i = 0; i < n; i++) wS[i] -= meanS;
  const Cw = integrateProduct(mesh, wS, wS);

  void ps;
  return {
    J,
    Jpolar,
    Cw,
    shearCentre: { x: a, y: b },
    psi: wS,
    tauUnit,
    tauXUnit,
    tauYUnit,
    iterations: sol.iterations,
    residual: sol.residual,
    notes,
  };
}

/** ∫_T (x² + y²) dA for a linear triangle, exact. */
function triangleIntegralR2(xs: Float64Array, ys: Float64Array, ids: number[]): number {
  const x1 = xs[ids[0]];
  const y1 = ys[ids[0]];
  const x2 = xs[ids[1]];
  const y2 = ys[ids[1]];
  const x3 = xs[ids[2]];
  const y3 = ys[ids[2]];
  const area = Math.abs((x2 - x1) * (y3 - y1) - (x3 - x1) * (y2 - y1)) / 2;
  const f = (x: number, y: number) => x * x + y * y;
  return (
    (area / 12) *
    (2 * f(x1, y1) + 2 * f(x2, y2) + 2 * f(x3, y3) + f(x1, y1) + f(x2, y2) + f(x1, y1) + f(x3, y3) + f(x2, y2) + f(x3, y3))
  );
}

function ones(n: number): Float64Array {
  const a = new Float64Array(n);
  a.fill(1);
  return a;
}
