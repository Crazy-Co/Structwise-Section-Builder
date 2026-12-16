/**
 * Parametric section templates and database-driven profile generators.
 * All builders return geometry in local coordinates with the bounding box
 * centred on the origin, so components can be positioned about their middle.
 */
import type { DimLine, PolySet, Ring, TemplateDef, TemplateId, Vec } from '../types';
import { arcPts, bboxOf, circleRing, dedupeRing, rectRing, roundedRectRing } from './poly';
import { unionSets } from './ops';

const T = Math.PI / 180;

function centreToOrigin(ps: PolySet): PolySet {
  const b = bboxOf(ps);
  const cx = (b.xmin + b.xmax) / 2;
  const cy = (b.ymin + b.ymax) / 2;
  return ps.map((reg) => reg.map((ring) => ring.map((p) => ({ x: p.x - cx, y: p.y - cy }))));
}

const clean = (rings: Ring[]): PolySet => [[...rings.map((r) => dedupeRing(r))]];

// ------------------------------------------------------------------ profiles
export type IShapeDims = Record<string, number>;

function flangeGeom(hx: number, tf: number, tw: number, slope: number, r1Req: number, r2Req: number, h: number) {
  const halfOverhang = Math.max(0, (hx - tw / 2) / 2);
  const maxSlope = halfOverhang > 1e-6 ? Math.max(0, (tf - 0.5) / halfOverhang) : 0;
  const s = Math.min(Math.max(0, slope), maxSlope);
  const a = Math.atan(s);
  const sinA = Math.sin(a);
  const cosA = Math.cos(a);
  const k1 = cosA / (1 + sinA);
  const tfRoot = tf + halfOverhang * s;
  const tfTip = tf - halfOverhang * s;
  const overhang = Math.max(0, hx - tw / 2);
  const r1 = Math.max(0, Math.min(r1Req, (h / 2 - tfRoot) / k1 - 1e-9, overhang / Math.max(1e-6, 1 - sinA) - 1e-9));
  const r2 = Math.max(0, Math.min(r2Req, tfTip / k1 - 1e-9, overhang / Math.max(1e-6, 1 - sinA) - r1 - 1e-9));
  return { a, tfRoot, tfTip, r1, r2, cy1: h / 2 - tfRoot - r1 * k1, cy2: h / 2 - tfTip + r2 * k1 };
}

/** I / H profile outline including root fillets (r1), toe radii (r2), and optional flange slope (alpha). */
export function iRing(d: IShapeDims): Ring {
  const { h, b, tw, tf } = d;
  const bBot = d.bBot ?? b;
  const slope = Math.tan(Math.max(0, Math.min(44.9, d.alpha ?? d.taperDeg ?? 0)) * T);
  const r1Req = d.r1 ?? d.r ?? 0;
  const r2Req = d.r2 ?? 0;
  const x1 = b / 2;
  const x2 = bBot / 2;
  const top = flangeGeom(x1, tf, tw, slope, r1Req, r2Req, h);
  const bot = bBot === b ? top : flangeGeom(x2, tf, tw, slope, r1Req, r2Req, h);
  const out: Ring = [];
  out.push({ x: -x2, y: -h / 2 });
  out.push({ x: x2, y: -h / 2 });
  if (bot.r2 > 0) out.push(...arcPts(x2 - bot.r2, -bot.cy2, bot.r2, 0, Math.PI / 2 - bot.a));
  else out.push({ x: x2, y: -bot.cy2 });
  if (bot.r1 > 0) out.push(...arcPts(tw / 2 + bot.r1, -bot.cy1, bot.r1, -Math.PI / 2 - bot.a, -Math.PI));
  else out.push({ x: tw / 2, y: -bot.cy1 });
  out.push({ x: tw / 2, y: top.cy1 });
  if (top.r1 > 0) out.push(...arcPts(tw / 2 + top.r1, top.cy1, top.r1, Math.PI, Math.PI / 2 + top.a).slice(1));
  if (top.r2 > 0) out.push(...arcPts(x1 - top.r2, top.cy2, top.r2, -Math.PI / 2 + top.a, 0));
  else out.push({ x: x1, y: top.cy2 });
  out.push({ x: x1, y: h / 2 });
  out.push({ x: -x1, y: h / 2 });
  if (top.r2 > 0) out.push(...arcPts(-x1 + top.r2, top.cy2, top.r2, Math.PI, 1.5 * Math.PI - top.a));
  else out.push({ x: -x1, y: top.cy2 });
  if (top.r1 > 0) out.push(...arcPts(-tw / 2 - top.r1, top.cy1, top.r1, Math.PI / 2 - top.a, 0));
  else out.push({ x: -tw / 2, y: top.cy1 });
  out.push({ x: -tw / 2, y: -bot.cy1 });
  if (bot.r1 > 0) out.push(...arcPts(-tw / 2 - bot.r1, -bot.cy1, bot.r1, 0, -Math.PI / 2 + bot.a).slice(1));
  if (bot.r2 > 0) out.push(...arcPts(-x2 + bot.r2, -bot.cy2, bot.r2, Math.PI / 2 + bot.a, Math.PI));
  else out.push({ x: -x2, y: -bot.cy2 });
  return dedupeRing(out);
}

export type ChannelDims = Record<string, number>;

/** Channel with the web at the -x side, flanges towards +x. */
export function channelRing(d: ChannelDims): Ring {
  const { h, b, tw, tf } = d;
  const slope = Math.tan((d.taperDeg ?? 0) * T);
  const tfTip = Math.max(0.4, tf - (b - tw) * slope);
  const r1 = Math.max(0, Math.min(d.r1 ?? 0, (b - tw) / 2, (h - 2 * tf) / 2));
  const out: Ring = [];
  out.push({ x: -b / 2, y: -h / 2 });
  out.push({ x: b / 2, y: -h / 2 });
  out.push({ x: b / 2, y: -h / 2 + tfTip });
  if (r1 > 0) out.push(...arcPts(-b / 2 + tw + r1, -h / 2 + tf + r1, r1, -Math.PI / 2, -Math.PI));
  else out.push({ x: -b / 2 + tw, y: -h / 2 + tf });
  out.push({ x: -b / 2 + tw, y: h / 2 - tf - r1 });
  if (r1 > 0) out.push(...arcPts(-b / 2 + tw + r1, h / 2 - tf - r1, r1, Math.PI, Math.PI / 2).slice(1));
  else out.push({ x: -b / 2 + tw, y: h / 2 - tf });
  out.push({ x: b / 2, y: h / 2 - tfTip });
  out.push({ x: b / 2, y: h / 2 });
  out.push({ x: -b / 2, y: h / 2 });
  return dedupeRing(out);
}

export type AngleDims = Record<string, number>;

/** Angle with legs along +x and +y from the heel at the origin. */
export function angleRing(d: AngleDims): Ring {
  const { a, b, t } = d;
  const r1 = Math.max(0, Math.min(d.r1 ?? 0, b - t - 1e-6, a - t - 1e-6));
  const r2 = Math.max(0, Math.min(d.r2 ?? 0, t - 1e-6, b - t - r1 - 1e-6, a - t - r1 - 1e-6));
  const out: Ring = [];
  out.push({ x: 0, y: 0 });
  out.push({ x: b, y: 0 });
  // Horizontal leg inner toe (b, t)
  if (r2 > 0) out.push(...arcPts(b - r2, t - r2, r2, 0, Math.PI / 2));
  else out.push({ x: b, y: t });
  // Inner root fillet (t, t)
  if (r1 > 0) out.push(...arcPts(t + r1, t + r1, r1, -Math.PI / 2, -Math.PI));
  else out.push({ x: t, y: t });
  // Vertical leg inner toe (t, a)
  if (r2 > 0) out.push(...arcPts(t - r2, a - r2, r2, 0, Math.PI / 2));
  else out.push({ x: t, y: a });
  out.push({ x: 0, y: a });
  return dedupeRing(out);
}

export type TeeDims = Record<string, number>;

