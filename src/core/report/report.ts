/**
 * PDF report engine (jsPDF). Draws the section as vectors, renders genuine Greek
 * letters (Symbol font) with typographic superscripts/subscripts, wraps all cells
 * cleanly to prevent overflow, keeps consistent headers/footers across pages,
 * and reports governing stress criteria & UC summaries.
 */
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import type { LoadCase, PolySet, ProjectState } from '../types';
import type { GeoProps } from '../props/properties';
import { resolveModelMaterial, type CompositeResult } from '../material/materials';
import { DEFAULT_REPORT_OPTIONS } from '../project/project';
import type { TorsionResult } from '../props/torsion';
import type { ShearAreaResult } from '../props/shear';
import { stressComponentSummary, stressFieldStats, type StressField } from '../stress/stress';
import { jetRgb, renderScientificStressPlotCanvas } from '../stress/contourPlot';
import type { Mesh, MeshStats } from '../mesh/mesh';
import { bboxOf } from '../geometry/poly';

const NAVY: [number, number, number] = [2, 43, 58];
const TEAL: [number, number, number] = [31, 122, 140];
const INK: [number, number, number] = [23, 43, 58];
const LIGHT: [number, number, number] = [245, 247, 250];
const PASS_RGB: [number, number, number] = [5, 122, 85];
const FAIL_RGB: [number, number, number] = [200, 30, 30];

export interface ReportComponentInfo {
  name: string;
  material: string;
  color: string;
  area: number;
  geometry: PolySet;
  sourceDesc?: string;
  position?: string;
  group?: string;
}

export interface ReportInput {
  project: ProjectState;
  geometry: PolySet;
  components: ReportComponentInfo[];
  props: GeoProps;
  composite: CompositeResult | null;
  torsion: TorsionResult | null;
  shear: ShearAreaResult | null;
  stress: StressField | null;
  meshStats: MeshStats | null;
  mesh?: Mesh | null;
  loadCase: LoadCase;
  warnings: string[];
  units: string;
}

/** PDF Type-1 Symbol font byte mapping for Greek letters & math operators. */
const SYMBOL_MAP: Record<string, string> = {
  σ: 's',
  τ: 't',
  α: 'a',
  θ: 'q',
  ν: 'n',
  ρ: 'r',
  φ: 'f',
  Ω: 'W',
  Δ: 'D',
  Σ: 'S',
  π: 'p',
  μ: 'm',
  '∇': '\u00d1',
  '∂': '\u00b6',
  '⊥': '^',
  '√': '\u00d6',
  '≤': '\u00a3',
  '≥': '\u00b3',
  '≈': '\u00bb',
  '∫': '\u00f2',
  '→': '\u00ae',
  '∈': '\u00ce',
};

const SUP_CHAR_MAP: Record<string, string> = {
  '²': '2',
  '³': '3',
  '⁴': '4',
  '⁶': '6',
  '⁸': '8',
};

interface RichSeg {
  text: string;
  sym?: boolean;
  script?: 'sub' | 'sup';
  overbar?: boolean;
}

const sanitizePlain = (t: string): string =>
  t
    .replace(/[−–—]/g, '-')
    .replace(/Ø/g, 'Dia ')
    // Replace any remaining non-WinAnsi character (>0xFF, except bullet 0x2022) so Helvetica never corrupts Tj offsets
    // eslint-disable-next-line no-control-regex
    .replace(/[^\u0000-\u00ff\u2022]/g, ' ');

const formatStressRich = (t: string): string =>
  t
    .replace(/σeff/g, 'σ_{eff}')
    .replace(/σbx/g, 'σ_{bx}')
    .replace(/σby/g, 'σ_{by}')
    .replace(/σvm/g, 'σ_{vM}')
    .replace(/σvM/g, 'σ_{vM}')
    .replace(/σt/g, 'σ_{t}')
    .replace(/σc/g, 'σ_{c}')
    .replace(/σa/g, 'σ_{a}')
    .replace(/σ\+/g, 'σ_{+}')
    .replace(/σ−/g, 'σ_{-}')
    .replace(/τT/g, 'τ_{T}')
    .replace(/τeff/g, 'τ_{eff}')
    .replace(/τx/g, 'τ_{x}')
    .replace(/τy/g, 'τ_{y}')
    .replace(/·fy/g, '·f_{y}')
    .replace(/fy\s*=/g, 'f_{y} =');

function appendToken(out: RichSeg[], text: string, script?: 'sub' | 'sup') {
  const pushSeg = (seg: RichSeg) => {
    const prev = out[out.length - 1];
    if (
      prev &&
      Boolean(prev.sym) === Boolean(seg.sym) &&
      prev.script === seg.script &&
      !prev.overbar &&
      !seg.overbar
    ) {
      prev.text += seg.text;
    } else {
      out.push(seg);
    }
  };

  let plainBuf = '';
  const flushPlain = () => {
    if (plainBuf) {
      pushSeg({ text: sanitizePlain(plainBuf), script });
      plainBuf = '';
    }
  };

  for (const ch of text) {
    if (ch === '\u0304' && plainBuf.length > 0) {
      const base = plainBuf[plainBuf.length - 1];
      plainBuf = plainBuf.slice(0, -1);
      flushPlain();
      pushSeg({ text: base, script, overbar: true });
      continue;
    }
    const supVal = SUP_CHAR_MAP[ch];
    if (supVal) {
      flushPlain();
      pushSeg({ text: supVal, script: 'sup' });
      continue;
    }
    const symVal = SYMBOL_MAP[ch];
    if (symVal) {
      flushPlain();
      pushSeg({ text: symVal, sym: true, script });
      continue;
    }
    plainBuf += ch;
  }
  flushPlain();
}

function parseRichText(src: string): RichSeg[] {
  const normalized = src
    .replace(/x̄/g, 'x\u0304')
    .replace(/ȳ/g, 'y\u0304');
  const out: RichSeg[] = [];
  let i = 0;
  let plain = '';
  const flush = () => {
    if (plain) {
      appendToken(out, plain);
      plain = '';
    }
  };
  while (i < normalized.length) {
    if ((normalized[i] === '_' || normalized[i] === '^') && normalized[i + 1] === '{') {
      const close = normalized.indexOf('}', i + 2);
      if (close > i + 2) {
        flush();
        appendToken(out, normalized.slice(i + 2, close), normalized[i] === '_' ? 'sub' : 'sup');
        i = close + 1;
        continue;
      }
    }
    plain += normalized[i];
    i++;
  }
  flush();
  return out;
}

const PT_TO_MM = 25.4 / 72;

function segWidth(doc: jsPDF, seg: RichSeg, fontSizePt: number, bold: boolean): number {
  const fs = seg.script ? fontSizePt * 0.7 : fontSizePt;
  if (seg.sym) {
    // Symbol font uses uniform default table in jsPDF; 0.62*em avoids glyph crowding
    return seg.text.length * fs * PT_TO_MM * 0.62;
  }
  doc.setFont('helvetica', bold ? 'bold' : 'normal');
  doc.setFontSize(fs);
  return doc.getTextWidth(seg.text);
}

function measureRichLine(doc: jsPDF, segs: RichSeg[], fontSizePt: number, bold: boolean): number {
  let w = 0;
  for (let i = 0; i < segs.length; i++) {
    w += segWidth(doc, segs[i], fontSizePt, bold);
    if (segs[i].overbar && segs[i + 1]?.script === 'sup') w += 0.55;
  }
  return w;
}

