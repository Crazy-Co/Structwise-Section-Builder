/**
 * Builds the bundled section-library JSON from published source data.
 *
 * Sources (all fetched at build time, never hand-typed):
 *  - AISC Shapes Database v15.0 (SI edition), via github.com/ambaker1/aisc-csv (MIT)
 *  - EN profile geometry + published properties, via github.com/ulmewix/Steel_Section_Database
 *  - IS 808 sections, via github.com/imrubinshao/steel-section-weights
 *
 * Every number in the output JSON comes from one of those files. Nothing is invented.
 * Derived values (root fillet radius r = kdes - tf) are flagged in `notes`.
 */
import fs from 'node:fs';
import path from 'node:path';

const DATA = path.resolve('scripts/raw');
const OUT = path.resolve('src/core/db/data');
fs.mkdirSync(OUT, { recursive: true });

function readCsv(file) {
  const text = fs.readFileSync(path.join(DATA, file), 'utf8').replace(/^\uFEFF/, '');
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== '');
  const head = parseLine(lines[0]);
  return lines.slice(1).map((l) => {
    const cells = parseLine(l);
    const o = {};
    head.forEach((h, i) => (o[h] = cells[i] ?? ''));
    return o;
  });
}
function parseLine(line) {
  const out = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"') {
        if (line[i + 1] === '"') { cur += '"'; i++; } else q = false;
      } else cur += c;
    } else if (c === '"') q = true;
    else if (c === ',') { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur);
  return out.map((s) => s.trim());
}
const num = (v) => {
  if (v === undefined || v === null) return undefined;
  const s = String(v).replace(/,/g, '').trim();
  if (s === '' || s === '-' || s === 'unsupported' || s === 'n/a') return undefined;
  const n = Number(s);
  return Number.isFinite(n) ? n : undefined;
};
const put = (o, k, v) => { if (v !== undefined) o[k] = v; };

// ---------------------------------------------------------------- AISC v15.0
const AISC_CATEGORY = {
  W: 'Wide Flange', HP: 'Bearing Pile', S: 'American Standard Beam', M: 'Miscellaneous I',
  C: 'Channel', MC: 'Miscellaneous Channel', L: 'Angle', WT: 'Structural Tee',
  ST: 'Structural Tee', MT: 'Structural Tee', '2L': 'Double Angle', HSS: 'Hollow Structural', PIPE: 'Pipe',
};
function aiscGen(t) {
  if (['W', 'HP', 'S', 'M'].includes(t)) return t === 'S' || t === 'M' ? 'I_TAPERED' : 'I';
  if (t === 'C') return 'C';
  if (t === 'MC') return 'C';
  if (t === 'L') return 'L_EQ';
  if (t === 'WT' || t === 'ST' || t === 'MT') return 'T';
  if (t === '2L') return '2L';
  if (t === 'HSS') return null; // resolved from Ht/B presence
  if (t === 'PIPE') return 'CHS';
  return 'I';
}
const aisc = readCsv('Shapes-SI.csv').map((r) => {
  const t = r.Type;
  const dims = {};
  put(dims, 'd', num(r.d));
  put(dims, 'bf', num(r.bf));
  put(dims, 'tw', num(r.tw));
  put(dims, 'tf', num(r.tf));
  put(dims, 't', num(r.t));
  put(dims, 'OD', num(r.OD));
  put(dims, 'ID', num(r.ID));
  put(dims, 'Ht', num(r.Ht));
  put(dims, 'B', num(r.B));
  put(dims, 'tnom', num(r.tnom));
  put(dims, 'tdes', num(r.tdes));
  put(dims, 'kdes', num(r.kdes));
  put(dims, 'b', num(r.b));
  if (t === 'HSS' && dims.Ht && dims.B) {
    dims.d = dims.Ht; dims.bf = dims.B;
    dims.t = dims.tnom; dims.tw = dims.tnom; dims.tf = dims.tnom;
  }
  if (dims.kdes && dims.tf) dims.r = Math.max(0, dims.kdes - dims.tf);
  if (t === 'C' || t === 'MC') { dims.r1 = dims.r; }
  const props = {};
  // SI edition units: A mm2, I/J 1e6 mm4, S/Z 1e3 mm3, Cw 1e9 mm6, r mm
  put(props, 'A', num(r.A));
  put(props, 'Ix', num(r.Ix) * 1e6);
  put(props, 'Iy', num(r.Iy) * 1e6);
  put(props, 'Sx', num(r.Sx) * 1e3);
  put(props, 'Sy', num(r.Sy) * 1e3);
  put(props, 'Zx', num(r.Zx) * 1e3);
  put(props, 'Zy', num(r.Zy) * 1e3);
  put(props, 'rx', num(r.rx));
  put(props, 'ry', num(r.ry));
  put(props, 'J', num(r.J) * 1e3); // AISC SI prints J in 10^3 mm^4
  put(props, 'Cw', num(r.Cw) * 1e9);
  put(props, 'Ixy', num(r.Iz) * 1e6);
  put(props, 'Sxy', num(r.Sz) * 1e3);
  put(props, 'eo', num(r.eo));
  put(props, 'xbar', num(r.x));
  put(props, 'ybar', num(r.y));
  put(props, 'ho', num(r.ho));
  let gen = aiscGen(t);
  if (t === 'L' && dims.d && dims.b && Math.abs(dims.d - dims.b) > 0.5) gen = 'L';
  if (t === 'HSS') gen = dims.OD ? 'CHS' : 'RHS';
  return {
    id: `AISC:${r.AISC_Manual_Label}`,
    desig: r.AISC_Manual_Label,
    lib: 'AISC', country: 'United States', std: 'AISC 360 / Shapes DB v15.0',
    family: t, category: AISC_CATEGORY[t] ?? t, gen,
    mass: num(r.W), dims, props,
    notes: dims.kdes && dims.tf ? 'r derived as kdes − tf' : undefined,
  };
});