/** T profile with the flange on top. */
export function teeRing(d: TeeDims): Ring {
  const { h, b, tw, tf } = d;
  const r = Math.max(0, Math.min(d.r ?? 0, (b - tw) / 2 - 1e-9, h - tf - 1e-9));
  const out: Ring = [];
  out.push({ x: -tw / 2, y: -h / 2 });
  out.push({ x: tw / 2, y: -h / 2 });
  out.push({ x: tw / 2, y: h / 2 - tf - r });
  if (r > 0) out.push(...arcPts(tw / 2 + r, h / 2 - tf - r, r, Math.PI, Math.PI / 2).slice(1));
  else out.push({ x: tw / 2, y: h / 2 - tf });
  out.push({ x: b / 2, y: h / 2 - tf });
  out.push({ x: b / 2, y: h / 2 });
  out.push({ x: -b / 2, y: h / 2 });
  out.push({ x: -b / 2, y: h / 2 - tf });
  if (r > 0) out.push(...arcPts(-tw / 2 - r, h / 2 - tf - r, r, Math.PI / 2, 0));
  else out.push({ x: -tw / 2, y: h / 2 - tf });
  out.push({ x: -tw / 2, y: -h / 2 });
  return dedupeRing(out);
}

/** Two angles back to back, vertical legs in the middle, separated by `gap`. */
export function doubleAngleRing(d: AngleDims & { gap: number }): PolySet {
  const g = Math.max(0, d.gap ?? 0);
  const one = angleRing(d);
  const right: Ring = one.map((p) => ({ x: p.x + g / 2, y: p.y }));
  const left: Ring = one.map((p) => ({ x: -p.x - g / 2, y: p.y })).reverse();
  return unionSets([[[left]], [[right]]]);
}

/** Two channels back to back with webs facing each other, separated by `gap`. */
export function doubleChannelRing(d: ChannelDims & { gap: number }): PolySet {
  const g = Math.max(0, d.gap ?? 0);
  const one = channelRing(d);
  const shift = d.b / 2 + g / 2;
  const right: Ring = one.map((p) => ({ x: p.x + shift, y: p.y }));
  const left: Ring = right.map((p) => ({ x: -p.x, y: p.y })).reverse();
  return unionSets([[[left]], [[right]]]);
}

/** Shipbuilding bulb plate (JIS G 3192) with flat back, depth A, web t, bulb projection d, root/nose r1, top-back r2. */
export function bulbRing(dObj: Record<string, number>): Ring {
  const { A, t, d } = dObj;
  const tan30 = Math.tan(Math.PI / 6);
  const r1 = Math.max(0, Math.min(dObj.r1 ?? 0, d - 1e-6, (A - d * tan30) / (1 + 2 * tan30) - 1e-6));
  const r2 = Math.max(0, Math.min(dObj.r2 ?? 0, t + d - r1 - 1e-6, A - 1e-6));
  const yRoot = A - r1 * (1 + tan30) - d * tan30;
  const cyRoot = yRoot - r1 * tan30;
  const out: Ring = [];
  out.push({ x: 0, y: 0 });
  out.push({ x: t, y: 0 });
  if (r1 > 0) {
    out.push(...arcPts(t + r1, cyRoot, r1, Math.PI, (2 * Math.PI) / 3));
    out.push(...arcPts(t + d - r1, A - r1, r1, -Math.PI / 3, Math.PI / 2));
  } else {
    out.push({ x: t, y: yRoot });
    out.push({ x: t + d, y: A });
  }
  if (r2 > 0) out.push(...arcPts(r2, A - r2, r2, Math.PI / 2, Math.PI));
  else out.push({ x: 0, y: A });
  return dedupeRing(out);
}

export type BoxGirderDims = Record<string, number>;

/** Welded box girder with rectangular or sloped webs and optional internal diaphragms/webs. */
export function boxGirderRings(d: BoxGirderDims): PolySet {
  const { h, bTop, bBot, tTop, tBot, tw } = d;
  const topHalf = bTop / 2;
  const botHalf = bBot / 2;
  const outer: Ring = [
    { x: -botHalf, y: -h / 2 },
    { x: botHalf, y: -h / 2 },
    { x: topHalf, y: h / 2 },
    { x: -topHalf, y: h / 2 },
  ];
  const cosTheta = h / Math.hypot(h, topHalf - botHalf);
  const dxWeb = tw / cosTheta;
  const xOuter = (y: number) => botHalf + ((y + h / 2) / h) * (topHalf - botHalf);
  const yInnerBot = -h / 2 + tBot;
  const yInnerTop = h / 2 - tTop;
  const innerBotHalf = xOuter(yInnerBot) - dxWeb;
  const innerTopHalf = xOuter(yInnerTop) - dxWeb;
  // Void ring must be CW (reverse of CCW) so signed integrals subtract the cavity
  const inner: Ring = [
    { x: -innerBotHalf, y: yInnerBot },
    { x: -innerTopHalf, y: yInnerTop },
    { x: innerTopHalf, y: yInnerTop },
    { x: innerBotHalf, y: yInnerBot },
  ];
  const box: PolySet = innerBotHalf > 0 && innerTopHalf > 0 && yInnerTop > yInnerBot ? [[outer, inner]] : [[outer]];
  const n = Math.max(0, Math.round(d.diaphragms ?? 0));
  const tDia = d.tDia ?? tw;
  if (n > 0 && tDia > 0 && innerBotHalf > 0 && innerTopHalf > 0) {
    const webs: PolySet[] = [];
    for (let i = 1; i <= n; i++) {
      const f = -1 + (2 * i) / (n + 1);
      const xb = f * innerBotHalf;
      const xc = f * innerTopHalf;
      const half = tDia / 2;
      webs.push([[[
        { x: xb - half, y: yInnerBot },
        { x: xb + half, y: yInnerBot },
        { x: xc + half, y: yInnerTop },
        { x: xc - half, y: yInnerTop },
      ]]]);
    }
    return unionSets([box, ...webs]);
  }
  return box;
}

// ------------------------------------------------------------------ templates
const L = (key: string, label: string, def: number, min?: number): {
  key: string;
  label: string;
  unit: 'length';
  def: number;
  min?: number;
  step: number;
} => ({ key, label, unit: 'length', def, min, step: 1 });

function pos(v: number, name: string, errs: string[]) {
  if (!Number.isFinite(v) || v <= 0) errs.push(`${name} must be greater than zero.`);
}