/** Word-wrap rich text into fitted lines so no cell or paragraph overflows its box width. */
function wrapRichText(doc: jsPDF, src: string, maxWidthMm: number, fontSizePt: number, bold = false): RichSeg[][] {
  const paras = src.split('\n');
  const lines: RichSeg[][] = [];

  for (const para of paras) {
    if (!para) {
      lines.push([]);
      continue;
    }
    // Split at spaces while keeping spaces attached to following/preceding chunk cleanly
    const rawWords = para.split(/( +)/).filter((x) => x.length > 0);
    let curLine: RichSeg[] = [];
    let curW = 0;

    for (const rw of rawWords) {
      if (/^ +$/.test(rw)) {
        if (!curLine.length) continue;
        const spaceSegs = parseRichText(' ');
        const sw = measureRichLine(doc, spaceSegs, fontSizePt, bold);
        if (curW + sw <= maxWidthMm) {
          curLine.push(...spaceSegs);
          curW += sw;
        }
        continue;
      }
      const wSegs = parseRichText(rw);
      const ww = measureRichLine(doc, wSegs, fontSizePt, bold);
      if (curW + ww <= maxWidthMm || curLine.length === 0) {
        if (ww <= maxWidthMm) {
          curLine.push(...wSegs);
          curW += ww;
        } else {
          // Hard split long uninterrupted mathematical tokens/numbers by glyph so width is strictly bounded
          if (curLine.length) {
            lines.push(curLine);
            curLine = [];
            curW = 0;
          }
          for (const seg of wSegs) {
            let chunk = '';
            for (const ch of seg.text) {
              const test: RichSeg = { ...seg, text: chunk + ch };
              const tw = segWidth(doc, test, fontSizePt, bold);
              if (chunk && curW + tw > maxWidthMm) {
                curLine.push({ ...seg, text: chunk });
                lines.push(curLine);
                curLine = [];
                curW = 0;
                chunk = ch;
              } else {
                chunk += ch;
              }
            }
            if (chunk) {
              const rem: RichSeg = { ...seg, text: chunk };
              const rw2 = segWidth(doc, rem, fontSizePt, bold);
              if (curLine.length && curW + rw2 > maxWidthMm) {
                lines.push(curLine);
                curLine = [rem];
                curW = rw2;
              } else {
                curLine.push(rem);
                curW += rw2;
              }
            }
          }
        }
      } else {
        lines.push(curLine);
        curLine = [...wSegs];
        curW = ww;
      }
    }
    if (curLine.length || !para.trim()) lines.push(curLine);
  }
  const coalesce = (line: RichSeg[]): RichSeg[] => {
    const merged: RichSeg[] = [];
    for (const seg of line) {
      const prev = merged[merged.length - 1];
      if (
        prev &&
        Boolean(prev.sym) === Boolean(seg.sym) &&
        prev.script === seg.script &&
        !prev.overbar &&
        !seg.overbar
      ) {
        prev.text += seg.text;
      } else {
        merged.push({ ...seg });
      }
    }
    return merged;
  };
  return (lines.length ? lines : [[]]).map(coalesce);
}

function drawRichLine(
  doc: jsPDF,
  segs: RichSeg[],
  x: number,
  y: number,
  fontSizePt: number,
  bold: boolean,
  color: [number, number, number],
  align: 'left' | 'center' | 'right' = 'left',
) {
  let cursor = x;
  if (align !== 'left') {
    const totalW = measureRichLine(doc, segs, fontSizePt, bold);
    cursor = align === 'right' ? x - totalW : x - totalW / 2;
  }
  doc.setTextColor(...color);
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    const fs = seg.script ? fontSizePt * 0.7 : fontSizePt;
    const dy = seg.script === 'sup' ? -fontSizePt * 0.115 : seg.script === 'sub' ? fontSizePt * 0.085 : 0;
    doc.setFont(seg.sym ? 'symbol' : 'helvetica', seg.sym ? 'normal' : bold ? 'bold' : 'normal');
    doc.setFontSize(fs);
    doc.text(seg.text, cursor, y + dy);
    const w = segWidth(doc, seg, fontSizePt, bold);
    if (seg.overbar) {
      doc.setDrawColor(...color);
      doc.setLineWidth(Math.max(0.14, fs * 0.02));
      const barY = y + dy - fs * 0.21;
      doc.line(cursor + 0.1, barY, cursor + Math.max(0.6, w - 0.1), barY);
    }
    cursor += w + (seg.overbar && segs[i + 1]?.script === 'sup' ? 0.55 : 0);
  }
}

const fmt = (v: number, d = 3) => {
  if (!Number.isFinite(v)) return '-';
  if (v === 0) return '0';
  const a = Math.abs(v);
  if (a >= 1e7 || a < 1e-4) return v.toExponential(3);
  return v.toLocaleString('en-IN', { maximumFractionDigits: d });
};

