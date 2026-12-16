/**
 * Shared scientific FEA contour plotter: Matplotlib Jet colormap, smooth barycentric
 * Gouraud shading on HTML5 Canvas, hairline mesh overlay, X/Y coordinate axes, and
 * numbered vertical Jet colorbars.
 */
import { bboxOf } from '../geometry/poly';
import type { Mesh } from '../mesh/mesh';
import type { PolySet, Vec } from '../types';

export function jetRgb(t: number): [number, number, number] {
  const x = Math.max(0, Math.min(1, t));
  const r = Math.max(0, Math.min(1, 1.5 - Math.abs(4 * x - 3)));
  const g = Math.max(0, Math.min(1, 1.5 - Math.abs(4 * x - 2)));
  const b = Math.max(0, Math.min(1, 1.5 - Math.abs(4 * x - 1)));
  return [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)];
}

export function jetCss(t: number): string {
  const [r, g, b] = jetRgb(t);
  return `rgb(${r},${g},${b})`;
}

const JET_LUT = (() => {
  const lut = new Uint8ClampedArray(256 * 3);
  for (let i = 0; i < 256; i++) {
    const [r, g, b] = jetRgb(i / 255);
    lut[i * 3] = r;
    lut[i * 3 + 1] = g;
    lut[i * 3 + 2] = b;
  }
  return lut;
})();

const JET_STOPS = [0, 0.125, 0.375, 0.625, 0.875, 1];
export const JET_LEGEND_GRADIENT = `linear-gradient(90deg, ${JET_STOPS.map((t) => `${jetCss(t)} ${t * 100}%`).join(', ')})`;

/** Rasterize smooth Gouraud triangles onto an existing canvas context, then overlay hairline mesh edges. */
export function paintMeshElements(
  ctx: CanvasRenderingContext2D,
  mesh: Mesh,
  toS: (p: Vec) => Vec,
  values: Float64Array | null,
  vmin: number,
  vmax: number,
  meshLineWidth = 0.45,
  showMeshOverlay = true,
) {
  const drawOutlines = (stroke: string, fill: string | null) => {
    ctx.beginPath();
    const tracePoly = (ids: number[]) => {
      for (let k = 0; k < ids.length; k++) {
        const s = toS(mesh.nodes[ids[k]]);
        if (k === 0) ctx.moveTo(s.x, s.y);
        else ctx.lineTo(s.x, s.y);
      }
      ctx.closePath();
    };
    for (let t = 0; t < mesh.tris.length; t += 3) tracePoly([mesh.tris[t], mesh.tris[t + 1], mesh.tris[t + 2]]);
    for (let q = 0; q < mesh.quads.length; q += 4) tracePoly([mesh.quads[q], mesh.quads[q + 1], mesh.quads[q + 2], mesh.quads[q + 3]]);
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fill();
    }
    if (meshLineWidth > 0) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = meshLineWidth;
      ctx.stroke();
    }
  };

  if (!values) {
    drawOutlines('rgba(31,122,140,0.65)', 'rgba(31,122,140,0.12)');
    return;
  }

  const cw = ctx.canvas.width;
  const ch = ctx.canvas.height;
  if (cw <= 0 || ch <= 0) return;

  const tm = ctx.getTransform();
  const invSpan = 1 / Math.max(vmax - vmin, 1e-12);
  const img = ctx.getImageData(0, 0, cw, ch);
  const data = img.data;

  // Pre-project all mesh nodes once into raw device pixel coordinates
  const nNodes = mesh.nodes.length;
  const pxArr = new Float64Array(nNodes);
  const pyArr = new Float64Array(nNodes);
  for (let i = 0; i < nNodes; i++) {
    const ls = toS(mesh.nodes[i]);
    pxArr[i] = tm.a * ls.x + tm.c * ls.y + tm.e;
    pyArr[i] = tm.b * ls.x + tm.d * ls.y + tm.f;
  }

  const rasterTri = (i0: number, i1: number, i2: number) => {
    const x0 = pxArr[i0], y0 = pyArr[i0], v0 = values[i0];
    const x1 = pxArr[i1], y1 = pyArr[i1], v1 = values[i1];
    const x2 = pxArr[i2], y2 = pyArr[i2], v2 = values[i2];

    const area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
    if (Math.abs(area) < 1e-6) return;
    const invA = 1 / area;
    const sign = area > 0 ? 1 : -1;
    const eps = -0.012 * Math.abs(area);

    const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2)));
    const maxX = Math.min(cw - 1, Math.ceil(Math.max(x0, x1, x2)));
    const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2)));
    const maxY = Math.min(ch - 1, Math.ceil(Math.max(y0, y1, y2)));
    if (minX > maxX || minY > maxY) return;

    const e01x = x1 - x0, e01y = y1 - y0;
    const e12x = x2 - x1, e12y = y2 - y1;
    const e20x = x0 - x2, e20y = y0 - y2;

    for (let py = minY; py <= maxY; py++) {
      const cy = py + 0.5;
      const rowOff = py * cw;
      for (let px = minX; px <= maxX; px++) {
        const cx = px + 0.5;
        const c2 = (e01x * (cy - y0) - e01y * (cx - x0)) * sign;
        if (c2 < eps) continue;
        const c0 = (e12x * (cy - y1) - e12y * (cx - x1)) * sign;
        if (c0 < eps) continue;
        const c1 = (e20x * (cy - y2) - e20y * (cx - x2)) * sign;
        if (c1 < eps) continue;

        const w0 = (c0 * sign) * invA;
        const w1 = (c1 * sign) * invA;
        const w2 = 1 - w0 - w1;
        const val = w0 * v0 + w1 * v1 + w2 * v2;
        let t = (val - vmin) * invSpan;
        if (t < 0) t = 0;
        else if (t > 1) t = 1;
        const lutIdx = ((t * 255 + 0.5) | 0) * 3;
        const pOff = (rowOff + px) * 4;
        data[pOff] = JET_LUT[lutIdx];
        data[pOff + 1] = JET_LUT[lutIdx + 1];
        data[pOff + 2] = JET_LUT[lutIdx + 2];
        data[pOff + 3] = 255;
      }
    }
  };

  for (let t = 0; t < mesh.tris.length; t += 3) {
    rasterTri(mesh.tris[t], mesh.tris[t + 1], mesh.tris[t + 2]);
  }
  for (let q = 0; q < mesh.quads.length; q += 4) {
    const q0 = mesh.quads[q], q1 = mesh.quads[q + 1], q2 = mesh.quads[q + 2], q3 = mesh.quads[q + 3];
    rasterTri(q0, q1, q2);
    rasterTri(q0, q2, q3);
  }

  ctx.putImageData(img, 0, 0);

  if (showMeshOverlay && meshLineWidth > 0) {
    drawOutlines('rgba(0, 0, 0, 0.28)', null);
  }
}