export const TEMPLATES: TemplateDef[] = [
  {
    id: 'rect',
    name: 'Solid Rectangle',
    category: 'Solid',
    params: [L('b', 'Width b', 200, 0.001), L('h', 'Height h', 300, 0.001)],
    build: (p) => centreToOrigin([[rectRing(-p.b / 2, -p.h / 2, p.b / 2, p.h / 2)]]),
    validate: (p) => {
      const e: string[] = [];
      pos(p.b, 'Width', e);
      pos(p.h, 'Height', e);
      return e;
    },
    dims: (p) => [
      { a: { x: -p.b / 2, y: -p.h / 2 - 20 }, b: { x: p.b / 2, y: -p.h / 2 - 20 }, text: `b = ${p.b}` },
      { a: { x: p.b / 2 + 20, y: -p.h / 2 }, b: { x: p.b / 2 + 20, y: p.h / 2 }, text: `h = ${p.h}` },
    ],
  },
  {
    id: 'square',
    name: 'Solid Square',
    category: 'Solid',
    params: [L('a', 'Side a', 200, 0.001)],
    build: (p) => centreToOrigin([[rectRing(-p.a / 2, -p.a / 2, p.a / 2, p.a / 2)]]),
    validate: (p) => {
      const e: string[] = [];
      pos(p.a, 'Side', e);
      return e;
    },
  },
  {
    id: 'rhs',
    name: 'Hollow Rectangular (RHS)',
    category: 'Hollow',
    params: [L('h', 'Height h', 200, 0.001), L('b', 'Width b', 100, 0.001), L('t', 'Wall t', 8, 0.001), L('ro', 'Outer corner radius ro', 12, 0)],
    build: (p) => {
      const ro = Math.min(p.ro, p.b / 2, p.h / 2);
      const ri = Math.max(0, ro - p.t);
      const outer = roundedRectRing(0, 0, p.b, p.h, ro);
      const inner = roundedRectRing(0, 0, p.b - 2 * p.t, p.h - 2 * p.t, ri).reverse();
      return centreToOrigin([[outer, inner]]);
    },
    validate: (p) => {
      const e: string[] = [];
      pos(p.h, 'Height', e);
      pos(p.b, 'Width', e);
      pos(p.t, 'Wall thickness', e);
      if (p.t * 2 >= Math.min(p.h, p.b)) e.push('Wall thickness is too large: the wall must be less than half the smallest outside dimension.');
      if (p.ro > Math.min(p.h, p.b) / 2) e.push('Corner radius cannot exceed half the smallest outside dimension.');
      return e;
    },
  },
  {
    id: 'shs',
    name: 'Hollow Square (SHS)',
    category: 'Hollow',
    params: [L('a', 'Side a', 150, 0.001), L('t', 'Wall t', 8, 0.001), L('ro', 'Outer corner radius ro', 12, 0)],
    build: (p) => {
      const ro = Math.min(p.ro, p.a / 2);
      const ri = Math.max(0, ro - p.t);
      const outer = roundedRectRing(0, 0, p.a, p.a, ro);
      const inner = roundedRectRing(0, 0, p.a - 2 * p.t, p.a - 2 * p.t, ri).reverse();
      return centreToOrigin([[outer, inner]]);
    },
    validate: (p) => {
      const e: string[] = [];
      pos(p.a, 'Side', e);
      pos(p.t, 'Wall thickness', e);
      if (p.t * 2 >= p.a) e.push('Wall thickness is too large for this side length.');
      return e;
    },
  },
  {
    id: 'circle',
    name: 'Circular Solid',
    category: 'Solid',
    params: [L('d', 'Diameter d', 200, 0.001)],
    build: (p) => centreToOrigin([[circleRing(0, 0, p.d / 2)]]),
    validate: (p) => {
      const e: string[] = [];
      pos(p.d, 'Diameter', e);
      return e;
    },
  },
  {
    id: 'chs',
    name: 'Circular Hollow (CHS)',
    category: 'Hollow',
    params: [L('d', 'Outside diameter d', 200, 0.001), L('t', 'Wall t', 8, 0.001)],
    build: (p) => {
      const outer = circleRing(0, 0, p.d / 2);
      const inner = circleRing(0, 0, p.d / 2 - p.t).reverse();
      return centreToOrigin([[outer, inner]]);
    },
    validate: (p) => {
      const e: string[] = [];
      pos(p.d, 'Outside diameter', e);
      pos(p.t, 'Wall thickness', e);
      if (p.t * 2 >= p.d) e.push('Wall thickness must be less than half the outside diameter.');
      return e;
    },
  },
  {
    id: 'ibeam',
    name: 'I-Beam / Wide Flange',
    category: 'Open',
    params: [
      L('h', 'Overall depth h', 300, 0.001),
      L('b', 'Flange width b', 150, 0.001),
      L('tw', 'Web thickness tw', 8, 0.001),
      L('tf', 'Flange thickness tf', 12, 0.001),
      L('r1', 'Root radius r1', 10, 0),
      L('r2', 'Toe radius r2', 0, 0),
      { key: 'alpha', label: 'Flange slope α', unit: 'angle', def: 0, min: 0, max: 30, step: 0.5 },
    ],
    build: (p) => centreToOrigin([[iRing(p)]]),
    validate: (p) => {
      const e: string[] = [];
      pos(p.h, 'Depth', e);
      pos(p.b, 'Flange width', e);
      pos(p.tw, 'Web thickness', e);
      pos(p.tf, 'Flange thickness', e);
      const r1 = p.r1 ?? p.r ?? 0;
      const r2 = p.r2 ?? 0;
      const alpha = p.alpha ?? p.taperDeg ?? 0;
      if (p.tf * 2 >= p.h) e.push('Two flanges are thicker than the depth.');
      if (p.tw >= p.b) e.push('Web thickness must be smaller than the flange width.');
      if (!Number.isFinite(alpha) || alpha < 0 || alpha >= 45) e.push('Flange slope α must be between 0° and 45°.');
      const s = Number.isFinite(alpha) && alpha >= 0 && alpha < 45 ? Math.tan(alpha * T) : 0;
      const halfOverhang = Math.max(0, (p.b - p.tw) / 4);
      const tfTip = p.tf - halfOverhang * s;
      const tfRoot = p.tf + halfOverhang * s;
      if (tfTip <= 0) e.push('Flange slope makes the flange tip thickness zero or negative.');
      if (tfRoot * 2 >= p.h && p.tf * 2 < p.h) e.push('Flange slope makes the flange root thickness exceed the depth.');
      const a = Math.atan(s);
      const sinA = Math.sin(a);
      const k1 = Math.cos(a) / (1 + sinA);
      if (!Number.isFinite(r1) || r1 < 0) e.push('Root radius cannot be negative.');
      if (r1 * (1 - sinA) > (p.b - p.tw) / 2) e.push('Root radius is too large for the flange overhang.');
      if (r1 * k1 > (p.h - 2 * tfRoot) / 2) e.push('Root radius is too large for the clear web height.');
      if (!Number.isFinite(r2) || r2 < 0) e.push('Toe radius cannot be negative.');
      if (r2 * k1 > tfTip) e.push('Toe radius cannot exceed the flange tip thickness.');
      if (r2 > 0 && (r1 + r2) * (1 - sinA) > (p.b - p.tw) / 2) e.push('Root and toe radii exceed the flange overhang.');
      return e;
    },
  },
  {
    id: 'tbeam',
    name: 'T-Beam',
    category: 'Open',
    params: [L('h', 'Overall depth h', 250, 0.001), L('b', 'Flange width b', 150, 0.001), L('tw', 'Web thickness tw', 10, 0.001), L('tf', 'Flange thickness tf', 14, 0.001)],
    build: (p) => centreToOrigin([[teeRing(p)]]),
    validate: (p) => {
      const e: string[] = [];
      pos(p.h, 'Depth', e);
      pos(p.b, 'Flange width', e);
      pos(p.tw, 'Web thickness', e);
      pos(p.tf, 'Flange thickness', e);
      if (p.tf >= p.h) e.push('Flange thickness must be less than the overall depth.');
      return e;
    },
  },
  {
    id: 'angle_eq',
    name: 'Equal Angle',
    category: 'Open',
    params: [L('b', 'Leg b', 100, 0.001), L('t', 'Thickness t', 10, 0.001), L('r1', 'Root radius r1', 10, 0), L('r2', 'Toe radius r2', 5, 0)],
    build: (p) => centreToOrigin([[angleRing({ a: p.b, b: p.b, t: p.t, r1: p.r1, r2: p.r2 })]]),
    validate: (p) => {
      const e: string[] = [];
      pos(p.b, 'Leg', e);
      pos(p.t, 'Thickness', e);
      if (p.t >= p.b) e.push('Thickness must be less than the leg length.');
      return e;
    },
  },
  {
    id: 'angle_uneq',
    name: 'Unequal Angle',
    category: 'Open',
    params: [L('a', 'Long leg a', 150, 0.001), L('b', 'Short leg b', 90, 0.001), L('t', 'Thickness t', 10, 0.001), L('r1', 'Root radius r1', 12, 0), L('r2', 'Toe radius r2', 5, 0)],
    build: (p) => centreToOrigin([[angleRing({ a: p.a, b: p.b, t: p.t, r1: p.r1, r2: p.r2 })]]),
    validate: (p) => {
      const e: string[] = [];
      pos(p.a, 'Long leg', e);
      pos(p.b, 'Short leg', e);
      pos(p.t, 'Thickness', e);
      if (p.t >= Math.min(p.a, p.b)) e.push('Thickness must be less than both legs.');
      return e;
    },
  },
  {
    id: 'double_angle',
    name: 'Double Angle',
    category: 'Built-up',
    params: [
      L('b', 'Leg b', 100, 0.001),
      L('t', 'Thickness t', 10, 0.001),
      L('gap', 'Back-to-back gap', 10, 0),
      L('r1', 'Root radius r1', 10, 0),
      L('r2', 'Toe radius r2', 5, 0),
    ],
    build: (p) => centreToOrigin(doubleAngleRing({ a: p.b, b: p.b, t: p.t, r1: p.r1, r2: p.r2 ?? 0, gap: p.gap })),
    validate: (p) => {
      const e: string[] = [];
      pos(p.b, 'Leg', e);
      pos(p.t, 'Thickness', e);
      if (p.t >= p.b) e.push('Thickness must be less than the leg length.');
      if (p.gap < 0) e.push('Gap cannot be negative.');
      return e;
    },
  },
  {
    id: 'channel',
    name: 'Channel (C)',
    category: 'Open',
    params: [
      L('h', 'Depth h', 200, 0.001),
      L('b', 'Flange width b', 80, 0.001),
      L('tw', 'Web thickness tw', 7, 0.001),
      L('tf', 'Flange thickness tf', 11, 0.001),
      L('r1', 'Root radius r1', 9, 0),
    ],
    build: (p) => centreToOrigin([[channelRing(p)]]),
    validate: (p) => {
      const e: string[] = [];
      pos(p.h, 'Depth', e);
      pos(p.b, 'Flange width', e);
      pos(p.tw, 'Web thickness', e);
      pos(p.tf, 'Flange thickness', e);
      if (p.tf * 2 >= p.h) e.push('Two flanges are thicker than the depth.');
      if (p.tw >= p.b) e.push('Web thickness must be smaller than the flange width.');
      return e;
    },
  },
  {
    id: 'double_channel',
    name: 'Double Channel',
    category: 'Built-up',
    params: [
      L('h', 'Depth h', 200, 0.001),
      L('b', 'Flange width b', 80, 0.001),
      L('tw', 'Web thickness tw', 7, 0.001),
      L('tf', 'Flange thickness tf', 11, 0.001),
      L('gap', 'Gap between webs', 10, 0),
      L('r1', 'Root radius r1', 9, 0),
    ],
    build: (p) => centreToOrigin(doubleChannelRing({ h: p.h, b: p.b, tw: p.tw, tf: p.tf, r1: p.r1 ?? 0, gap: p.gap })),
    validate: (p) => {
      const e: string[] = [];
      pos(p.h, 'Depth', e);
      pos(p.b, 'Flange width', e);
      pos(p.tw, 'Web thickness', e);
      pos(p.tf, 'Flange thickness', e);
      if (p.tf * 2 >= p.h) e.push('Two flanges are thicker than the depth.');
      if (p.tw >= p.b) e.push('Web thickness must be smaller than the flange width.');
      if (p.gap < 0) e.push('Gap cannot be negative.');
      return e;
    },
  },
  {
    id: 'bulb',
    name: 'Bulb Plate (Ship)',
    category: 'Open',
    params: [
      L('A', 'Depth A', 180, 0.001),
      L('t', 'Web thickness t', 9.5, 0.001),
      L('d', 'Bulb width d', 23, 0.001),
      L('r1', 'Root radius r1', 7, 0),
      L('r2', 'Toe radius r2', 2, 0),
    ],
    build: (p) => centreToOrigin([[bulbRing(p)]]),
    validate: (p) => {
      const e: string[] = [];
      pos(p.A, 'Depth A', e);
      pos(p.t, 'Web thickness t', e);
      pos(p.d, 'Bulb width d', e);
      const r1 = p.r1 ?? 0;
      const r2 = p.r2 ?? 0;
      const tan30 = Math.tan(Math.PI / 6);
      if (!Number.isFinite(r1) || r1 < 0) e.push('Root radius r1 cannot be negative.');
      if (!Number.isFinite(r2) || r2 < 0) e.push('Toe radius r2 cannot be negative.');
      if (r1 > p.d) e.push('Root radius r1 cannot exceed bulb width d.');
      if (r1 + r2 > p.t + p.d) e.push('r1 + r2 cannot exceed total width t + d.');
      if (r2 > p.A) e.push('Toe radius r2 cannot exceed depth A.');
      if (p.d * tan30 + r1 * (1 + 2 * tan30) > p.A) e.push('Bulb height exceeds overall depth A.');
      return e;
    },
  },
  {
    id: 'triangle',
    name: 'Triangular Section',
    category: 'Solid',
    params: [L('b', 'Base b', 200, 0.001), L('h', 'Height h', 200, 0.001)],
    build: (p) =>
      centreToOrigin([
        [
          [
            { x: -p.b / 2, y: -p.h / 2 },
            { x: p.b / 2, y: -p.h / 2 },
            { x: 0, y: p.h / 2 },
          ],
        ],
      ]),
    validate: (p) => {
      const e: string[] = [];
      pos(p.b, 'Base', e);
      pos(p.h, 'Height', e);
      return e;
    },
  },
  {
    id: 'rhombus',
    name: 'Rhombus',
    category: 'Solid',
    params: [L('d1', 'Diagonal d1', 200, 0.001), L('d2', 'Diagonal d2', 140, 0.001)],
    build: (p) =>
      centreToOrigin([
        [
          [
            { x: 0, y: -p.d2 / 2 },
            { x: p.d1 / 2, y: 0 },
            { x: 0, y: p.d2 / 2 },
            { x: -p.d1 / 2, y: 0 },
          ],
        ],
      ]),
    validate: (p) => {
      const e: string[] = [];
      pos(p.d1, 'Diagonal d1', e);
      pos(p.d2, 'Diagonal d2', e);
      return e;
    },
  },
  {
    id: 'parallelogram',
    name: 'Parallelogram',
    category: 'Solid',
    params: [L('b', 'Base b', 200, 0.001), L('h', 'Height h', 140, 0.001), L('skew', 'Skew offset', 50, -5000)],
    build: (p) =>
      centreToOrigin([
        [
          [
            { x: -p.b / 2, y: -p.h / 2 },
            { x: p.b / 2, y: -p.h / 2 },
            { x: p.b / 2 + p.skew, y: p.h / 2 },
            { x: -p.b / 2 + p.skew, y: p.h / 2 },
          ],
        ],
      ]),
    validate: (p) => {
      const e: string[] = [];
      pos(p.b, 'Base', e);
      pos(p.h, 'Height', e);
      if (!Number.isFinite(p.skew)) e.push('Skew offset must be a number.');
      return e;
    },
  },
  {
    id: 'box_girder',
    name: 'Box Girder',
    category: 'Built-up',
    params: [
      L('h', 'Depth h', 1200, 0.001),
      L('bTop', 'Top flange width', 600, 0.001),
      L('bBot', 'Bottom flange width', 500, 0.001),
      L('tTop', 'Top flange thickness', 16, 0.001),
      L('tBot', 'Bottom flange thickness', 20, 0.001),
      L('tw', 'Web thickness', 12, 0.001),
      L('diaphragms', 'Internal webs', 0, 0),
      L('tDia', 'Internal web thickness', 12, 0.001),
    ],
    build: (p) => centreToOrigin(boxGirderRings(p)),
    validate: (p) => {
      const e: string[] = [];
      pos(p.h, 'Depth', e);
      pos(p.bTop, 'Top flange width', e);
      pos(p.bBot, 'Bottom flange width', e);
      pos(p.tTop, 'Top flange thickness', e);
      pos(p.tBot, 'Bottom flange thickness', e);
      pos(p.tw, 'Web thickness', e);
      if (p.tTop + p.tBot >= p.h) e.push('Flange thicknesses use up the whole depth.');
      const cosTheta = p.h / Math.hypot(p.h, (p.bTop - p.bBot) / 2);
      const dxWeb = p.tw / cosTheta;
      const xO = (y: number) => p.bBot / 2 + ((y + p.h / 2) / p.h) * ((p.bTop - p.bBot) / 2);
      const ib = xO(-p.h / 2 + p.tBot) - dxWeb;
      const it = xO(p.h / 2 - p.tTop) - dxWeb;
      if (ib <= 0 || it <= 0) e.push('Web thickness leaves no clear void inside the box.');
      const nDia = Math.max(0, Math.round(p.diaphragms ?? 0));
      if (nDia > 0) {
        pos(p.tDia, 'Internal web thickness', e);
        if (nDia * p.tDia >= 2 * Math.min(ib, it)) e.push('Internal webs fill the box cavity.');
      }
      return e;
    },
  },
];