export function buildReport(input: ReportInput): jsPDF {
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const W = 210;
  const M = 14;
  const CONTENT_W = W - M * 2; // 182 mm
  const PAGE_TOP = 28;
  const PAGE_BOTTOM = 276;
  const generatedAt = new Date().toLocaleString('en-GB');
  const ropt = { ...DEFAULT_REPORT_OPTIONS, ...input.project.reportOptions };
  let secNo = 0;
  const sec = (title: string) => `${++secNo}. ${title}`;
  let y = PAGE_TOP;

  const ensureSpace = (neededMm: number) => {
    if (y + neededMm > PAGE_BOTTOM) {
      doc.addPage();
      y = PAGE_TOP;
    }
  };

  const h2 = (text: string) => {
    ensureSpace(28);
    drawRichLine(doc, parseRichText(text.toUpperCase()), M, y, 9.5, true, TEAL);
    doc.setDrawColor(...TEAL);
    doc.setLineWidth(0.3);
    doc.line(M, y + 1.4, W - M, y + 1.4);
    y += 5.5;
  };

  const para = (text: string, size = 7.4) => {
    const wrapped = wrapRichText(doc, text, CONTENT_W, size, false);
    const lineH = size * 0.46;
    for (const line of wrapped) {
      ensureSpace(lineH + 1);
      drawRichLine(doc, line, M, y, size, false, INK);
      y += lineH;
    }
    y += 1.6;
  };

  const table = (head: string[][], body: (string | number)[][], widths: number[]) => {
    ensureSpace(16);
    const bodyRich = new Map<unknown, { lines: RichSeg[][]; fs: number; bold: boolean; color: [number, number, number]; align: 'left' | 'right' }>();
    const pad = 1.2;

    autoTable(doc, {
      startY: y,
      head,
      body: body.map((r) => r.map((c) => (typeof c === 'number' ? String(c) : c))),
      theme: 'plain',
      rowPageBreak: 'avoid',
      styles: {
        fontSize: 7.2,
        cellPadding: pad,
        textColor: INK,
        lineColor: [220, 227, 236],
        lineWidth: 0.1,
        overflow: 'linebreak',
      },
      headStyles: { fillColor: LIGHT, textColor: NAVY, fontStyle: 'bold', fontSize: 7.1 },
      columnStyles: Object.fromEntries(widths.map((w, i) => [i, { cellWidth: w }])),
      margin: { top: PAGE_TOP, bottom: 18, left: M, right: M },
      didParseCell: (data) => {
        const raw = typeof data.cell.raw === 'string' ? data.cell.raw : String(data.cell.raw ?? '');
        const colW = widths[data.column.index] ?? CONTENT_W / widths.length;
        const fs = data.section === 'head' ? 7.1 : 7.2;
        const bold = data.section === 'head';
        const availW = Math.max(6, colW - pad * 2);
        const lines = wrapRichText(doc, raw, availW, fs, bold);
        const lineH = fs * 0.45;
        let color: [number, number, number] = data.section === 'head' ? NAVY : INK;
        if (data.section === 'body' && raw === 'PASS') color = PASS_RGB;
        else if (data.section === 'body' && raw === 'FAIL') color = FAIL_RGB;
        const align: 'left' | 'right' = data.cell.styles.halign === 'right' ? 'right' : 'left';
        bodyRich.set(data.cell, { lines, fs, bold, color, align });
        data.cell.text = lines.map(() => ' ');
        data.cell.styles.minCellHeight = Math.max(data.cell.styles.minCellHeight || 0, lines.length * lineH + pad * 2 + 0.4);
      },
      willDrawCell: (data) => {
        data.cell.text = [];
      },
      didDrawCell: (data) => {
        const info = bodyRich.get(data.cell);
        if (!info) return;
        const lineH = info.fs * 0.45;
        const tx = info.align === 'right' ? data.cell.x + data.cell.width - pad : data.cell.x + pad;
        let ty = data.cell.y + pad + info.fs * 0.34;
        for (const line of info.lines) {
          drawRichLine(doc, line, tx, ty, info.fs, info.bold || info.color === PASS_RGB || info.color === FAIL_RGB, info.color, info.align);
          ty += lineH;
        }
      },
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    y = (doc as any).lastAutoTable.finalY + 4.5;
  };

  // ---------------------------------------------------------------- project summary & governing UC
  doc.setTextColor(...NAVY);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14.5);
  doc.text('Cross-Section Analysis Report', M, y + 1.5);
  y += 8.5;

  const lc = input.loadCase;
  const refMat = input.project.materials.find((m) => m.id === input.project.referenceMaterialId) ?? input.project.materials[0];
  const modelMat = resolveModelMaterial(input.project);
  const meshTypeLabel = (input.project.mesh.elementType ?? 'tri') === 'quad' ? 'Quad-Dominant (Q4)' : 'Triangular (T3)';
  const preSummary = input.stress ? stressComponentSummary(input.stress, input.project.designLimits, modelMat.fy) : null;
  const preGov = preSummary?.reduce((best, cur) => (cur.uc > best.uc ? cur : best), preSummary[0]) ?? null;
  const preAllPass = preSummary ? preSummary.every((r) => r.pass) : true;

  table(
    [['Project', 'Section Designation', 'Engineer', 'Units']],
    [[input.project.name || '-', input.project.designation || '-', input.project.engineer || '-', input.units]],
    [52, 48, 46, 36],
  );
  table(
    [['Composite Mode', 'Governing Material Basis', 'Mesh Type', 'Target Size / Boundary Refine']],
    [[
      input.project.composite ? 'Enabled (Transformed)' : 'Disabled (Single Material)',
      `${modelMat.governingMat.name} (f_{y} = ${fmt(modelMat.fy, 0)} MPa)`,
      meshTypeLabel,
      `${fmt(input.project.mesh.targetSize, 2)} mm / ${input.project.mesh.boundaryRefine ? 'On' : 'Off'}`,
    ]],
    [40, 62, 36, 44],
  );
  if (preGov) {
    const govStressShown = Math.abs(preGov.govAbs - preGov.absMax) > 0.05 ? `${fmt(preGov.govAbs, 2)} (peak ${fmt(preGov.absMax, 2)})` : fmt(preGov.absMax, 2);
    table(
      [['Stress Check Summary', 'Governing Criterion', 'Stress vs Allowable', 'Governing UC']],
      [[
        preAllPass ? 'PASS' : 'FAIL',
        formatStressRich(preGov.label),
        `${govStressShown} / ${fmt(preGov.allowable, 1)} MPa (${formatStressRich(preGov.basis)})`,
        `${preGov.uc.toFixed(2)}`,
      ]],
      [34, 54, 70, 24],
    );
  }
  if (input.project.notes?.trim()) para(`Notes: ${input.project.notes.trim()}`);

  if (ropt.includeInputs) {
  // ---------------------------------------------------------------- section 1
  h2(sec('Input Components, Materials & Load Cases'));
  table(
    [['Component', 'Group', 'Material', 'Definition / Inputs', 'Position / Rot', 'Net Area (mm^{2})']],
    input.components.map((c) => [
      c.name,
      c.group || '-',
      c.material,
      c.sourceDesc || '-',
      c.position || '-',
      fmt(c.area, 2),
    ]),
    [30, 20, 30, 52, 28, 22],
  );
  const usedMatIds = new Set([input.project.referenceMaterialId, ...input.project.components.map((c) => c.materialId)]);
  const mats = input.project.materials.filter((m) => usedMatIds.has(m.id));
  if (mats.length) {
    table(
      [['Material', 'E (MPa)', 'ν', 'G (MPa)', 'f_{y} (MPa)', 'f_{u} (MPa)', 'ρ (kg/m^{3})']],
      mats.map((m) => [m.name, fmt(m.E, 0), fmt(m.nu, 2), fmt(m.G, 0), fmt(m.fy, 0), fmt(m.fu, 0), fmt(m.density, 0)]),
      [50, 22, 16, 22, 22, 22, 28],
    );
  }
  table(
    [['Load Case', 'Active', 'N (kN)', 'M_{x} (kNm)', 'M_{y} (kNm)', 'V_{x} (kN)', 'V_{y} (kN)', 'T (kNm)']],
    input.project.loadCases.map((l) => [
      l.name,
      l.id === lc.id ? 'YES' : '-',
      String(l.N),
      String(l.Mx),
      String(l.My),
      String(l.Vx),
      String(l.Vy),
      String(l.T),
    ]),
    [48, 14, 20, 20, 20, 20, 20, 20],
  );
  }

  if (ropt.includeGeometryDrawing) {
  // ---------------------------------------------------------------- section 2: geometry
  h2(sec('Cross-Section Geometry'));
  const drawW = 92;
  const drawH = 66;
  ensureSpace(drawH + 6);
  const boxX = M;
  const boxY = y;
  doc.setDrawColor(220, 227, 236);
  doc.setLineWidth(0.2);
  doc.rect(boxX, boxY, drawW, drawH);
  const bb = bboxOf(input.geometry);
  const padL = 8;
  const padT = 8;
  const padR = 16;
  const padB = 14;
  const availW = drawW - padL - padR;
  const availH = drawH - padT - padB;
  const s = Math.min(availW / Math.max(bb.w, 1e-6), availH / Math.max(bb.h, 1e-6));
  const ox = boxX + padL + availW / 2 - ((bb.xmin + bb.xmax) / 2) * s;
  const oy = boxY + padT + availH / 2 + ((bb.ymin + bb.ymax) / 2) * s;
  input.components.forEach((c) => {
    const rgb = hexToRgb(c.color);
    doc.setFillColor(Math.min(255, rgb[0] + 90), Math.min(255, rgb[1] + 90), Math.min(255, rgb[2] + 90));
    doc.setDrawColor(...rgb);
    doc.setLineWidth(0.35);
    for (const reg of c.geometry) {
      const outer = reg[0];
      const pts = outer.map((p) => [ox + p.x * s, oy - p.y * s] as [number, number]);
      doc.lines(
        pts.slice(1).map((p, i) => [p[0] - pts[i][0], p[1] - pts[i][1]]),
        pts[0][0],
        pts[0][1],
        [1, 1],
        'FD',
        true,
      );
      for (let h = 1; h < reg.length; h++) {
        const hp = reg[h].map((p) => [ox + p.x * s, oy - p.y * s] as [number, number]);
        doc.setFillColor(255, 255, 255);
        doc.lines(
          hp.slice(1).map((p, i) => [p[0] - hp[i][0], p[1] - hp[i][1]]),
          hp[0][0],
          hp[0][1],
          [1, 1],
          'FD',
          true,
        );
        doc.setFillColor(Math.min(255, rgb[0] + 90), Math.min(255, rgb[1] + 90), Math.min(255, rgb[2] + 90));
      }
    }
  });

  // Aligned exterior dimension lines with witness extensions & arrowheads (clear of geometry)
  const leftX = ox + bb.xmin * s;
  const rightX = ox + bb.xmax * s;
  const topY = oy - bb.ymax * s;
  const botY = oy - bb.ymin * s;
  const dimY = botY + 5.5;
  const dimX = rightX + 5.5;
  const pdfArrow = (ax: number, ay: number, dirX: number, dirY: number) => {
    const ah = 1.4;
    const aw = 0.55;
    doc.triangle(
      ax,
      ay,
      ax - dirX * ah + dirY * aw,
      ay - dirY * ah - dirX * aw,
      ax - dirX * ah - dirY * aw,
      ay - dirY * ah + dirX * aw,
      'F',
    );
  };
  doc.setDrawColor(110, 125, 145);
  doc.setLineWidth(0.14);
  doc.line(leftX, botY + 1.2, leftX, dimY + 1.5);
  doc.line(rightX, botY + 1.2, rightX, dimY + 1.5);
  doc.line(rightX + 1.2, topY, dimX + 1.5, topY);
  doc.line(rightX + 1.2, botY, dimX + 1.5, botY);

  doc.setDrawColor(...NAVY);
  doc.setFillColor(...NAVY);
  doc.setLineWidth(0.22);
  doc.line(leftX, dimY, rightX, dimY);
  if (rightX - leftX > 4) {
    pdfArrow(leftX, dimY, -1, 0);
    pdfArrow(rightX, dimY, 1, 0);
  }
  doc.line(dimX, topY, dimX, botY);
  if (botY - topY > 4) {
    pdfArrow(dimX, topY, 0, -1);
    pdfArrow(dimX, botY, 0, 1);
  }

  doc.setFontSize(6.2);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(...NAVY);
  doc.text(`W = ${fmt(bb.w, 1)} mm`, (leftX + rightX) / 2, dimY + 3.4, { align: 'center' });
  doc.text(`H = ${fmt(bb.h, 1)} mm`, dimX + 3.6, (topY + botY) / 2, { align: 'center', angle: 90 });
  doc.setFont('helvetica', 'normal');

  const gx = ox + input.props.cx * s;
  const gy = oy - input.props.cy * s;
  doc.setDrawColor(180, 83, 9);
  doc.setLineWidth(0.35);
  doc.line(gx - 2, gy, gx + 2, gy);
  doc.line(gx, gy - 2, gx, gy + 2);
  if (input.torsion) {
    const sx = ox + (input.props.cx + input.torsion.shearCentre.x) * s;
    const sy = oy - (input.props.cy + input.torsion.shearCentre.y) * s;
    doc.setFillColor(123, 63, 160);
    doc.circle(sx, sy, 1.1, 'F');
  }
  doc.setFontSize(5.3);
  doc.setTextColor(120, 130, 145);
  doc.text(input.torsion ? '+ C: Centroid   o S: Shear Centre' : '+ C: Centroid', boxX + 2, boxY + 3.6);

  // Component list beside drawing — wrap long labels cleanly and advance y without clipping
  const listX = boxX + drawW + 6;
  const listW = W - M - listX;
  let ly = boxY + 4;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.2);
  doc.setTextColor(...NAVY);
  doc.text('Components', listX, ly);
  ly += 4.2;
  input.components.forEach((c) => {
    const nameLines = wrapRichText(doc, c.name, listW - 5, 6.8, true);
    const subLines = wrapRichText(doc, `${c.material} · A = ${fmt(c.area, 0)} mm^{2}`, listW - 5, 6.4, false);
    const blockH = nameLines.length * 3 + subLines.length * 2.8 + 1.8;
    if (ly + blockH > PAGE_BOTTOM) {
      doc.addPage();
      ly = PAGE_TOP;
    }
    const rgb = hexToRgb(c.color);
    doc.setFillColor(...rgb);
    doc.rect(listX, ly - 2, 2.4, 2.4, 'F');
    for (const ln of nameLines) {
      drawRichLine(doc, ln, listX + 4, ly, 6.8, true, INK);
      ly += 3;
    }
    for (const ln of subLines) {
      drawRichLine(doc, ln, listX + 4, ly, 6.4, false, [90, 110, 125]);
      ly += 2.8;
    }
    ly += 1.8;
  });
  y = Math.max(boxY + drawH, ly) + 5;
  }

  // ---------------------------------------------------------------- section 3: properties
  const p = input.props;
  if (ropt.includeGeometricProps) {
  h2(sec('Geometric Properties'));
  table(
    [['Property', 'Value', 'Property', 'Value']],
    [
      ['Area A', `${fmt(p.area)} mm^{2}`, 'Perimeter P', `${fmt(p.perimeter)} mm`],
      ['Centroid x̄', `${fmt(p.cx)} mm`, 'Centroid ȳ', `${fmt(p.cy)} mm`],
      ['I_{xx} (centroidal)', `${fmt(p.Ix)} mm^{4}`, 'I_{yy} (centroidal)', `${fmt(p.Iy)} mm^{4}`],
      ['I_{xy} (centroidal)', `${fmt(p.Ixy)} mm^{4}`, 'Polar J_{p} = I_{xx} + I_{yy}', `${fmt(p.Jp)} mm^{4}`],
      ['Radius of gyration r_{x}', `${fmt(p.rx)} mm`, 'Radius of gyration r_{y}', `${fmt(p.ry)} mm`],
      ['Elastic modulus S_{x} (top)', `${fmt(p.SxTop)} mm^{3}`, 'Elastic modulus S_{x} (bot)', `${fmt(p.SxBot)} mm^{3}`],
      ['Elastic modulus S_{y} (left)', `${fmt(p.SyLeft)} mm^{3}`, 'Elastic modulus S_{y} (right)', `${fmt(p.SyRight)} mm^{3}`],
      ['Plastic modulus Z_{x}', `${fmt(p.Zx)} mm^{3}`, 'Plastic modulus Z_{y}', `${fmt(p.Zy)} mm^{3}`],
      ['Plastic neutral axis x', `${fmt(p.pnaX)} mm`, 'Plastic neutral axis y', `${fmt(p.pnaY)} mm`],
      ['Extreme fibre y (top / bot)', `${fmt(p.yTop)} / ${fmt(p.yBot)} mm`, 'Extreme fibre x (L / R)', `${fmt(p.xLeft)} / ${fmt(p.xRight)} mm`],
      ['Bounding box width W', `${fmt(p.bbox.w)} mm`, 'Bounding box height H', `${fmt(p.bbox.h)} mm`],
    ],
    [52, 40, 52, 38],
  );
  }

  if (ropt.includePrincipalProps) {
  h2(sec('Principal Properties'));
  table(
    [['Property', 'Value', 'Property', 'Value']],
    [
      ['Principal moment I_{1} (major)', `${fmt(p.I1)} mm^{4}`, 'Principal moment I_{2} (minor)', `${fmt(p.I2)} mm^{4}`],
      ['Principal axis angle α', `${((p.alpha * 180) / Math.PI).toFixed(3)}°`, 'Radius r_{1} / r_{2}', `${fmt(p.r1)} / ${fmt(p.r2)} mm`],
      ['Principal modulus S_{1}', `${fmt(p.S1)} mm^{3}`, 'Principal modulus S_{2}', `${fmt(p.S2)} mm^{3}`],
    ],
    [52, 40, 52, 38],
  );
  }

  // ---------------------------------------------------------------- section 5: composite
  if (ropt.includeCompositeProps && input.composite && input.composite.multiMaterial) {
    h2(sec('Composite / Transformed Properties'));
    const comp = input.composite;
    table(
      [['Property', 'Value', 'Property', 'Value']],
      [
        ['Geometric area A', `${fmt(comp.areaGeometric)} mm^{2}`, 'Transformed area A^{*}', `${fmt(comp.areaTransformed)} mm^{2}`],
        ['Transformed centroid (x̄^{*}, ȳ^{*})', `(${fmt(comp.cx, 3)}, ${fmt(comp.cy, 3)}) mm`, 'Reference E_{ref}', refMat ? `${fmt(refMat.E, 0)} MPa` : '-'],
        ['Transformed I_{xx}^{*}', `${fmt(comp.Ix)} mm^{4}`, 'Transformed I_{yy}^{*}', `${fmt(comp.Iy)} mm^{4}`],
        ['Transformed I_{xy}^{*}', `${fmt(comp.Ixy)} mm^{4}`, 'Parts count', String(comp.parts.length)],
      ],
      [54, 38, 52, 38],
    );
    table(
      [['Part', 'Material', 'E (MPa)', 'Ratio n', 'Area (mm^{2})', 'Area^{*} (mm^{2})', 'c_{x} (mm)', 'c_{y} (mm)']],
      comp.parts.map((pt) => [pt.name, pt.materialName, fmt(pt.E, 0), fmt(pt.n, 3), fmt(pt.area, 1), fmt(pt.areaTransformed, 1), fmt(pt.cx, 2), fmt(pt.cy, 2)]),
      [28, 32, 20, 22, 22, 22, 18, 18],
    );
  }

  // ---------------------------------------------------------------- section 6: torsion
  if (ropt.includeTorsionShear && input.torsion) {
    h2(sec('Torsion, Warping & Shear'));
    const t = input.torsion;
    table(
      [['Property', 'Value', 'Method']],
      [
        ['Saint-Venant torsion constant J', `${fmt(t.J)} mm^{4}`, 'Finite element warping function'],
        ['Polar second moment (I_{xx} + I_{yy})', `${fmt(t.Jpolar)} mm^{4}`, `Ratio J / J_{p} = ${fmt(t.J / (t.Jpolar || 1), 4)}`],
        ['Warping constant C_{w}', `${fmt(t.Cw)} mm^{6}`, '∫w^{2} dA about the shear centre'],
        ['Shear centre (rel. to centroid)', `(${fmt(t.shearCentre.x, 2)}, ${fmt(t.shearCentre.y, 2)}) mm`, 'Sectorial orthogonality condition'],
        ['Shear centre (absolute)', `(${fmt(p.cx + t.shearCentre.x, 2)}, ${fmt(p.cy + t.shearCentre.y, 2)}) mm`, 'Global model coordinates'],
        ...(input.shear
          ? [
              ['Shear area A_{sx}', `${fmt(input.shear.Asx)} mm^{2}`, 'Strip / Jourawski energy integration'],
              ['Shear area A_{sy}', `${fmt(input.shear.Asy)} mm^{2}`, 'Strip / Jourawski energy integration'],
            ]
          : []),
      ],
      [60, 62, 60],
    );
  }

  // ---------------------------------------------------------------- section 7: stress
  if (input.stress && (ropt.includeStressSummary || ropt.includeInducedForces || ropt.includeStepwiseCalcs || ropt.includeStressPlots)) {
    h2(sec('Cross-Sectional Stress Analysis & Induced Forces'));
    const st = input.stress;
    const summary = stressComponentSummary(st, input.project.designLimits, modelMat.fy);
    const governing = summary.reduce((best, cur) => (cur.uc > best.uc ? cur : best), summary[0]);
    const allPass = summary.every((row) => row.pass);

    if (ropt.includeStressSummary) {
    // Highlighted Stress Check Results Summary Banner (auto-wrapped so text never overflows)
    const bannerHead = `STRESS CHECK SUMMARY — ${allPass ? 'PASS (All Components ≤ 1.00)' : 'FAIL (One or More Components > 1.00)'}`;
    const govStr = Math.abs(governing.govAbs - governing.absMax) > 0.05 ? `${fmt(governing.govAbs, 2)} MPa (global peak ${fmt(governing.absMax, 2)} MPa)` : `${fmt(governing.absMax, 2)} MPa`;
    const bannerLine1 = wrapRichText(doc, formatStressRich(bannerHead), CONTENT_W - 6, 8.0, true);
    const bannerLine2 = wrapRichText(
      doc,
      formatStressRich(`Governing Criterion: ${governing.label}  |  Governing Stress = ${govStr} vs Allowable = ${fmt(governing.allowable, 1)} MPa`),
      CONTENT_W - 6,
      7.1,
      false,
    );
    const bannerLine3 = wrapRichText(
      doc,
      formatStressRich(`Material Basis: ${modelMat.label} (${governing.basis})  |  Governing UC = ${governing.uc.toFixed(2)}`),
      CONTENT_W - 6,
      7.1,
      true,
    );
    const bannerH = 4 + bannerLine1.length * 3.6 + bannerLine2.length * 3.3 + bannerLine3.length * 3.3 + 1.5;
    ensureSpace(bannerH + 4);
    doc.setDrawColor(...(allPass ? PASS_RGB : FAIL_RGB));
    doc.setFillColor(allPass ? 240 : 254, allPass ? 253 : 242, allPass ? 244 : 242);
    doc.setLineWidth(0.35);
    doc.rect(M, y, CONTENT_W, bannerH, 'FD');
    let by = y + 4.4;
    for (const ln of bannerLine1) {
      drawRichLine(doc, ln, M + 3, by, 8.0, true, allPass ? PASS_RGB : FAIL_RGB);
      by += 3.6;
    }
    for (const ln of bannerLine2) {
      drawRichLine(doc, ln, M + 3, by, 7.1, false, INK);
      by += 3.3;
    }
    for (const ln of bannerLine3) {
      drawRichLine(doc, ln, M + 3, by, 7.1, true, NAVY);
      by += 3.3;
    }
    y += bannerH + 3.5;

    table(
      [['Active Load Case', 'N (kN)', 'M_{x} (kNm)', 'M_{y} (kNm)', 'V_{x} (kN)', 'V_{y} (kN)', 'T (kNm)']],
      [[lc.name, String(lc.N), String(lc.Mx), String(lc.My), String(lc.Vx), String(lc.Vy), String(lc.T)]],
      [44, 23, 23, 23, 23, 23, 23],
    );
    table(
      [['Individual Stress Component', 'Min (MPa)', 'Max (MPa)', 'Peak |·|', 'Allow (MPa)', 'UC', 'Check']],
      summary.map((row) => [
        formatStressRich(
          Math.abs(row.govAbs - row.absMax) > 0.05
            ? `${row.label} (${row.basis} @ ${fmt(row.govAbs, 1)} MPa)`
            : `${row.label} (${row.basis})`,
        ),
        fmt(row.min, 2),
        fmt(row.max, 2),
        fmt(row.absMax, 2),
        fmt(row.allowable, 1),
        row.uc.toFixed(2),
        row.pass ? 'PASS' : 'FAIL',
      ]),
      [64, 21, 21, 22, 22, 16, 16],
    );
    }

    const r = st.resultants;
    if (ropt.includeInducedForces) {
    table(
      [['Induced Forces & Equilibrium Check', 'Value', 'Reference / Lever Arm']],
      [
        ['Direct Axial Force N', `${fmt(r.axialForce, 3)} kN`, `N / A = ${fmt(st.axial, 3)} MPa`],
        ['Induced Bending X (M_{x}): T_{bx} / C_{bx}', `+${fmt(r.bendXTensionForce, 3)} / ${fmt(r.bendXCompressionForce, 3)} kN`, `z_{x} = ${fmt(r.bendXLeverArm, 2)} mm`],
        ['Induced Bending Y (M_{y}): T_{by} / C_{by}', `+${fmt(r.bendYTensionForce, 3)} / ${fmt(r.bendYCompressionForce, 3)} kN`, `z_{y} = ${fmt(r.bendYLeverArm, 2)} mm`],
        ['Net Tension Force T (σ_{eff} ≥ 0)', `+${fmt(r.netTensionForce, 3)} kN`, `Area A_{t} = ${fmt(r.netTensionArea, 1)} mm^{2}`],
        ['Net Compression Force C (σ_{eff} ≤ 0)', `${fmt(r.netCompressionForce, 3)} kN`, `Area A_{c} = ${fmt(r.netCompressionArea, 1)} mm^{2}`],
        ['Force Equilibrium (T + C)', `${fmt(r.netForceSum, 3)} kN`, `Applied N = ${fmt(lc.N, 3)} kN`],
        ['Internal Lever Arm z & Moment Couple', `${fmt(r.leverArm, 2)} mm`, `T_{b}·z = ${fmt(r.bendCouple, 3)} kNm`],
        ['Closed-Form σ_{max} / σ_{min} Check', `${fmt(st.analytic.sigmaMax, 3)} / ${fmt(st.analytic.sigmaMin, 3)} MPa`, 'Unsymmetric bending relation'],
      ],
      [74, 54, 54],
    );
    }

    if (ropt.includeStepwiseCalcs) {

    const isComp = Boolean(input.composite?.multiMaterial && input.project.composite);
    const aRef = isComp && input.composite ? input.composite.areaTransformed : p.area;
    const cxRef = isComp && input.composite ? input.composite.cx : p.cx;
    const cyRef = isComp && input.composite ? input.composite.cy : p.cy;
    const ixRef = isComp && input.composite ? input.composite.Ix : p.Ix;
    const iyRef = isComp && input.composite ? input.composite.Iy : p.Iy;
    const ixyRef = isComp && input.composite ? input.composite.Ixy : p.Ixy;
    const det = ixRef * iyRef - ixyRef * ixyRef;
    const bxStats = stressFieldStats(st.sigmaBendX);
    const byStats = stressFieldStats(st.sigmaBendY);
    const vxStats = stressFieldStats(st.tauVx);
    const vyStats = stressFieldStats(st.tauVy);
    const vStats = stressFieldStats(st.tauShear);
    const tStats = stressFieldStats(st.tauTorsion);
    const Jval = input.torsion?.J ?? 0;
    const gTheta = Jval > 1e-12 ? (lc.T * 1e6) / Jval : 0;

    table(
      [['Step', 'Formula & Numerical Substitution', 'Result']],
      [
        [
          '1. Reference Section Constants',
          `${isComp ? `Composite Transformed (${refMat?.name ?? 'Ref'} basis)` : 'Homogeneous Geometric'}: x̄ = ${fmt(cxRef, 2)} mm, ȳ = ${fmt(cyRef, 2)} mm, I_{xx} = ${fmt(ixRef, 0)} mm^{4}, I_{yy} = ${fmt(iyRef, 0)} mm^{4}, I_{xy} = ${fmt(ixyRef, 0)} mm^{4}, Δ = I_{xx}·I_{yy} − I_{xy}^{2} = ${fmt(det)} mm^{8}`,
          `A = ${fmt(aRef, 1)} mm^{2}`,
        ],
        [
          '2. Direct Axial Stress (σ_{a})',
          `σ_{a} = (N · 10^{3}) / A = (${fmt(lc.N, 3)} × 10^{3}) / ${fmt(aRef, 1)}${isComp ? ' (scaled by n = E / E_{ref} per component)' : ''}`,
          `${fmt(st.axial, 3)} MPa`,
        ],
        [
          '3. Unsymmetric Bending (σ_{bx}, σ_{by})',
          `[I_{xx} I_{xy}; I_{xy} I_{yy}]·[b; a] = [M_{x}; M_{y}] with M_{x} = ${fmt(lc.Mx * 1e6, 0)} N·mm, M_{y} = ${fmt(lc.My * 1e6, 0)} N·mm → b = ${st.b.toExponential(3)} MPa/mm, a = ${st.a.toExponential(3)} MPa/mm; σ_{bx}(y) = b·y, σ_{by}(x) = a·x`,
          `σ_{bx}: ${fmt(bxStats.min, 2)}..${fmt(bxStats.max, 2)} MPa\nσ_{by}: ${fmt(byStats.min, 2)}..${fmt(byStats.max, 2)} MPa`,
        ],
        [
          '4. Effective Axial Stress (σ_{eff})',
          `σ_{eff}(x,y) = σ_{a} + σ_{bx} + σ_{by}; Peak tension at (${fmt(st.extremes.sigmaMaxAt.x, 1)}, ${fmt(st.extremes.sigmaMaxAt.y, 1)}) mm, Peak comp at (${fmt(st.extremes.sigmaMinAt.x, 1)}, ${fmt(st.extremes.sigmaMinAt.y, 1)}) mm; T + C = ${fmt(r.netForceSum, 2)} kN (N = ${fmt(lc.N, 2)} kN)`,
          `Min ${fmt(st.extremes.sigmaMin, 2)} MPa\nMax ${fmt(st.extremes.sigmaMax, 2)} MPa`,
        ],
        [
          '5. Transverse Jourawski Shear',
          `V_{x} = ${fmt(lc.Vx, 2)} kN, V_{y} = ${fmt(lc.Vy, 2)} kN; Shear areas A_{sx} = ${fmt(input.shear?.Asx ?? 0, 1)} mm^{2}, A_{sy} = ${fmt(input.shear?.Asy ?? 0, 1)} mm^{2}; τ_{v} = √(τ_{vx}^{2} + τ_{vy}^{2})`,
          `Peak τ_{v} = ${fmt(vStats.max, 2)} MPa\n(|τ_{vx}| ${fmt(vxStats.absMax, 2)}, |τ_{vy}| ${fmt(vyStats.absMax, 2)})`,
        ],
        [
          '6. FE Torsional Shear (τ_{T})',
          `Saint-Venant FE warping J = ${fmt(Jval, 1)} mm^{4}, T = ${fmt(lc.T, 3)} kNm → Twist rate Gθ = T/J = ${gTheta.toExponential(3)} N/mm^{3}; τ_{T} = |Gθ|·|∇w + r_{⊥}|`,
          `Peak τ_{T} = ${fmt(tStats.max, 2)} MPa`,
        ],
        [
          '7. Effective Shear, von Mises & UC',
          `τ_{eff} = √(τ_{vx}^{2} + τ_{vy}^{2} + τ_{T}^{2}) max at (${fmt(st.extremes.tauMaxAt.x, 1)}, ${fmt(st.extremes.tauMaxAt.y, 1)}) mm; σ_{vM} = √(σ_{eff}^{2} + 3·τ_{eff}^{2}) max at (${fmt(st.extremes.vmMaxAt.x, 1)}, ${fmt(st.extremes.vmMaxAt.y, 1)}) mm; Basis: ${formatStressRich(modelMat.label)}`,
          `Max τ_{eff} = ${fmt(st.extremes.tauMax, 2)} MPa\nMax σ_{vM} = ${fmt(st.extremes.vmMax, 2)} MPa\nGov ${formatStressRich(governing.shortLabel)}: UC ${governing.uc.toFixed(2)} (${governing.pass ? 'PASS' : 'FAIL'})`,
        ],
      ],
      [46, 94, 42],
    );
    }

    if (ropt.includeStressPlots && input.mesh && (input.mesh.tris.length || input.mesh.quads.length)) {
      const unitScale = input.units === 'cm' ? 0.1 : input.units === 'm' ? 0.001 : input.units === 'in' ? 1 / 25.4 : 1;
      y = drawPdfAllStressPlots(
        doc,
        M,
        y,
        input.mesh,
        input.geometry,
        st,
        summary,
        ropt,
        unitScale,
        () => {
          doc.addPage();
          return PAGE_TOP;
        },
      );
    }
  }

  // ---------------------------------------------------------------- section 8: mesh
  if (ropt.includeMeshQuality && input.meshStats) {
    h2(sec('Finite Element Mesh Quality'));
    const m = input.meshStats;
    table(
      [['Quantity', 'Value', 'Quantity', 'Value']],
      [
        ['Element type', input.mesh?.elementType === 'quad' ? 'Quad-dominant (Q4)' : 'Triangular (T3)', 'Nodes', m.nodeCount],
        ['Total elements', m.elementCount, 'Tri / Quad elements', `${m.triCount} tri / ${m.quadCount} quad`],
        ['Mesh area', `${fmt(m.totalArea)} mm^{2}`, 'Section area', `${fmt(m.sectionArea)} mm^{2}`],
        ['Area error', `${(m.areaError * 100).toFixed(4)} %`, 'Minimum element angle', `${m.minAngle.toFixed(1)}°`],
        ['Elements below 15°', m.badElements, 'Mean aspect / max edge', `${m.meanAspect.toFixed(2)} / ${fmt(m.maxEdge, 2)} mm`],
      ],
      [48, 44, 48, 42],
    );
  }

  // ---------------------------------------------------------------- section 9: methodology
  if (ropt.includeMethodology) {
  h2(sec('Methodology, Symbols & Assumptions'));
  para(
    'Geometric properties are evaluated in closed form by Green\'s theorem around every ring of the section, so holes and overlapping components are handled exactly without double-counting. ' +
      'Plastic modulus Z is integrated on equal-area halves found by bisection. ' +
      'Principal axes use I_{1,2} = (I_{xx} + I_{yy})/2 ± √(((I_{xx} − I_{yy})/2)^{2} + I_{xy}^{2}) and α = (1/2)·atan2(−2I_{xy}, I_{xx} − I_{yy}).',
  );
  if (input.torsion) {
    para(
      'Torsion constant J, warping constant C_{w}, and shear centre come from a finite element solution of the Saint-Venant warping problem: ∇^{2}w = 0 with ∂w/∂n = y·n_{x} − x·n_{y}, then J = ∫(x^{2} + y^{2} + x·w_{y} − y·w_{x}) dA and C_{w} = ∫w^{2} dA about the shear centre.',
    );
  }
  if (input.stress) {
    para(
      'Normal stresses use the unsymmetric bending relation σ = N/A + a·x + b·y where [I_{xx} I_{xy}; I_{xy} I_{yy}]·[b; a] = [M_{x}; M_{y}]. ' +
        'Transverse shear uses the Jourawski strip method, torsional shear uses FE warping gradients, and von Mises stress is σ_{vM} = √(σ_{eff}^{2} + 3·τ_{eff}^{2}).',
    );
  }
  if (input.composite && input.composite.multiMaterial) {
    para(
      `For multi-material composite sections, each part is scaled by its modular ratio n = E / E_{ref} relative to ${refMat?.name ?? 'the reference material'} and combined using the parallel-axis theorem; allowable checks evaluate each node against its assigned material yield strength f_{y}.`,
    );
  }
  }

  if (ropt.includeWarnings) {
  h2(sec('Warnings & Limitations'));
  const warns = input.warnings.length ? input.warnings : ['No warnings were raised for this model.'];
  warns.forEach((w) => para(`• ${w}`, 7.2));
  }

  // ---------------------------------------------------------------- consistent header & footer on EVERY page
  const pages = doc.getNumberOfPages();
  const desigHeader = input.project.designation || 'SECTION';
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i);
    // Consistent page header banner
    doc.setFillColor(...NAVY);
    doc.rect(0, 0, W, 20, 'F');
    doc.setFillColor(...TEAL);
    doc.rect(0, 20, W, 1.5, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12.5);
    doc.text('Structwise Lab', M, 8.8);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.2);
    doc.text('Section Builder — Cross-Section Analysis Report', M, 14.3);
    doc.setFontSize(7.8);
    doc.text(i === 1 ? desigHeader : `${desigHeader} (continued)`, W - M, 8.8, { align: 'right' });
    doc.text(generatedAt, W - M, 14.3, { align: 'right' });

    // Consistent page footer
    doc.setDrawColor(220, 227, 236);
    doc.setLineWidth(0.2);
    doc.line(M, 283, W - M, 283);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.5);
    doc.setTextColor(120, 135, 150);
    doc.text('Structwise Lab · Section Builder', M, 287);
    doc.text(`Page ${i} of ${pages}`, W - M, 287, { align: 'right' });
  }
  return doc;
}