// ---------------------------------------------------------------- EN profiles
const EN = [
  ['IPE.csv', 'gen_IPE.csv', 'IPE', 'I', 'Universal Beam (IPE)', 'EN 10365'],
  ['HEA.csv', 'gen_HEA.csv', 'HEA', 'I', 'Universal Column (HEA)', 'EN 10365'],
  ['HEB.csv', 'gen_HEB.csv', 'HEB', 'I', 'Universal Column (HEB)', 'EN 10365'],
  ['HEM.csv', 'gen_HEM.csv', 'HEM', 'I', 'Universal Column (HEM)', 'EN 10365'],
  ['IPN.csv', 'gen_IPN.csv', 'IPN', 'I_TAPERED', 'Taper Flange Beam (IPN)', 'EN 10365'],
  ['UPN.csv', 'gen_UPN.csv', 'UPN', 'C_TAPERED', 'Channel (UPN)', 'EN 10365'],
  ['UPE.csv', 'gen_UPE.csv', 'UPE', 'C', 'Channel (UPE)', 'EN 10365'],
  ['SHS-HF.csv', 'gen_SHS-HF.csv', 'SHS-HF', 'SHS', 'Hollow Section (SHS, hot finished)', 'EN 10210'],
  ['SHS-CF.csv', 'gen_SHS-CF.csv', 'SHS-CF', 'SHS', 'Hollow Section (SHS, cold formed)', 'EN 10219'],
  ['RHS-HF.csv', 'gen_RHS-HF.csv', 'RHS-HF', 'RHS', 'Hollow Section (RHS, hot finished)', 'EN 10210'],
  ['RHS-CF.csv', 'gen_RHS-CF.csv', 'RHS-CF', 'RHS', 'Hollow Section (RHS, cold formed)', 'EN 10219'],
  ['CHS-HF.csv', 'gen_CHS-HF.csv', 'CHS-HF', 'CHS', 'Circular Hollow (CHS, hot finished)', 'EN 10210'],
  ['CHS-CF.csv', 'gen_CHS-CF.csv', 'CHS-CF', 'CHS', 'Circular Hollow (CHS, cold formed)', 'EN 10219'],
  ['L-EQ.csv', 'gen_L-EQ.csv', 'L-EQ', 'L_EQ', 'Equal Angle', 'EN 10056'],
  ['L.csv', 'gen_L.csv', 'L', 'L', 'Unequal Angle', 'EN 10056'],
  ['FLAT.csv', 'gen_FLAT.csv', 'FLAT', 'FLAT', 'Flat Bar', 'EN 10058'],
];
const en = [];
for (const [geoFile, propFile, fam, gen, cat, std] of EN) {
  let geo, pr;
  try { geo = readCsv(geoFile); } catch { continue; }
  try { pr = readCsv(propFile); } catch { pr = []; }
  const pmap = new Map(pr.map((r) => [r.designation, r]));
  for (const g of geo) {
    const p = pmap.get(g.designation) ?? {};
    const dims = {};
    for (const k of ['h', 'b', 'tw', 'tf', 't', 'r', 'r1', 'r2', 'ro', 'ri', 'D', 'slope_pct', 'x_tf']) {
      const v = num(g[k]);
      if (v !== undefined) dims[k] = v;
    }
    if (dims.D) dims.OD = dims.D;
    const props = {};
    const cm2 = (v) => (v === undefined ? undefined : v * 100);
    const cm4 = (v) => (v === undefined ? undefined : v * 1e4);
    const cm3 = (v) => (v === undefined ? undefined : v * 1e3);
    const cm6 = (v) => (v === undefined ? undefined : v * 1e6);
    put(props, 'A', cm2(num(p.A_cm2)));
    put(props, 'Ix', cm4(num(p.Iy_cm4)));
    put(props, 'Iy', cm4(num(p.Iz_cm4)));
    put(props, 'Sx', cm3(num(p.Wel_y_cm3)));
    put(props, 'Sx_top', cm3(num(p.Wel_y_top_cm3)));
    put(props, 'Sx_bot', cm3(num(p.Wel_y_bottom_cm3)));
    put(props, 'Sy', cm3(num(p.Wel_z_cm3)));
    put(props, 'Sy_left', cm3(num(p.Wel_z_left_cm3)));
    put(props, 'Sy_right', cm3(num(p.Wel_z_right_cm3)));
    put(props, 'Zx', cm3(num(p.Wpl_y_cm3)));
    put(props, 'Zy', cm3(num(p.Wpl_z_cm3)));
    put(props, 'rx', num(p.i_y_cm) !== undefined ? num(p.i_y_cm) * 10 : undefined);
    put(props, 'ry', num(p.i_z_cm) !== undefined ? num(p.i_z_cm) * 10 : undefined);
    put(props, 'J', cm4(num(p.It_cm4)));
    put(props, 'Cw', cm6(num(p.Iw_cm6)));
    put(props, 'Ixy', cm4(num(p.Iyz_cm4)));
    put(props, 'alpha', num(p.alpha_deg));
    put(props, 'ybar', num(p.ys_cm) !== undefined ? num(p.ys_cm) * 10 : undefined);
    put(props, 'xbar', num(p.zs_cm) !== undefined ? num(p.zs_cm) * 10 : undefined);
    put(props, 'Wt', cm3(num(p.Wt_cm3)));
    const mass = num(p.mass_kg_m) ?? num(g.mass_kg_m);
    en.push({
      id: `EN:${fam}:${g.designation}`, desig: g.designation, lib: 'EN', country: 'Europe',
      std, family: fam, category: cat, gen, mass, dims, props,
      notes: gen === 'L' || gen === 'L_EQ' ? 'properties about geometric axes, centroid offset given' : undefined,
    });
  }
}