export const templateById = (id: TemplateId): TemplateDef => {
  const t = TEMPLATES.find((x) => x.id === id);
  if (!t) throw new Error(`Unknown template ${id}`);
  return t;
};

export function defaultParams(id: TemplateId): Record<string, number> {
  const t = templateById(id);
  const o: Record<string, number> = {};
  for (const p of t.params) o[p.key] = p.def;
  return o;
}

export function buildTemplate(id: TemplateId, params: Record<string, number>): PolySet {
  return templateById(id).build(params);
}

export function templateDims(id: TemplateId, params: Record<string, number>): DimLine[] {
  return templateById(id).dims?.(params) ?? [];
}

// ------------------------------------------------------------------ database geometry
/**
 * Turns a database record into editable geometry. Dimensions come from the
 * published catalogue; fillet radii are derived where the catalogue does not
 * print them (documented per library).
 */
export function geometryFromDb(gen: string, dims: Record<string, number>): PolySet {
  const n = (k: string, d = 0) => (Number.isFinite(dims[k]) ? dims[k] : d);
    switch (gen) {
    case 'I':
      return centreToOrigin([[iRing({ h: n('d', n('h')), b: n('bf', n('b')), tw: n('tw'), tf: n('tf'), r1: n('r', n('r1')), r2: n('r2') })]]);
    case 'I_TAPERED': {
      const alpha = Number.isFinite(dims.slope_deg)
        ? Math.abs(dims.slope_deg)
        : Number.isFinite(dims.slope_pct)
          ? Math.atan(Math.abs(dims.slope_pct) / 100) / T
          : 0;
      return centreToOrigin([[iRing({ h: n('d', n('h')), b: n('bf', n('b')), tw: n('tw'), tf: n('tf'), r1: n('r1', n('r')), r2: n('r2'), alpha })]]);
    }
    case 'C':
      return centreToOrigin([[channelRing({ h: n('d', n('h')), b: n('bf', n('b')), tw: n('tw'), tf: n('tf'), r1: n('r1', n('r')) })]]);
    case 'C_TAPERED':
      return centreToOrigin([[channelRing({ h: n('d', n('h')), b: n('bf', n('b')), tw: n('tw'), tf: n('tf'), r1: n('r1'), taperDeg: 0 })]]);
    case 'L_EQ': {
      const leg = n('b', n('d'));
      return centreToOrigin([[angleRing({ a: leg, b: leg, t: n('t'), r1: n('r1'), r2: n('r2', 0) })]]);
    }
    case 'L':
      return centreToOrigin([[angleRing({ a: n('d', n('h', n('b'))), b: n('b', n('d')), t: n('t'), r1: n('r1'), r2: n('r2', 0) })]]);
    case 'T':
      return centreToOrigin([[teeRing({ h: n('d', n('h')), b: n('bf', n('b')), tw: n('tw'), tf: n('tf'), r: n('r') })]]);
    case '2L': {
      // AISC: d = outstanding leg, b = back-to-back leg
      return centreToOrigin(doubleAngleRing({ a: n('b', n('d')), b: n('d', n('b')), t: n('t'), r1: n('r1'), gap: 0 }));
    }
    case 'RHS': {
      const t = n('t', n('tnom'));
      const H = n('Ht', n('h', n('d')));
      const Bw = n('B', n('b', n('bf')));
      const ro = Math.min(n('ro', 2 * t) || 2 * t, Bw / 2, H / 2);
      const ri = Math.max(0, n('ri', ro - t));
      return centreToOrigin([[roundedRectRing(0, 0, Bw, H, ro), roundedRectRing(0, 0, Bw - 2 * t, H - 2 * t, ri).reverse()]]);
    }
    case 'SHS': {
      const t = n('t', n('tnom'));
      const S = n('B', n('b', n('bf')));
      const ro = Math.min(n('ro', 2 * t) || 2 * t, S / 2);
      const ri = Math.max(0, n('ri', ro - t));
      return centreToOrigin([[roundedRectRing(0, 0, S, S, ro), roundedRectRing(0, 0, S - 2 * t, S - 2 * t, ri).reverse()]]);
    }
    case 'CHS': {
      const D = n('OD', n('D'));
      const t = n('tdes', n('tnom', n('t')));
      return centreToOrigin([[circleRing(0, 0, D / 2), circleRing(0, 0, D / 2 - t).reverse()]]);
    }
    case 'FLAT':
      return centreToOrigin([[rectRing(-n('b') / 2, -n('t') / 2, n('b') / 2, n('t') / 2)]]);
    default:
      return centreToOrigin([[rectRing(-50, -50, 50, 50)]]);
  }
}