function drawPdfAllStressPlots(
  doc: jsPDF,
  marginX: number,
  startY: number,
  mesh: Mesh,
  geometry: PolySet,
  stress: StressField,
  summary: ReturnType<typeof stressComponentSummary>,
  ropt: { includeFeMeshPlot: boolean; showMeshOnPlots: boolean; plotColumns: 2 | 3; plotFields: string[] },
  unitScale: number,
  newPage: () => number,
): number {
  const allowed = new Set(ropt.plotFields);
  const cols = ropt.plotColumns === 3 ? 3 : 2;
  const gapX = 4;
  const gapY = 4;
  const boxW = cols === 2 ? 89 : 58;
  const boxH = cols === 2 ? 66 : 48;

  const panels = [
    ...(ropt.includeFeMeshPlot
      ? [{ title: `FE Mesh (${mesh.elementType === 'quad' ? 'Q4' : 'T3'})`, colorbarTitle: 'Mesh', values: null as Float64Array | null, uc: null as number | null, pass: true }]
      : []),
    ...summary
      .filter((row) => allowed.has(row.key))
      .map((row) => ({
        title: row.shortLabel,
        colorbarTitle: row.label.replace(/\s*\([^)]*\)/g, ''),
        values: row.extract(stress),
        uc: row.uc,
        pass: row.pass,
      })),
  ];
  if (!panels.length) return startY;

  const bb = bboxOf(geometry);
  const hasCanvas = typeof document !== 'undefined' && typeof HTMLCanvasElement !== 'undefined';
  let curY = startY;

  for (let idx = 0; idx < panels.length; idx++) {
    const col = idx % cols;
    if (col === 0 && idx > 0) curY += boxH + gapY;
    if (col === 0 && curY + boxH > 274) curY = newPage();

    const panel = panels[idx];
    const bx = marginX + col * (boxW + gapX);
    doc.setDrawColor(215, 222, 232);
    doc.setLineWidth(0.2);
    doc.rect(bx, curY, boxW, boxH);

    let vmin = 0;
    let vmax = 1;
    if (panel.values) {
      const stats = stressFieldStats(panel.values);
      vmin = stats.min;
      vmax = stats.max - stats.min < 1e-9 ? stats.min + 1 : stats.max;
    }

    if (hasCanvas) {
      const cw = cols === 2 ? 960 : 720;
      const ch = cols === 2 ? 710 : 560;
      const cv = renderScientificStressPlotCanvas(mesh, geometry, panel.values, vmin, vmax, {
        width: cw,
        height: ch,
        colorbarTitle: `${panel.colorbarTitle} (MPa)`,
        showMesh: ropt.showMeshOnPlots,
        unitScale,
        title: panel.title,
        ucText: panel.uc !== null ? `UC ${panel.uc.toFixed(2)}` : undefined,
        ucPass: panel.pass,
      });
      if (cv.width > 0 && cv.height > 0) {
        try {
          doc.addImage(cv.toDataURL('image/png'), 'PNG', bx + 0.4, curY + 0.4, boxW - 0.8, boxH - 0.8);
          continue;
        } catch {
          // Fallback to vector renderer in headless test environments
        }
      }
    }

    // Vector fallback (headless Node / PDF tests) with X/Y axes ticks & vertical Jet colorbar
    drawRichLine(doc, parseRichText(formatStressRich(panel.title)), bx + 2, curY + 3.8, cols === 2 ? 7.0 : 6.0, true, NAVY);
    if (panel.uc !== null) {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(cols === 2 ? 7.0 : 6.0);
      doc.setTextColor(...(panel.pass ? PASS_RGB : FAIL_RGB));
      doc.text(`UC ${panel.uc.toFixed(2)}`, bx + boxW - 2, curY + 3.8, { align: 'right' });
    }

    const padL = cols === 2 ? 10 : 7;
    const padT = 6.5;
    const padB = cols === 2 ? 6.5 : 5;
    const barReserve = panel.values ? (cols === 2 ? 25 : 18) : 3;
    const plotW = boxW - padL - barReserve;
    const plotH = boxH - padT - padB;
    const s = Math.min((plotW - 2) / Math.max(bb.w, 1e-6), (plotH - 2) / Math.max(bb.h, 1e-6));
    const ox = bx + padL + plotW / 2 - ((bb.xmin + bb.xmax) / 2) * s;
    const oy = curY + padT + plotH / 2 + ((bb.ymin + bb.ymax) / 2) * s;

    const paintCell = (ids: number[]) => {
      if (panel.values) {
        let sum = 0;
        for (const id of ids) sum += panel.values[id];
        const rgb = jetRgb((sum / ids.length - vmin) / (vmax - vmin));
        doc.setFillColor(...rgb);
        if (ropt.showMeshOnPlots) {
          doc.setDrawColor(35, 45, 55);
          doc.setLineWidth(0.05);
        } else {
          doc.setDrawColor(...rgb);
          doc.setLineWidth(0.04);
        }
      } else {
        doc.setFillColor(235, 244, 247);
        doc.setDrawColor(31, 122, 140);
        doc.setLineWidth(0.08);
      }
      const pts = ids.map((id) => [ox + mesh.nodes[id].x * s, oy - mesh.nodes[id].y * s] as [number, number]);
      doc.lines(
        pts.slice(1).map((pt, j) => [pt[0] - pts[j][0], pt[1] - pts[j][1]]),
        pts[0][0],
        pts[0][1],
        [1, 1],
        'FD',
        true,
      );
    };
    for (let t = 0; t < mesh.tris.length; t += 3) paintCell([mesh.tris[t], mesh.tris[t + 1], mesh.tris[t + 2]]);
    for (let q = 0; q < mesh.quads.length; q += 4) paintCell([mesh.quads[q], mesh.quads[q + 1], mesh.quads[q + 2], mesh.quads[q + 3]]);

    // Coordinate axes spines & ticks
    const axL = ox + bb.xmin * s;
    const axR = ox + bb.xmax * s;
    const axB = oy - bb.ymin * s;
    const axT = oy - bb.ymax * s;
    doc.setDrawColor(51, 65, 85);
    doc.setLineWidth(0.18);
    doc.line(axL, axT, axL, axB);
    doc.line(axL, axB, axR, axB);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(4.6);
    doc.setTextColor(30, 41, 59);
    for (let k = 0; k < 5; k++) {
      const f = k / 4;
      const tx = axL + f * (axR - axL);
      doc.line(tx, axB, tx, axB + 0.9);
      doc.text(fmt((bb.xmin + f * bb.w) * unitScale, 1), tx, axB + 2.7, { align: 'center' });
      const ty = axB - f * (axB - axT);
      doc.line(axL - 0.9, ty, axL, ty);
      doc.text(fmt((bb.ymin + f * bb.h) * unitScale, 1), axL - 1.3, ty + 0.7, { align: 'right' });
    }

    // Vertical bordered Jet colorbar with numeric ticks
    if (panel.values) {
      const barX = bx + padL + plotW + 2.2;
      const barY = curY + padT;
      const barW = cols === 2 ? 3.2 : 2.5;
      const strips = 24;
      const sh = plotH / strips;
      for (let i = 0; i < strips; i++) {
        const rgb = jetRgb((i + 0.5) / strips);
        doc.setFillColor(...rgb);
        doc.rect(barX, barY + plotH - (i + 1) * sh, barW, sh + 0.05, 'F');
      }
      doc.setDrawColor(15, 23, 42);
      doc.setLineWidth(0.18);
      doc.rect(barX, barY, barW, plotH);
      doc.setFontSize(4.6);
      doc.setTextColor(15, 23, 42);
      const nBarTicks = cols === 2 ? 9 : 6;
      for (let i = 0; i < nBarTicks; i++) {
        const f = i / (nBarTicks - 1);
        const ty = barY + plotH - f * plotH;
        doc.line(barX + barW, ty, barX + barW + 0.8, ty);
        doc.text((vmin + f * (vmax - vmin)).toFixed(2), barX + barW + 1.1, ty + 0.7);
      }
      const cbTitle = `${panel.colorbarTitle} (MPa)`;
      doc.setFontSize(4.7);
      const cbTw = doc.getTextWidth(cbTitle);
      doc.text(cbTitle, barX + barW + (cols === 2 ? 12.2 : 9.2), barY + plotH / 2 + cbTw / 2, { angle: 90 });
    }
  }
  return curY + boxH + 6;
}

function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}