function fmtTick(v: number): string {
  const a = Math.abs(v);
  if (a < 1e-9) return '0';
  if (a >= 10000 || (a > 0 && a < 0.01)) return v.toExponential(2);
  if (Number.isInteger(v)) return String(v);
  return Number(v.toFixed(2)).toString();
}

function fmtBarTick(v: number): string {
  const a = Math.abs(v);
  if (a < 1e-9) return '0.00';
  if (a >= 1e5 || (a > 0 && a < 1e-3)) return v.toExponential(2);
  return v.toFixed(2);
}

/** Draw a crisp Matplotlib-style vertical bordered Jet colorbar with numeric ticks and rotated title. */
export function drawJetColorbar(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  barW: number,
  barH: number,
  vmin: number,
  vmax: number,
  title: string,
  opts?: { ticks?: number; fontSize?: number; labelColor?: string },
) {
  const ticks = opts?.ticks ?? 11;
  const fs = opts?.fontSize ?? 10;
  const col = opts?.labelColor ?? '#0F172A';

  // Vertical Jet gradient (bottom = 0 / vmin, top = 1 / vmax)
  const grad = ctx.createLinearGradient(0, y + barH, 0, y);
  for (let i = 0; i <= 16; i++) {
    const t = i / 16;
    grad.addColorStop(t, jetCss(t));
  }
  ctx.fillStyle = grad;
  ctx.fillRect(x, y, barW, barH);

  ctx.strokeStyle = '#0F172A';
  ctx.lineWidth = 1;
  ctx.strokeRect(x + 0.5, y + 0.5, barW - 1, barH - 1);

  ctx.font = `${fs}px ui-sans-serif, system-ui, -apple-system, sans-serif`;
  ctx.fillStyle = col;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';

  let maxLblW = 0;
  for (let i = 0; i < ticks; i++) {
    const frac = i / Math.max(1, ticks - 1);
    const val = vmin + frac * (vmax - vmin);
    const ty = y + barH - frac * barH;
    ctx.beginPath();
    ctx.moveTo(x + barW, ty);
    ctx.lineTo(x + barW + 4, ty);
    ctx.stroke();
    const txt = fmtBarTick(val);
    maxLblW = Math.max(maxLblW, ctx.measureText(txt).width);
    ctx.fillText(txt, x + barW + 6, ty);
  }

  if (title) {
    ctx.save();
    ctx.translate(x + barW + maxLblW + fs * 1.45, y + barH / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `600 ${fs + 0.5}px ui-sans-serif, system-ui, -apple-system, sans-serif`;
    ctx.fillStyle = col;
    ctx.fillText(title, 0, 0);
    ctx.restore();
  }
}

/** Render a complete offscreen Matplotlib-style stress contour figure (axes, ticks, Gouraud Jet, colorbar). */
export function renderScientificStressPlotCanvas(
  mesh: Mesh,
  geometry: PolySet,
  values: Float64Array | null,
  vmin: number,
  vmax: number,
  opts: {
    width: number;
    height: number;
    colorbarTitle: string;
    showMesh?: boolean;
    unitScale?: number;
    title?: string;
    ucText?: string;
    ucPass?: boolean;
  },
): HTMLCanvasElement {
  const cv = document.createElement('canvas');
  cv.width = opts.width;
  cv.height = opts.height;
  const ctx = cv.getContext('2d');
  if (!ctx) return cv;

  const w = opts.width;
  const h = opts.height;
  const unitScale = opts.unitScale ?? 1;
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, w, h);

  const bb = geometry.length ? bboxOf(geometry) : { xmin: -50, ymin: -50, xmax: 50, ymax: 50, w: 100, h: 100 };
  const padL = Math.round(w * 0.115);
  const padT = opts.title ? Math.round(h * 0.085) : Math.round(h * 0.045);
  const padB = Math.round(h * 0.105);
  const barReserve = values ? Math.round(w * 0.24) : Math.round(w * 0.04);
  const plotW = Math.max(40, w - padL - barReserve);
  const plotH = Math.max(40, h - padT - padB);

  if (opts.title) {
    const tfs = Math.max(12, Math.round(h * 0.032));
    ctx.font = `700 ${tfs}px ui-sans-serif, system-ui, sans-serif`;
    ctx.fillStyle = '#022B3A';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(opts.title, padL, Math.round(h * 0.02));
    if (opts.ucText) {
      ctx.font = `700 ${tfs}px ui-monospace, monospace`;
      ctx.fillStyle = opts.ucPass ? '#057A55' : '#C81E1E';
      ctx.textAlign = 'right';
      ctx.fillText(opts.ucText, padL + plotW, Math.round(h * 0.02));
    }
  }

  // Fit geometry cleanly inside plot area with slight inner inset so axes frame nicely
  const inset = Math.round(Math.min(plotW, plotH) * 0.03);
  const scale = Math.min((plotW - inset * 2) / Math.max(bb.w, 1e-6), (plotH - inset * 2) / Math.max(bb.h, 1e-6));
  const cxW = (bb.xmin + bb.xmax) / 2;
  const cyW = (bb.ymin + bb.ymax) / 2;
  const cxS = padL + plotW / 2;
  const cyS = padT + plotH / 2;
  const toS = (p: Vec) => ({ x: cxS + (p.x - cxW) * scale, y: cyS - (p.y - cyW) * scale });

  paintMeshElements(ctx, mesh, toS, values, vmin, vmax, Math.max(0.5, w / 900), opts.showMesh ?? true);

  // Matplotlib bottom & left axes spines anchored cleanly to the geometry bounding box extent
  const axLeft = toS({ x: bb.xmin, y: bb.ymin }).x;
  const axRight = toS({ x: bb.xmax, y: bb.ymin }).x;
  const axBot = toS({ x: bb.xmin, y: bb.ymin }).y;
  const axTop = toS({ x: bb.xmin, y: bb.ymax }).y;

  const tickFs = Math.max(10, Math.round(h * 0.027));
  ctx.strokeStyle = '#334155';
  ctx.fillStyle = '#1E293B';
  ctx.lineWidth = Math.max(1, w / 650);
  ctx.font = `${tickFs}px ui-sans-serif, system-ui, sans-serif`;

  ctx.beginPath();
  ctx.moveTo(axLeft, axTop);
  ctx.lineTo(axLeft, axBot);
  ctx.lineTo(axRight, axBot);
  ctx.stroke();

  const nTicks = 5;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  for (let i = 0; i < nTicks; i++) {
    const f = i / (nTicks - 1);
    const xW = bb.xmin + f * bb.w;
    const sx = axLeft + f * (axRight - axLeft);
    ctx.beginPath();
    ctx.moveTo(sx, axBot);
    ctx.lineTo(sx, axBot + 5);
    ctx.stroke();
    ctx.fillText(fmtTick(xW * unitScale), sx, axBot + 8);
  }

  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (let i = 0; i < nTicks; i++) {
    const f = i / (nTicks - 1);
    const yW = bb.ymin + f * bb.h;
    const sy = axBot - f * (axBot - axTop);
    ctx.beginPath();
    ctx.moveTo(axLeft - 5, sy);
    ctx.lineTo(axLeft, sy);
    ctx.stroke();
    ctx.fillText(fmtTick(yW * unitScale), axLeft - 8, sy);
  }

  if (values) {
    const barX = padL + plotW + Math.round(w * 0.032);
    const barW = Math.max(14, Math.round(w * 0.034));
    drawJetColorbar(ctx, barX, padT, barW, plotH, vmin, vmax, opts.colorbarTitle, {
      ticks: 13,
      fontSize: Math.max(10, Math.round(h * 0.025)),
      labelColor: '#0F172A',
    });
  }

  return cv;
}