export function dimsFromDb(gen: string, dims: Record<string, number>): Record<string, number> {
  const n = (k: string, d = 0) => (Number.isFinite(dims[k]) ? dims[k] : d);
  switch (gen) {
    case 'RHS':
    case 'SHS':
      return { h: n('Ht', n('d', n('B'))), b: n('B', n('bf')), tw: n('t', n('tnom')), tf: n('t', n('tnom')) };
    case 'CHS':
      return { h: n('OD', n('D')), b: n('OD', n('D')), tw: n('tdes', n('tnom')), tf: n('tdes', n('tnom')) };
    case 'FLAT':
      return { h: n('t'), b: n('b'), tw: n('b'), tf: n('t') };
    default:
      return { h: n('d'), b: n('bf', n('b')), tw: n('tw', n('t')), tf: n('tf', n('t')) };
  }
}

export function v(x: number, y: number): Vec {
  return { x, y };
}

// ------------------------------------------------------------------ dimension annotations
/** Dimension lines for the selected template, in local coordinates. */
const D = (a: Vec, b: Vec, text: string, paramKey?: string, wa?: Vec, wb?: Vec): DimLine => ({ a, b, wa, wb, text, paramKey });
const R = (anchor: Vec, tip: Vec, text: string, paramKey: string): DimLine => D(tip, tip, text, paramKey, anchor, tip);