// ---------------------------------------------------------------- IS 808
const inLib = [];
{
  const map = [
    ['IN_ismb.csv', 'ISMB', 'I_TAPERED', 'Indian Standard Medium Beam', 'IS 808'],
    ['IN_iswb.csv', 'ISWB', 'I_TAPERED', 'Indian Standard Wide Flange Beam', 'IS 808'],
    ['IN_ismc.csv', 'ISMC', 'C_TAPERED', 'Indian Standard Medium Channel', 'IS 808'],
    ['IN_isa-equal-angles.csv', 'ISA', 'L_EQ', 'Indian Standard Equal Angle', 'IS 808'],
  ];
  for (const [file, fam, gen, cat, std] of map) {
    let rows;
    try { rows = readCsv(file); } catch { continue; }
    for (const r of rows) {
      const dims = {};
      put(dims, 'h', num(r.depth_mm));
      put(dims, 'b', num(r.flange_width_mm) ?? num(r.leg_a_mm));
      put(dims, 'tw', num(r.web_mm) ?? num(r.thickness_mm));
      put(dims, 'tf', num(r.flange_mm) ?? num(r.thickness_mm));
      put(dims, 't', num(r.thickness_mm));
      put(dims, 'r1', num(r.root_radius_mm));
      put(dims, 'r2', num(r.toe_radius_mm));
      put(dims, 'slope_deg', num(r.flange_slope_deg) !== undefined ? 90 - num(r.flange_slope_deg) : undefined);
      if (fam === 'ISA') { dims.h = num(r.leg_a_mm); dims.b = num(r.leg_b_mm); }
      const props = {};
      put(props, 'A', num(r.area_cm2) !== undefined ? num(r.area_cm2) * 100 : undefined);
      put(props, 'Ix', num(r.ix_cm4) !== undefined ? num(r.ix_cm4) * 1e4 : undefined);
      put(props, 'Iy', num(r.iy_cm4) !== undefined ? num(r.iy_cm4) * 1e4 : undefined);
      put(props, 'Sx', num(r.zx_cm3) !== undefined ? num(r.zx_cm3) * 1e3 : undefined);
      put(props, 'Sy', num(r.zy_cm3) !== undefined ? num(r.zy_cm3) * 1e3 : undefined);
      put(props, 'Zx', num(r.zpx_cm3) !== undefined ? num(r.zpx_cm3) * 1e3 : undefined);
      put(props, 'Zy', num(r.zpy_cm3) !== undefined ? num(r.zpy_cm3) * 1e3 : undefined);
      put(props, 'J', num(r.it_cm4) !== undefined ? num(r.it_cm4) * 1e4 : undefined);
      put(props, 'Cw', num(r.iw_cm6) !== undefined ? num(r.iw_cm6) * 1e6 : undefined);
      put(props, 'rx', num(r.rx_cm) !== undefined ? num(r.rx_cm) * 10 : undefined);
      put(props, 'ry', num(r.ry_cm) !== undefined ? num(r.ry_cm) * 10 : undefined);
      put(props, 'Ixy', num(r.iuv_cm4) !== undefined ? num(r.iuv_cm4) * 1e4 : undefined);
      put(props, 'ybar', num(r.cy_cm) !== undefined ? num(r.cy_cm) * 10 : undefined);
      put(props, 'xbar', num(r.cx_cm) !== undefined ? num(r.cx_cm) * 10 : undefined);
      inLib.push({
        id: `IS:${r.section}`, desig: r.section, lib: 'IS', country: 'India', std,
        family: fam, category: cat, gen,
        mass: num(r.mass_kg_m),
        dims, props,
        notes: 'IS 808 rolled section: tapered flanges, root and toe radii',
      });
    }
  }
}