const DIMS: Record<TemplateId, (p: Record<string, number>) => DimLine[]> = {
  rect: (p) => {
    const off = Math.max(18, Math.max(p.b, p.h) * 0.12);
    return [
      D({ x: -p.b / 2, y: -p.h / 2 - off }, { x: p.b / 2, y: -p.h / 2 - off }, `b = ${p.b}`, 'b', { x: -p.b / 2, y: -p.h / 2 }, { x: p.b / 2, y: -p.h / 2 }),
      D({ x: p.b / 2 + off, y: -p.h / 2 }, { x: p.b / 2 + off, y: p.h / 2 }, `h = ${p.h}`, 'h', { x: p.b / 2, y: -p.h / 2 }, { x: p.b / 2, y: p.h / 2 }),
    ];
  },
  square: (p) => {
    const off = Math.max(18, p.a * 0.12);
    return [
      D({ x: -p.a / 2, y: -p.a / 2 - off }, { x: p.a / 2, y: -p.a / 2 - off }, `a = ${p.a}`, 'a', { x: -p.a / 2, y: -p.a / 2 }, { x: p.a / 2, y: -p.a / 2 }),
      D({ x: p.a / 2 + off, y: -p.a / 2 }, { x: p.a / 2 + off, y: p.a / 2 }, `a = ${p.a}`, 'a', { x: p.a / 2, y: -p.a / 2 }, { x: p.a / 2, y: p.a / 2 }),
    ];
  },
  rhs: (p) => {
    const off = Math.max(18, Math.max(p.b, p.h) * 0.14);
    const offT = Math.max(14, p.h * 0.09);
    return [
      D({ x: -p.b / 2, y: -p.h / 2 - off }, { x: p.b / 2, y: -p.h / 2 - off }, `b = ${p.b}`, 'b', { x: -p.b / 2, y: -p.h / 2 }, { x: p.b / 2, y: -p.h / 2 }),
      D({ x: p.b / 2 + off, y: -p.h / 2 }, { x: p.b / 2 + off, y: p.h / 2 }, `h = ${p.h}`, 'h', { x: p.b / 2, y: -p.h / 2 }, { x: p.b / 2, y: p.h / 2 }),
      D({ x: p.b / 2 - p.t, y: p.h / 2 + offT }, { x: p.b / 2, y: p.h / 2 + offT }, `t = ${p.t}`, 't', { x: p.b / 2 - p.t, y: p.h / 2 }, { x: p.b / 2, y: p.h / 2 }),
    ];
  },
  shs: (p) => {
    const off = Math.max(18, p.a * 0.14);
    const offT = Math.max(14, p.a * 0.09);
    return [
      D({ x: -p.a / 2, y: -p.a / 2 - off }, { x: p.a / 2, y: -p.a / 2 - off }, `a = ${p.a}`, 'a', { x: -p.a / 2, y: -p.a / 2 }, { x: p.a / 2, y: -p.a / 2 }),
      D({ x: p.a / 2 + off, y: -p.a / 2 }, { x: p.a / 2 + off, y: p.a / 2 }, `a = ${p.a}`, 'a', { x: p.a / 2, y: -p.a / 2 }, { x: p.a / 2, y: p.a / 2 }),
      D({ x: p.a / 2 - p.t, y: p.a / 2 + offT }, { x: p.a / 2, y: p.a / 2 + offT }, `t = ${p.t}`, 't', { x: p.a / 2 - p.t, y: p.a / 2 }, { x: p.a / 2, y: p.a / 2 }),
    ];
  },
  circle: (p) => {
    const off = Math.max(18, p.d * 0.14);
    return [
      D({ x: -p.d / 2, y: -p.d / 2 - off }, { x: p.d / 2, y: -p.d / 2 - off }, `d = ${p.d}`, 'd', { x: -p.d / 2, y: 0 }, { x: p.d / 2, y: 0 }),
    ];
  },
  chs: (p) => {
    const off = Math.max(18, p.d * 0.14);
    return [
      D({ x: -p.d / 2, y: -p.d / 2 - off }, { x: p.d / 2, y: -p.d / 2 - off }, `d = ${p.d}`, 'd', { x: -p.d / 2, y: 0 }, { x: p.d / 2, y: 0 }),
      D({ x: p.d / 2 + off, y: p.d / 2 - p.t }, { x: p.d / 2 + off, y: p.d / 2 }, `t = ${p.t}`, 't', { x: 0, y: p.d / 2 - p.t }, { x: 0, y: p.d / 2 }),
    ];
  },
  ibeam: (p) => {
    const off = Math.max(26, Math.max(p.b, p.h) * 0.12);
    const r1 = p.r1 ?? p.r ?? 0;
    const r2 = p.r2 ?? 0;
    const k = 1 - Math.SQRT1_2;
    return [
      D({ x: -p.b / 2, y: -p.h / 2 - off }, { x: p.b / 2, y: -p.h / 2 - off }, `b = ${p.b}`, 'b', { x: -p.b / 2, y: -p.h / 2 }, { x: p.b / 2, y: -p.h / 2 }),
      D({ x: p.b / 2 + off, y: -p.h / 2 }, { x: p.b / 2 + off, y: p.h / 2 }, `h = ${p.h}`, 'h', { x: p.b / 2, y: -p.h / 2 }, { x: p.b / 2, y: p.h / 2 }),
      D({ x: -p.b / 2 - off, y: p.h / 2 - p.tf }, { x: -p.b / 2 - off, y: p.h / 2 }, `tf = ${p.tf}`, 'tf', { x: -p.b / 2, y: p.h / 2 - p.tf }, { x: -p.b / 2, y: p.h / 2 }),
      D({ x: -p.tw / 2, y: p.h / 2 + off }, { x: p.tw / 2, y: p.h / 2 + off }, `tw = ${p.tw}`, 'tw', { x: -p.tw / 2, y: p.h / 2 - p.tf }, { x: p.tw / 2, y: p.h / 2 - p.tf }),
      R({ x: -p.tw / 2 - r1 * k, y: -p.h / 2 + p.tf + r1 * k }, { x: -p.b / 2 - off, y: -p.h / 2 + p.tf }, `r1 = ${r1}`, 'r1'),
      R({ x: p.b / 2 - r2 * k, y: -p.h / 2 + p.tf - r2 * k }, { x: p.b / 2 + off * 1.15, y: -p.h / 2 - off * 0.35 }, `r2 = ${r2}`, 'r2'),
    ];
  },
  tbeam: (p) => {
    const off = Math.max(26, Math.max(p.b, p.h) * 0.12);
    return [
      D({ x: -p.b / 2, y: p.h / 2 + off }, { x: p.b / 2, y: p.h / 2 + off }, `b = ${p.b}`, 'b', { x: -p.b / 2, y: p.h / 2 }, { x: p.b / 2, y: p.h / 2 }),
      D({ x: p.b / 2 + off, y: -p.h / 2 }, { x: p.b / 2 + off, y: p.h / 2 }, `h = ${p.h}`, 'h', { x: p.b / 2, y: -p.h / 2 }, { x: p.b / 2, y: p.h / 2 }),
      D({ x: -p.b / 2 - off * 0.9, y: p.h / 2 - p.tf }, { x: -p.b / 2 - off * 0.9, y: p.h / 2 }, `tf = ${p.tf}`, 'tf', { x: -p.b / 2, y: p.h / 2 - p.tf }, { x: -p.b / 2, y: p.h / 2 }),
      D({ x: -p.tw / 2, y: -p.h / 2 - off * 0.9 }, { x: p.tw / 2, y: -p.h / 2 - off * 0.9 }, `tw = ${p.tw}`, 'tw', { x: -p.tw / 2, y: -p.h / 2 }, { x: p.tw / 2, y: -p.h / 2 }),
    ];
  },
  angle_eq: (p) => {
    const bb = bboxOf(centreToOrigin([[angleRing({ a: p.b, b: p.b, t: p.t, r1: p.r1, r2: p.r2 })]]));
    const off = Math.max(26, p.b * 0.16);
    const r1 = p.r1 ?? 0;
    const r2 = p.r2 ?? 0;
    const k = 1 - Math.SQRT1_2;
    return [
      D({ x: bb.xmin, y: bb.ymin - off }, { x: bb.xmax, y: bb.ymin - off }, `b = ${p.b}`, 'b', { x: bb.xmin, y: bb.ymin }, { x: bb.xmax, y: bb.ymin }),
      D({ x: bb.xmin - off * 1.1, y: bb.ymin }, { x: bb.xmin - off * 1.1, y: bb.ymax }, `b = ${p.b}`, 'b', { x: bb.xmin, y: bb.ymin }, { x: bb.xmin, y: bb.ymax }),
      D({ x: bb.xmin, y: bb.ymax + off }, { x: bb.xmin + p.t, y: bb.ymax + off }, `t = ${p.t}`, 't', { x: bb.xmin, y: bb.ymax }, { x: bb.xmin + p.t, y: bb.ymax }),
      R({ x: bb.xmin + p.t + r1 * k, y: bb.ymin + p.t + r1 * k }, { x: bb.xmax + off * 1.15, y: bb.ymin + bb.h * 0.6 }, `r1 = ${r1}`, 'r1'),
      R({ x: bb.xmax - r2 * k, y: bb.ymin + p.t - r2 * k }, { x: bb.xmax + off * 1.15, y: bb.ymin + p.t * 0.5 }, `r2 = ${r2}`, 'r2'),
    ];
  },
  angle_uneq: (p) => {
    const bb = bboxOf(centreToOrigin([[angleRing({ a: p.a, b: p.b, t: p.t, r1: p.r1, r2: p.r2 })]]));
    const offY = Math.max(26, p.a * 0.14);
    const offX = Math.max(26, p.b * 0.18);
    const r1 = p.r1 ?? 0;
    const r2 = p.r2 ?? 0;
    const k = 1 - Math.SQRT1_2;
    return [
      D({ x: bb.xmin, y: bb.ymin - offY }, { x: bb.xmax, y: bb.ymin - offY }, `b = ${p.b}`, 'b', { x: bb.xmin, y: bb.ymin }, { x: bb.xmax, y: bb.ymin }),
      D({ x: bb.xmin - offX * 1.1, y: bb.ymin }, { x: bb.xmin - offX * 1.1, y: bb.ymax }, `a = ${p.a}`, 'a', { x: bb.xmin, y: bb.ymin }, { x: bb.xmin, y: bb.ymax }),
      D({ x: bb.xmin, y: bb.ymax + offY }, { x: bb.xmin + p.t, y: bb.ymax + offY }, `t = ${p.t}`, 't', { x: bb.xmin, y: bb.ymax }, { x: bb.xmin + p.t, y: bb.ymax }),
      R({ x: bb.xmin + p.t + r1 * k, y: bb.ymin + p.t + r1 * k }, { x: bb.xmax + offX * 1.15, y: bb.ymin + bb.h * 0.6 }, `r1 = ${r1}`, 'r1'),
      R({ x: bb.xmax - r2 * k, y: bb.ymin + p.t - r2 * k }, { x: bb.xmax + offX * 1.15, y: bb.ymin + p.t * 0.5 }, `r2 = ${r2}`, 'r2'),
    ];
  },
  double_angle: (p) => {
    const bb = bboxOf(centreToOrigin(doubleAngleRing({ a: p.b, b: p.b, t: p.t, r1: p.r1, r2: p.r2 ?? 0, gap: p.gap })));
    const off = Math.max(26, p.b * 0.16);
    const g = Math.max(0, p.gap ?? 0);
    const r1 = p.r1 ?? 0;
    const r2 = p.r2 ?? 0;
    const k = 1 - Math.SQRT1_2;
    return [
      D({ x: g / 2, y: bb.ymin - off }, { x: bb.xmax, y: bb.ymin - off }, `b = ${p.b}`, 'b', { x: g / 2, y: bb.ymin }, { x: bb.xmax, y: bb.ymin }),
      D({ x: bb.xmin - off * 1.1, y: bb.ymin }, { x: bb.xmin - off * 1.1, y: bb.ymax }, `b = ${p.b}`, 'b', { x: bb.xmin, y: bb.ymin }, { x: bb.xmin, y: bb.ymax }),
      D({ x: -g / 2, y: bb.ymax + off }, { x: g / 2, y: bb.ymax + off }, `gap = ${p.gap}`, 'gap', { x: -g / 2, y: bb.ymax }, { x: g / 2, y: bb.ymax }),
      D({ x: g / 2, y: bb.ymax + off * 2.1 }, { x: g / 2 + p.t, y: bb.ymax + off * 2.1 }, `t = ${p.t}`, 't', { x: g / 2, y: bb.ymax }, { x: g / 2 + p.t, y: bb.ymax }),
      R({ x: g / 2 + p.t + r1 * k, y: bb.ymin + p.t + r1 * k }, { x: bb.xmax + off * 1.15, y: bb.ymin + bb.h * 0.6 }, `r1 = ${r1}`, 'r1'),
      R({ x: bb.xmax - r2 * k, y: bb.ymin + p.t - r2 * k }, { x: bb.xmax + off * 1.15, y: bb.ymin + p.t * 0.5 }, `r2 = ${r2}`, 'r2'),
    ];
  },
  channel: (p) => {
    const off = Math.max(26, Math.max(p.b, p.h) * 0.13);
    const r1 = p.r1 ?? 0;
    const k = 1 - Math.SQRT1_2;
    return [
      D({ x: -p.b / 2, y: -p.h / 2 - off }, { x: p.b / 2, y: -p.h / 2 - off }, `b = ${p.b}`, 'b', { x: -p.b / 2, y: -p.h / 2 }, { x: p.b / 2, y: -p.h / 2 }),
      D({ x: p.b / 2 + off * 1.1, y: -p.h / 2 }, { x: p.b / 2 + off * 1.1, y: p.h / 2 }, `h = ${p.h}`, 'h', { x: p.b / 2, y: -p.h / 2 }, { x: p.b / 2, y: p.h / 2 }),
      D({ x: -p.b / 2 - off * 1.1, y: p.h / 2 - p.tf }, { x: -p.b / 2 - off * 1.1, y: p.h / 2 }, `tf = ${p.tf}`, 'tf', { x: -p.b / 2, y: p.h / 2 - p.tf }, { x: -p.b / 2, y: p.h / 2 }),
      D({ x: -p.b / 2, y: p.h / 2 + off }, { x: -p.b / 2 + p.tw, y: p.h / 2 + off }, `tw = ${p.tw}`, 'tw', { x: -p.b / 2, y: p.h / 2 }, { x: -p.b / 2 + p.tw, y: p.h / 2 }),
      R({ x: -p.b / 2 + p.tw + r1 * k, y: -p.h / 2 + p.tf + r1 * k }, { x: -p.b / 2 - off * 1.1, y: -p.h / 2 + p.tf }, `r1 = ${r1}`, 'r1'),
    ];
  },
  double_channel: (p) => {
    const off = Math.max(26, Math.max(p.b, p.h) * 0.13);
    const r1 = p.r1 ?? 0;
    const k = 1 - Math.SQRT1_2;
    return [
      D({ x: p.gap / 2, y: -p.h / 2 - off }, { x: p.gap / 2 + p.b, y: -p.h / 2 - off }, `b = ${p.b}`, 'b', { x: p.gap / 2, y: -p.h / 2 }, { x: p.gap / 2 + p.b, y: -p.h / 2 }),
      D({ x: p.b + p.gap / 2 + off * 1.1, y: -p.h / 2 }, { x: p.b + p.gap / 2 + off * 1.1, y: p.h / 2 }, `h = ${p.h}`, 'h', { x: p.b + p.gap / 2, y: -p.h / 2 }, { x: p.b + p.gap / 2, y: p.h / 2 }),
      D({ x: -p.gap / 2, y: p.h / 2 + off }, { x: p.gap / 2, y: p.h / 2 + off }, `gap = ${p.gap}`, 'gap', { x: -p.gap / 2, y: p.h / 2 }, { x: p.gap / 2, y: p.h / 2 }),
      R({ x: -p.gap / 2 - p.tw - r1 * k, y: -p.h / 2 + p.tf + r1 * k }, { x: -p.b - p.gap / 2 - off * 1.1, y: -p.h / 2 + p.tf }, `r1 = ${r1}`, 'r1'),
    ];
  },
  bulb: (p) => {
    const w = p.t + p.d;
    const off = Math.max(26, Math.max(w, p.A) * 0.14);
    const tan30 = Math.tan(Math.PI / 6);
    const r1 = p.r1 ?? 0;
    const r2 = p.r2 ?? 0;
    const k = 1 - Math.SQRT1_2;
    const cyRoot = p.A / 2 - r1 * (1 + 2 * tan30) - p.d * tan30;
    return [
      D({ x: -w / 2 - off * 1.1, y: -p.A / 2 }, { x: -w / 2 - off * 1.1, y: p.A / 2 }, `A = ${p.A}`, 'A', { x: -w / 2, y: -p.A / 2 }, { x: -w / 2, y: p.A / 2 }),
      D({ x: -w / 2, y: -p.A / 2 - off }, { x: -w / 2 + p.t, y: -p.A / 2 - off }, `t = ${p.t}`, 't', { x: -w / 2, y: -p.A / 2 }, { x: -w / 2 + p.t, y: -p.A / 2 }),
      D({ x: -w / 2 + p.t, y: p.A / 2 + off }, { x: w / 2, y: p.A / 2 + off }, `d = ${p.d}`, 'd', { x: -w / 2 + p.t, y: p.A / 2 }, { x: w / 2, y: p.A / 2 - r1 }),
      R({ x: -w / 2 + p.t + r1 * (1 - Math.cos(Math.PI / 6)), y: cyRoot + r1 * 0.5 }, { x: w / 2 + off * 1.1, y: cyRoot }, `r1 = ${r1}`, 'r1'),
      R({ x: -w / 2 + r2 * k, y: p.A / 2 - r2 * k }, { x: -w / 2 - off * 1.1, y: p.A / 2 + off * 0.35 }, `r2 = ${r2}`, 'r2'),
    ];
  },
  triangle: (p) => {
    const off = Math.max(18, Math.max(p.b, p.h) * 0.13);
    return [
      D({ x: -p.b / 2, y: -p.h / 2 - off }, { x: p.b / 2, y: -p.h / 2 - off }, `b = ${p.b}`, 'b', { x: -p.b / 2, y: -p.h / 2 }, { x: p.b / 2, y: -p.h / 2 }),
      D({ x: p.b / 2 + off, y: -p.h / 2 }, { x: p.b / 2 + off, y: p.h / 2 }, `h = ${p.h}`, 'h', { x: p.b / 2, y: -p.h / 2 }, { x: 0, y: p.h / 2 }),
    ];
  },
  rhombus: (p) => {
    const off = Math.max(18, Math.max(p.d1, p.d2) * 0.13);
    return [
      D({ x: -p.d1 / 2, y: -p.d2 / 2 - off }, { x: p.d1 / 2, y: -p.d2 / 2 - off }, `d1 = ${p.d1}`, 'd1', { x: -p.d1 / 2, y: 0 }, { x: p.d1 / 2, y: 0 }),
      D({ x: p.d1 / 2 + off, y: -p.d2 / 2 }, { x: p.d1 / 2 + off, y: p.d2 / 2 }, `d2 = ${p.d2}`, 'd2', { x: 0, y: -p.d2 / 2 }, { x: 0, y: p.d2 / 2 }),
    ];
  },
  parallelogram: (p) => {
    const s = p.skew / 2;
    const w = p.b + Math.abs(p.skew);
    const offY = Math.max(18, p.h * 0.14);
    const offX = Math.max(18, w * 0.12);
    return [
      D({ x: -p.b / 2 - s, y: -p.h / 2 - offY }, { x: p.b / 2 - s, y: -p.h / 2 - offY }, `b = ${p.b}`, 'b', { x: -p.b / 2 - s, y: -p.h / 2 }, { x: p.b / 2 - s, y: -p.h / 2 }),
      D({ x: w / 2 + offX, y: -p.h / 2 }, { x: w / 2 + offX, y: p.h / 2 }, `h = ${p.h}`, 'h', { x: p.b / 2 - s, y: -p.h / 2 }, { x: p.b / 2 + s, y: p.h / 2 }),
      D({ x: -p.b / 2 - s, y: p.h / 2 + offY }, { x: -p.b / 2 + s, y: p.h / 2 + offY }, `skew = ${p.skew}`, 'skew', { x: -p.b / 2 - s, y: p.h / 2 }, { x: -p.b / 2 + s, y: p.h / 2 }),
    ];
  },
  box_girder: (p) => {
    const maxW = Math.max(p.bTop, p.bBot);
    const offY = Math.max(22, p.h * 0.08);
    const offX = Math.max(22, maxW * 0.12);
    return [
      D({ x: -p.bTop / 2, y: p.h / 2 + offY }, { x: p.bTop / 2, y: p.h / 2 + offY }, `bTop = ${p.bTop}`, 'bTop', { x: -p.bTop / 2, y: p.h / 2 }, { x: p.bTop / 2, y: p.h / 2 }),
      D({ x: -p.bBot / 2, y: -p.h / 2 - offY }, { x: p.bBot / 2, y: -p.h / 2 - offY }, `bBot = ${p.bBot}`, 'bBot', { x: -p.bBot / 2, y: -p.h / 2 }, { x: p.bBot / 2, y: -p.h / 2 }),
      D({ x: maxW / 2 + offX, y: -p.h / 2 }, { x: maxW / 2 + offX, y: p.h / 2 }, `h = ${p.h}`, 'h', { x: p.bBot / 2, y: -p.h / 2 }, { x: p.bTop / 2, y: p.h / 2 }),
      D({ x: -maxW / 2 - offX * 0.85, y: p.h / 2 - p.tTop }, { x: -maxW / 2 - offX * 0.85, y: p.h / 2 }, `tTop = ${p.tTop}`, 'tTop', { x: -p.bTop / 2, y: p.h / 2 - p.tTop }, { x: -p.bTop / 2, y: p.h / 2 }),
    ];
  },
};

export interface ThicknessCallout {
  p0: Vec;
  p1: Vec;
  textPos: Vec;
  anchor: 'start' | 'middle' | 'end';
  label: string;
}

/** Thickness dimension callouts positioned directly on a database section outline (local Y-up coords). */
export function sectionThicknessAnnotations(
  gen: string,
  dims: Record<string, number>,
  bb: { xmin: number; xmax: number; ymin: number; ymax: number; w: number; h: number },
  fmtVal: (v: number) => string = (v) => String(Number(v.toFixed(1))),
): ThicknessCallout[] {
  const maxDim = Math.max(bb.w, bb.h, 1e-6);
  const t = dims.tw ?? dims.t ?? dims.tnom ?? dims.tdes;
  const tf = dims.tf;
  const out: ThicknessCallout[] = [];
  const topFlangeY = (x: number, thick: number): ThicknessCallout => ({
    p0: { x, y: bb.ymax - thick },
    p1: { x, y: bb.ymax },
    textPos: { x, y: bb.ymax + maxDim * 0.13 },
    anchor: 'middle',
    label: `tf=${fmtVal(thick)}`,
  });

  if (gen === 'I' || gen === 'I_TAPERED') {
    const tfEff = tf ?? 0;
    if (tf && tf > 0) out.push(topFlangeY(bb.xmax - bb.w * 0.18, tf));
    if (t && t > 0) {
      const yTw = -Math.max(0, (bb.h / 2 - tfEff) * 0.45);
      out.push({
        p0: { x: -t / 2, y: yTw },
        p1: { x: t / 2, y: yTw },
        textPos: { x: t / 2 + maxDim * 0.12, y: yTw },
        anchor: 'start',
        label: `tw=${fmtVal(t)}`,
      });
    }
  } else if (gen === 'T') {
    const tfEff = tf ?? 0;
    if (tf && tf > 0) out.push(topFlangeY(bb.xmax - bb.w * 0.18, tf));
    if (t && t > 0) {
      const yTw = bb.ymin + (bb.h - tfEff) * 0.32;
      out.push({
        p0: { x: -t / 2, y: yTw },
        p1: { x: t / 2, y: yTw },
        textPos: { x: t / 2 + maxDim * 0.12, y: yTw },
        anchor: 'start',
        label: `tw=${fmtVal(t)}`,
      });
    }
  } else if (gen === 'C' || gen === 'C_TAPERED') {
    const tfEff = tf ?? 0;
    if (tf && tf > 0) out.push(topFlangeY(bb.xmax - bb.w * 0.22, tf));
    if (t && t > 0) {
      const yTw = -Math.max(0, (bb.h / 2 - tfEff) * 0.45);
      out.push({
        p0: { x: bb.xmin, y: yTw },
        p1: { x: bb.xmin + t, y: yTw },
        textPos: { x: bb.xmin - maxDim * 0.08, y: yTw },
        anchor: 'end',
        label: `tw=${fmtVal(t)}`,
      });
    }
  } else if ((gen === 'RHS' || gen === 'SHS' || gen === 'FLAT') && t && t > 0) {
    const xW = bb.w * 0.22;
    out.push({
      p0: { x: xW, y: bb.ymax - t },
      p1: { x: xW, y: bb.ymax },
      textPos: { x: xW, y: bb.ymax + maxDim * 0.13 },
      anchor: 'middle',
      label: `t=${fmtVal(t)}`,
    });
  } else if (gen === 'CHS' && t && t > 0) {
    const R = bb.w / 2;
    const r = Math.max(0, R - t);
    const k = Math.SQRT1_2;
    out.push({
      p0: { x: r * k, y: r * k },
      p1: { x: R * k, y: R * k },
      textPos: { x: (R + maxDim * 0.12) * k, y: (R + maxDim * 0.12) * k },
      anchor: 'start',
      label: `t=${fmtVal(t)}`,
    });
  } else if ((gen === 'L' || gen === 'L_EQ' || gen === '2L') && t && t > 0) {
    const xL = bb.xmax - bb.w * 0.22;
    out.push({
      p0: { x: xL, y: bb.ymin },
      p1: { x: xL, y: bb.ymin + t },
      textPos: { x: xL, y: bb.ymin + t + maxDim * 0.13 },
      anchor: 'middle',
      label: `t=${fmtVal(t)}`,
    });
  }

  return out;
}

for (const t of TEMPLATES) t.dims = DIMS[t.id];