// ---------------------------------------------------------------- write
function write(name, meta, sections) {
  const body = JSON.stringify({ meta, sections });
  fs.writeFileSync(path.join(OUT, name), body);
  console.log(name, sections.length, 'sections', (body.length / 1024).toFixed(0) + ' kB');
}
write('aisc.json', {
  name: 'AISC Shapes Database v15.0 (SI)',
  country: 'United States', standard: 'AISC 360-22 / Shapes Database v15.0',
  source: 'AISC Shapes Database v15.0, SI edition — CSV transcription: github.com/ambaker1/aisc-csv (MIT)',
  unitBasis: 'SI: mm, mm², mm⁴, mm³, mm⁶',
  note: 'Properties as published by AISC. Root fillet radius is not published; r = kdes − tf is used only to draw the profile.',
}, aisc);
write('en.json', {
  name: 'European profile library (EN)',
  country: 'Europe', standard: 'EN 10365 / EN 10210 / EN 10219 / EN 10056 / EN 10058',
  source: 'Geometry and published properties: github.com/ulmewix/Steel_Section_Database',
  unitBasis: 'SI: mm, mm², mm⁴, mm³, mm⁶',
  note: 'EN axis convention y-y = major axis is mapped to the app X axis (Ix). J and Cw are published values; shear centre is not published for these series.',
}, en);
write('is.json', {
  name: 'Indian Standard sections (IS 808)',
  country: 'India', standard: 'IS 808',
  source: 'Transcribed IS 808 tables via github.com/imrubinshao/steel-section-weights — verify against the current IS 808 / SP-6 tables before design use',
  unitBasis: 'SI: mm, mm², mm⁴, mm³, mm⁶',
  note: 'Catalogue values from a third-party transcription of IS 808. Tapered flanges and fillets are modelled approximately when geometry is generated, so computed properties differ slightly from the catalogue.',
}, inLib);
