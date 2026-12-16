/** Modal dialogs: section database, DXF import, library import, settings, help, verification. */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../store';
import { Btn, Field, Select, TextInput, NumberInput, Pill, Row } from './ui';
import {
  BUNDLED_LIBS, LIBRARY_CATALOGUE, filterSections, importCsvLibrary, importJsonLibrary, loadLibrary, valueOf,
  type DbSection, type LibFile,
} from '../../core/db';
import { geometryFromDb, dimsFromDb, sectionThicknessAnnotations } from '../../core/geometry/shapes';
import { computeProperties } from '../../core/props/properties';
import { parseDxf, assembleRings, ringsToPolySet, type DxfParseResult } from '../../core/geometry/dxf';
import { runVerification, type VerifyCase } from '../../core/verify/cases';
import { bboxOf } from '../../core/geometry/poly';
import { fmt, len, area as areaU, inertia as inertiaU, modulus as modulusU, UNIT_LABEL } from '../format';
import { allowableForKey, STRESS_FIELD_DEFS } from '../../core/stress/stress';
import { makeCustomMaterial, resolveModelMaterial } from '../../core/material/materials';
import { DEFAULT_DESIGN_LIMITS, DEFAULT_REPORT_OPTIONS } from '../../core/project/project';
import type { DesignCode, DesignLimits, ReportOptions, SectionComponent } from '../../core/types';
import { FeaPreviewModal } from './FeaPreviewModal';

export function Modal() {
  const modal = useStore((s) => s.modal);
  if (!modal) return null;
  const title: Record<string, string> = {
    database: 'Standard Section Database',
    dxf: 'Import DXF Drawing',
    library: 'Import a Section Library',
    settings: 'Project Settings',
    materials: 'Material Library & Properties',
    help: 'Help & Documentation',
    verify: 'Verification Suite',
    feaPreview: 'FEA Solver — Results & Preview Window',
  };
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-navy/45 p-6" onMouseDown={(e) => { if (e.target === e.currentTarget) useStore.getState().setModal(null); }}>
      <div className={modal === 'database'
        ? 'flex h-[84vh] w-[1120px] max-w-[95vw] flex-col overflow-hidden rounded-lg bg-white shadow-2xl'
        : 'flex max-h-[88vh] w-full max-w-6xl flex-col overflow-hidden rounded-lg bg-white shadow-2xl'}>
        <div className="flex items-center justify-between border-b border-line bg-navy px-4 py-2 text-white">
          <span className="text-sm font-semibold">{title[modal] ?? modal}</span>
          <button className="rounded px-2 py-0.5 text-white/70 hover:bg-white/10 hover:text-white" onClick={() => useStore.getState().setModal(null)}>✕</button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto p-4">
          {modal === 'database' && <DatabaseModal />}
          {modal === 'dxf' && <DxfModal />}
          {modal === 'library' && <LibraryModal />}
          {modal === 'settings' && <SettingsModal />}
          {modal === 'materials' && <MaterialsModal />}
          {modal === 'help' && <HelpModal />}
          {modal === 'verify' && <VerifyModal />}
          {modal === 'feaPreview' && <FeaPreviewModal />}
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ database
const importedLibs: LibFile[] = [];
const DB_PAGE_SIZE = 50;

function DatabaseModal() {
  const project = useStore((s) => s.project);
  const addComponent = useStore((s) => s.addComponent);
  const setModal = useStore((s) => s.setModal);
  const [lib, setLib] = useState<string>('AISC');
  const [data, setData] = useState<LibFile | null>(null);
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const [sortKey, setSortKey] = useState('designation');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<DbSection | null>(null);
  const [expandedPreview, setExpandedPreview] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const u = project.units;
  const L = UNIT_LABEL[u];

  useEffect(() => {
    setData(null);
    setErr(null);
    setCategory('');
    setPage(0);
    setSelected(null);
    setExpandedPreview(false);
    const imported = importedLibs.find((l) => l.meta.name === lib);
    if (imported) {
      setData(imported);
      return;
    }
    loadLibrary(lib)
      .then(setData)
      .catch((e) => setErr((e as Error).message));
  }, [lib]);

  useEffect(() => {
    setPage(0);
  }, [search, category, sortKey, sortDir]);

  const toggleSort = (key: string) => {
    if (sortKey === key) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    else {
      setSortKey(key);
      setSortDir(key === 'designation' ? 'asc' : 'desc');
    }
  };

  const allRows = useMemo(() => {
    if (!data) return [];
    return filterSections(data.sections, { search, category: category || undefined, sortKey, sortDir });
  }, [data, search, category, sortKey, sortDir]);

  const totalPages = Math.max(1, Math.ceil(allRows.length / DB_PAGE_SIZE));
  const safePage = Math.min(page, totalPages - 1);
  const rows = useMemo(
    () => allRows.slice(safePage * DB_PAGE_SIZE, (safePage + 1) * DB_PAGE_SIZE),
    [allRows, safePage],
  );

  const categories = useMemo(() => {
    if (!data) return [];
    return [...new Set(data.sections.map((s) => s.category))].sort();
  }, [data]);

  const importSection = (s: DbSection) => {
    const geometry = geometryFromDb(s.gen, s.dims);
    const comp: SectionComponent = {
      id: `db-${Date.now().toString(36)}`,
      name: s.desig,
      color: '#1F7A8C',
      visible: true,
      locked: false,
      materialId: project.referenceMaterialId,
      transform: { dx: 0, dy: 0, rot: 0, mirrorX: false, mirrorY: false },
      source: { kind: 'database', dbId: s.id, lib: s.lib, designation: s.desig },
      geometry,
      catalogue: s.props,
      dbMeta: { lib: s.lib, std: s.std, desig: s.desig, category: s.category, source: data?.meta.source ?? '' },
    };
    addComponent(comp);
    setModal(null);
  };

  if (expandedPreview && selected) {
    return (
      <div className="flex h-full min-h-0 flex-col gap-3">
        <div className="flex shrink-0 items-center justify-between border-b border-line pb-2">
          <Btn onClick={() => setExpandedPreview(false)}>← Back to Full List</Btn>
          <div className="flex items-center gap-2">
            <span className="text-sm font-semibold text-navy">{selected.desig}</span>
            <Pill>{selected.lib}</Pill>
            <span className="text-2xs text-ink/55">{selected.category} · {selected.std}</span>
          </div>
          <Btn variant="primary" onClick={() => importSection(selected)}>Import into Workspace</Btn>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <SectionPreview s={selected} expanded onImport={() => importSection(selected)} />
        </div>
      </div>
    );
  }

  return (
    <div className="grid h-full min-h-0 grid-cols-[1fr_340px] gap-3">
      <div className="flex h-full min-h-0 min-w-0 flex-col">
        <div className="mb-2 flex shrink-0 flex-wrap items-center gap-1.5">
          <Select
            className="!w-52"
            value={lib}
            onChange={setLib}
            options={[...BUNDLED_LIBS.map((l) => ({ value: l, label: LIBRARY_CATALOGUE.find((c) => c.code === l)?.name ?? l })), ...importedLibs.map((l) => ({ value: l.meta.name, label: l.meta.name }))]}
          />
          <div className="relative">
            <input
              className="w-56 rounded border border-line px-2 py-1 pr-6 text-2xs outline-none focus:border-teal"
              placeholder="Search designation (e.g. HEB 200, W310)…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 text-3xs text-ink/45 hover:text-ink"
                title="Clear search"
              >
                ✕
              </button>
            )}
          </div>
          <Select className="!w-48" value={category} onChange={setCategory} options={[{ value: '', label: 'All Categories' }, ...categories.map((c) => ({ value: c, label: c }))]} />
        </div>
        {err && <div className="mb-2 rounded border border-amber-200 bg-amber-50 p-2 text-2xs text-amber-800">{err}</div>}
        {data && (
          <div className="mb-1 flex flex-wrap items-center justify-between gap-2 text-3xs text-ink/55">
            <span>
              {data.meta.name} · {data.meta.country} · {data.meta.standard} · {allRows.length} match{allRows.length === 1 ? '' : 'es'} of {data.sections.length}
            </span>
            {allRows.length > DB_PAGE_SIZE && (
              <span>
                Showing {safePage * DB_PAGE_SIZE + 1}–{Math.min((safePage + 1) * DB_PAGE_SIZE, allRows.length)}
              </span>
            )}
          </div>
        )}
        <div className="min-h-0 flex-1 overflow-y-auto rounded border border-line">
          <table className="w-full border-collapse text-2xs">
            <thead className="sticky top-0 bg-bg text-3xs uppercase tracking-wide text-ink/60">
              <tr>
                {([
                  ['designation', 'Designation', 'text-left'],
                  ['d', `d (${L})`, 'text-right'],
                  ['b', `b (${L})`, 'text-right'],
                  ['t', `t (${L})`, 'text-right'],
                  ['mass', 'kg/m', 'text-right'],
                  ['A', `A (${L}²)`, 'text-right'],
                  ['Ix', `Ixx (${L}⁴)`, 'text-right'],
                  ['Iy', `Iyy (${L}⁴)`, 'text-right'],
                ] as const).map(([key, label, align]) => (
                  <th
                    key={key}
                    onClick={() => toggleSort(key)}
                    title={`Sort by ${label}`}
                    className={`cursor-pointer select-none px-2 py-1.5 hover:bg-accent/30 hover:text-navy ${align} ${sortKey === key ? 'font-bold text-navy' : ''}`}
                  >
                    {label}
                    {sortKey === key && <span className="ml-0.5 text-[9px]">{sortDir === 'asc' ? '▲' : '▼'}</span>}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody key={`${lib}|${category}|${search}|${sortKey}|${sortDir}|${safePage}`}>
              {rows.map((s) => (
                <tr
                  key={s.id}
                  className={`cursor-pointer border-b border-line/60 hover:bg-accent/25 ${selected?.id === s.id ? 'bg-accent/40' : ''}`}
                  onClick={() => setSelected(s)}
                  onDoubleClick={() => importSection(s)}
                >
                  <td className="px-2 py-0.5 font-medium text-ink">
                    <span>{s.desig}</span>
                    {(s.family.endsWith('-HF') || s.family.endsWith('-CF')) && (
                      <span className="ml-1 rounded bg-bg px-1 text-[9px] font-semibold text-ink/55">{s.family.slice(-2)}</span>
                    )}
                  </td>
                  <td className="px-2 py-0.5 text-right font-mono">{fmt(len(Number(valueOf(s, 'd')), u), 1)}</td>
                  <td className="px-2 py-0.5 text-right font-mono">{fmt(len(Number(valueOf(s, 'b')), u), 1)}</td>
                  <td className="px-2 py-0.5 text-right font-mono">{fmt(len(Number(valueOf(s, 't')), u), 2)}</td>
                  <td className="px-2 py-0.5 text-right font-mono">{fmt(s.mass ?? 0, 1)}</td>
                  <td className="px-2 py-0.5 text-right font-mono">{fmt(areaU(s.props.A ?? 0, u), 1)}</td>
                  <td className="px-2 py-0.5 text-right font-mono">{fmt(inertiaU(s.props.Ix ?? 0, u), 1)}</td>
                  <td className="px-2 py-0.5 text-right font-mono">{fmt(inertiaU(s.props.Iy ?? 0, u), 1)}</td>
                </tr>
              ))}
              {!rows.length && (
                <tr><td colSpan={8} className="px-2 py-4 text-center text-2xs text-ink/45">{data ? 'No sections match the filter.' : 'Loading…'}</td></tr>
              )}
            </tbody>
          </table>
        </div>
        {totalPages > 1 && (
          <div className="mt-1.5 flex items-center justify-between rounded border border-line bg-bg/50 px-2 py-1 text-3xs">
            <span className="font-mono text-ink/60">Page {safePage + 1} of {totalPages}</span>
            <div className="flex items-center gap-1">
              <Btn size="sm" disabled={safePage === 0} onClick={() => setPage(0)}>« First</Btn>
              <Btn size="sm" disabled={safePage === 0} onClick={() => setPage((p) => Math.max(0, p - 1))}>‹ Prev</Btn>
              <Btn size="sm" disabled={safePage >= totalPages - 1} onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}>Next ›</Btn>
              <Btn size="sm" disabled={safePage >= totalPages - 1} onClick={() => setPage(totalPages - 1)}>Last »</Btn>
            </div>
          </div>
        )}
        <div className="mt-2 shrink-0 rounded border border-line bg-bg/60 p-2 text-3xs leading-snug text-ink/55">
          <strong className="text-ink/75">Library Status.</strong> AISC v15.0, EN and IS 808 are bundled with their published dimensions and properties. UK, Canada, Australia, New Zealand, China, Mexico, Singapore and South Africa libraries are <em>not bundled</em> — add custom libraries via CSV or JSON Import.
          <div className="mt-1">{data?.meta.source}</div>
        </div>
      </div>

      <div className="flex h-full min-h-0 min-w-0 flex-col rounded border border-line p-2">
        <div className="min-h-0 flex-1 overflow-y-auto pr-0.5">
          {selected ? (
            <SectionPreview s={selected} onExpand={() => setExpandedPreview(true)} onImport={() => importSection(selected)} />
          ) : (
            <p className="p-4 text-center text-2xs text-ink/45">Select a section to preview it.</p>
          )}
        </div>
        <div className="mt-2 shrink-0 border-t border-line pt-2">
          <div className="mb-1 text-3xs font-semibold uppercase tracking-wide text-navy">Available Libraries</div>
          <div className="max-h-32 space-y-0.5 overflow-y-auto">
            {LIBRARY_CATALOGUE.map((c) => (
              <div key={c.code} className="flex items-center justify-between gap-1 rounded px-1 py-0.5 text-3xs hover:bg-accent/20">
                <span className="truncate">{c.name}</span>
                <Pill tone={c.status === 'bundled' ? 'ok' : 'warn'}>{c.status === 'bundled' ? c.count : 'Import'}</Pill>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function SectionPreview({
  s,
  onImport,
  onExpand,
  expanded = false,
}: {
  s: DbSection;
  onImport: () => void;
  onExpand?: () => void;
  expanded?: boolean;
}) {
  const project = useStore((st) => st.project);
  const u = project.units;
  const L = UNIT_LABEL[u];
  const geo = useMemo(() => geometryFromDb(s.gen, s.dims), [s]);
  const computed = useMemo(() => computeProperties(geo), [geo]);
  const bb = bboxOf(geo);
  const maxDim = Math.max(bb.w, bb.h, 1e-6);
  const padL = maxDim * 0.34;
  const padR = maxDim * 0.36;
  const padT = maxDim * 0.28;
  const padB = maxDim * 0.34;
  const strokeW = maxDim / 180;
  const fontSz = maxDim * (expanded ? 0.068 : 0.085);
  const dimOffY = bb.ymin - maxDim * 0.14;
  const dimOffX = bb.xmax + maxDim * 0.14;
  const ah = maxDim * 0.045;
  const aw = maxDim * 0.022;

  const wVal = s.dims.bf ?? s.dims.B ?? s.dims.b ?? s.dims.OD ?? bb.w;
  const hVal = s.dims.d ?? s.dims.Ht ?? s.dims.h ?? s.dims.OD ?? bb.h;
  const twVal = s.dims.tw ?? s.dims.t ?? s.dims.tnom ?? s.dims.tdes;
  const tfVal = s.dims.tf;
  const thicknessCallouts = useMemo(
    () => sectionThicknessAnnotations(s.gen, s.dims, bb, (v) => fmt(len(v, u), u === 'mm' ? 1 : 2)),
    [s.gen, s.dims, bb.xmin, bb.xmax, bb.ymin, bb.ymax, bb.w, bb.h, u],
  );

  const dimRows = Object.entries(s.dims).map(([k, v]) => [k, `${fmt(len(v, u), 2)} ${L}`]);

  const svgNode = (
    <svg
      viewBox={`${bb.xmin - padL} ${-(bb.ymax + padT)} ${bb.w + padL + padR} ${bb.h + padT + padB}`}
      className={`mx-auto w-full rounded border border-line/70 bg-bg ${expanded ? 'h-[390px]' : 'mb-2 h-44 cursor-pointer'}`}
      onClick={!expanded ? onExpand : undefined}
    >
      {/* Geometry inverted only vertically via negative y coords */}
      <g transform="scale(1,-1)">
        {geo.map((reg, i) => (
          <path
            key={i}
            d={reg.map((ring) => `M ${ring.map((p) => `${p.x} ${p.y}`).join(' L ')} Z`).join(' ')}
            fill="#BFDBF7"
            fillRule="evenodd"
            stroke="#1F7A8C"
            strokeWidth={strokeW}
          />
        ))}
        <line x1={bb.xmin} y1={0} x2={bb.xmax} y2={0} stroke="#B45309" strokeWidth={strokeW * 0.65} strokeDasharray={`${maxDim * 0.03} ${maxDim * 0.02}`} />
        <line x1={0} y1={bb.ymin} x2={0} y2={bb.ymax} stroke="#B45309" strokeWidth={strokeW * 0.65} strokeDasharray={`${maxDim * 0.03} ${maxDim * 0.02}`} />

        {/* Witness lines + Overall width dimension below */}
        <line x1={bb.xmin} y1={bb.ymin} x2={bb.xmin} y2={dimOffY - ah} stroke="#64748B" strokeWidth={strokeW * 0.55} />
        <line x1={bb.xmax} y1={bb.ymin} x2={bb.xmax} y2={dimOffY - ah} stroke="#64748B" strokeWidth={strokeW * 0.55} />
        <line x1={bb.xmin} y1={dimOffY} x2={bb.xmax} y2={dimOffY} stroke="#022B3A" strokeWidth={strokeW * 0.85} />
        <polygon points={`${bb.xmin},${dimOffY} ${bb.xmin + ah},${dimOffY + aw} ${bb.xmin + ah},${dimOffY - aw}`} fill="#022B3A" />
        <polygon points={`${bb.xmax},${dimOffY} ${bb.xmax - ah},${dimOffY + aw} ${bb.xmax - ah},${dimOffY - aw}`} fill="#022B3A" />

        {/* Witness lines + Overall depth dimension right */}
        <line x1={bb.xmax} y1={bb.ymin} x2={dimOffX + ah} y2={bb.ymin} stroke="#64748B" strokeWidth={strokeW * 0.55} />
        <line x1={bb.xmax} y1={bb.ymax} x2={dimOffX + ah} y2={bb.ymax} stroke="#64748B" strokeWidth={strokeW * 0.55} />
        <line x1={dimOffX} y1={bb.ymin} x2={dimOffX} y2={bb.ymax} stroke="#022B3A" strokeWidth={strokeW * 0.85} />
        <polygon points={`${dimOffX},${bb.ymin} ${dimOffX - aw},${bb.ymin + ah} ${dimOffX + aw},${bb.ymin + ah}`} fill="#022B3A" />
        <polygon points={`${dimOffX},${bb.ymax} ${dimOffX - aw},${bb.ymax - ah} ${dimOffX + aw},${bb.ymax - ah}`} fill="#022B3A" />

        {/* Cross-section thickness pinch arrows & leaders */}
        {thicknessCallouts.map((c, idx) => {
          const dx = c.p1.x - c.p0.x;
          const dy = c.p1.y - c.p0.y;
          const d = Math.hypot(dx, dy) || 1;
          const ux = dx / d;
          const uy = dy / d;
          const px = -uy;
          const py = ux;
          const tah = ah * 0.72;
          const taw = aw * 0.72;
          const tail = maxDim * 0.055;
          const t0 = { x: c.p0.x - ux * tail, y: c.p0.y - uy * tail };
          const t1 = { x: c.p1.x + ux * tail, y: c.p1.y + uy * tail };
          const d0 = Math.hypot(c.textPos.x - c.p0.x, c.textPos.y - c.p0.y);
          const d1 = Math.hypot(c.textPos.x - c.p1.x, c.textPos.y - c.p1.y);
          const near = d0 < d1 ? t0 : t1;
          const lx = c.textPos.x - near.x;
          const ly = c.textPos.y - near.y;
          const ld = Math.hypot(lx, ly);
          const gap = maxDim * 0.032;
          return (
            <g key={idx}>
              <line x1={t0.x} y1={t0.y} x2={t1.x} y2={t1.y} stroke="#0F766E" strokeWidth={strokeW * 0.75} />
              {ld > gap && (
                <line
                  x1={near.x}
                  y1={near.y}
                  x2={c.textPos.x - (lx / ld) * gap}
                  y2={c.textPos.y - (ly / ld) * gap}
                  stroke="#0F766E"
                  strokeWidth={strokeW * 0.65}
                />
              )}
              <polygon
                points={`${c.p0.x},${c.p0.y} ${c.p0.x - ux * tah + px * taw},${c.p0.y - uy * tah + py * taw} ${c.p0.x - ux * tah - px * taw},${c.p0.y - uy * tah - py * taw}`}
                fill="#0F766E"
              />
              <polygon
                points={`${c.p1.x},${c.p1.y} ${c.p1.x + ux * tah + px * taw},${c.p1.y + uy * tah + py * taw} ${c.p1.x + ux * tah - px * taw},${c.p1.y + uy * tah - py * taw}`}
                fill="#0F766E"
              />
            </g>
          );
        })}
      </g>

      {/* Readable un-flipped dimension text outside geometry */}
      <text
        x={(bb.xmin + bb.xmax) / 2}
        y={-dimOffY + fontSz * 1.15}
        fontSize={fontSz}
        fontWeight="700"
        fill="#022B3A"
        textAnchor="middle"
      >
        {`b = ${fmt(len(wVal, u), 1)} ${L}`}
      </text>
      <text
        x={dimOffX + fontSz * 0.35}
        y={-(bb.ymin + bb.ymax) / 2}
        fontSize={fontSz}
        fontWeight="700"
        fill="#022B3A"
        textAnchor="start"
        dominantBaseline="central"
      >
        {`d = ${fmt(len(hVal, u), 1)}`}
      </text>
      {(twVal !== undefined || tfVal !== undefined) && (
        <text
          x={bb.xmin - padL * 0.9}
          y={-(bb.ymax + padT * 0.62)}
          fontSize={fontSz * 0.8}
          fontWeight="600"
          fill="#1F7A8C"
        >
          {[twVal !== undefined ? `t=${fmt(len(twVal, u), 1)}` : '', tfVal !== undefined ? `tf=${fmt(len(tfVal, u), 1)}` : ''].filter(Boolean).join(' · ')} {L}
        </text>
      )}
      {thicknessCallouts.map((c, idx) => (
        <text
          key={idx}
          x={c.textPos.x}
          y={-c.textPos.y}
          fontSize={fontSz * 0.78}
          fontWeight="700"
          fill="#0F766E"
          stroke="#F8FAFC"
          strokeWidth={fontSz * 0.2}
          paintOrder="stroke"
          textAnchor={c.anchor}
          dominantBaseline="central"
        >
          {c.label}
        </text>
      ))}
    </svg>
  );

  const propsBlock = (
    <div className="space-y-0">
      <Row label="Published A" value={fmt(areaU(s.props.A ?? 0, u), 2)} unit={`${L}²`} />
      <Row label="Published Ixx" value={fmt(inertiaU(s.props.Ix ?? 0, u), 2)} unit={`${L}⁴`} />
      <Row label="Published Iyy" value={fmt(inertiaU(s.props.Iy ?? 0, u), 2)} unit={`${L}⁴`} />
      <Row label="Published Zx / Zy" value={`${fmt(modulusU(s.props.Zx ?? 0, u), 1)} / ${fmt(modulusU(s.props.Zy ?? 0, u), 1)}`} unit={`${L}³`} />
      {s.props.J !== undefined && <Row label="Published J" value={fmt(inertiaU(s.props.J, u), 2)} unit={`${L}⁴`} />}
      {s.props.Cw !== undefined && <Row label="Published Cw" value={fmt(s.props.Cw * (u === 'mm' ? 1 : Math.pow(1 / 25.4, 6)), 2)} unit={`${L}⁶`} />}
      <Row label="Mass" value={fmt(s.mass ?? 0, 1)} unit="kg/m" />
      <div className="mt-1 border-t border-line pt-1">
        <Row label="Generated Area" value={fmt(areaU(computed.area, u), 2)} unit={`${L}²`} />
        <Row label="Area Difference" value={`${(((computed.area / (s.props.A || 1)) - 1) * 100).toFixed(2)} %`} />
      </div>
    </div>
  );

  if (expanded) {
    return (
      <div className="grid grid-cols-[1.25fr_1fr] gap-4">
        <div>
          {svgNode}
          {s.notes && <div className="mt-2 rounded bg-bg p-2 text-2xs text-ink/60">{s.notes}</div>}
        </div>
        <div className="space-y-3">
          <div className="rounded border border-line p-2.5">
            <div className="mb-1.5 text-3xs font-semibold uppercase tracking-wide text-navy">Section Dimensions</div>
            <div className="grid grid-cols-2 gap-x-4 gap-y-0.5 font-mono text-2xs">
              {dimRows.map(([k, val]) => (
                <div key={k} className="flex justify-between border-b border-line/50 py-0.5">
                  <span className="text-ink/60">{k}</span>
                  <span className="font-semibold text-ink">{val}</span>
                </div>
              ))}
            </div>
          </div>
          <div className="rounded border border-line p-2.5">
            <div className="mb-1.5 text-3xs font-semibold uppercase tracking-wide text-navy">Published vs Computed Properties</div>
            {propsBlock}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div>
      <div className="mb-1 flex items-center justify-between">
        <span className="text-sm font-semibold text-ink">{s.desig}</span>
        <Pill>{s.lib}</Pill>
      </div>
      <div className="mb-1.5 text-3xs text-ink/50">{s.category} · {s.std}</div>
      {svgNode}
      {propsBlock}
      {s.notes && <div className="mt-1 rounded bg-bg p-1 text-3xs text-ink/50">{s.notes}</div>}
      <div className="mt-2 flex gap-1.5">
        {onExpand && (
          <Btn className="shrink-0" onClick={onExpand} title="Open enlarged dimensioned preview">
            Expand ⤢
          </Btn>
        )}
        <Btn variant="primary" className="flex-1" onClick={onImport}>Import into Workspace</Btn>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ dxf
function DxfModal() {
  const project = useStore((s) => s.project);
  const addComponent = useStore((s) => s.addComponent);
  const setModal = useStore((s) => s.setModal);
  const [parsed, setParsed] = useState<DxfParseResult | null>(null);
  const [layers, setLayers] = useState<Record<string, boolean>>({});
  const [tolerance, setTolerance] = useState(0.5);
  const [fileName, setFileName] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  const onFile = (f: File) => {
    const r = new FileReader();
    r.onload = () => {
      try {
        const res = parseDxf(String(r.result));
        setParsed(res);
        setFileName(f.name);
        const map: Record<string, boolean> = {};
        res.layers.forEach((l) => (map[l.name] = true));
        setLayers(map);
      } catch (e) {
        alert(`Could not read the DXF: ${(e as Error).message}`);
      }
    };
    r.readAsText(f);
  };

  const active = useMemo(() => (parsed ? parsed.loops.filter((l) => layers[l.layer] !== false) : []), [parsed, layers]);
  const assembled = useMemo(() => assembleRings(active, tolerance), [active, tolerance]);
  const poly = useMemo(() => ringsToPolySet(assembled.rings), [assembled]);
  const bb = poly.length ? bboxOf(poly) : null;

  const doImport = () => {
    if (!poly.length) return;
    addComponent({
      id: `dxf-${Date.now().toString(36)}`,
      name: fileName.replace(/\.dxf$/i, '') || 'DXF import',
      color: '#1F7A8C',
      visible: true,
      locked: false,
      materialId: project.referenceMaterialId,
      transform: { dx: 0, dy: 0, rot: 0, mirrorX: false, mirrorY: false },
      source: { kind: 'import', label: fileName },
      geometry: poly,
    });
    setModal(null);
  };

  return (
    <div className="grid grid-cols-2 gap-4">
      <div>
        <div className="mb-2 rounded border border-dashed border-line p-4 text-center">
          <input ref={fileRef} type="file" accept=".dxf" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) onFile(f); }} />
          <Btn variant="primary" onClick={() => fileRef.current?.click()}>Choose a DXF file</Btn>
          <p className="mt-2 text-3xs text-ink/50">ASCII DXF with LINE, LWPOLYLINE, POLYLINE, ARC or CIRCLE entities. Closed profiles and internal voids are recognised; open boundaries are reported so you can fix them.</p>
        </div>
        {parsed && (
          <>
            <div className="mb-2 grid grid-cols-2 gap-2 text-2xs">
              <Row label="Entities read" value={parsed.loops.length} />
              <Row label="Drawing units" value={parsed.units} />
              <Row label="Closed loops" value={assembled.rings.length} />
              <Row label="Open chains" value={assembled.open} />
            </div>
            <Field label="Layer selection">
              <div className="max-h-32 space-y-0.5 overflow-y-auto rounded border border-line p-1">
                {parsed.layers.map((l) => (
                  <label key={l.name} className="flex items-center gap-2 px-1 text-2xs">
                    <input type="checkbox" checked={layers[l.name] !== false} onChange={(e) => setLayers({ ...layers, [l.name]: e.target.checked })} className="accent-teal" />
                    <span className="flex-1 truncate">{l.name}</span>
                    <span className="font-mono text-3xs text-ink/40">{l.count}</span>
                  </label>
                ))}
              </div>
            </Field>
            <div className="mt-1 grid grid-cols-2 gap-2">
              <Field label="Endpoint tolerance (mm)">
                <NumberInput value={tolerance} onChange={setTolerance} min={0.001} step={0.1} />
              </Field>
              <div className="flex items-end">
                <Btn variant="primary" className="w-full" disabled={!poly.length} onClick={doImport}>Import {assembled.rings.length} profile(s)</Btn>
              </div>
            </div>
            {assembled.open > 0 && (
              <div className="mt-2 rounded border border-amber-200 bg-amber-50 p-2 text-3xs text-amber-800">
                {assembled.open} open chain(s) could not be closed. Raise the endpoint tolerance or close the boundary in your CAD program.
              </div>
            )}
            {parsed.skipped.length > 0 && (
              <div className="mt-1 rounded bg-bg p-2 text-3xs text-ink/55">{parsed.skipped.slice(0, 4).map((s) => <div key={s}>• {s}</div>)}</div>
            )}
          </>
        )}
      </div>
      <div className="rounded border border-line bg-bg/40 p-2">
        <div className="mb-1 text-3xs font-semibold uppercase tracking-wide text-navy">Preview</div>
        {bb ? (
          <svg viewBox={`${bb.xmin - bb.w * 0.05} ${bb.ymin - bb.h * 0.05} ${bb.w * 1.1} ${bb.h * 1.1}`} className="h-[360px] w-full" style={{ transform: 'scaleY(-1)' }}>
            {poly.map((reg, i) => (
              <path key={i} d={reg.map((ring) => `M ${ring.map((p) => `${p.x} ${p.y}`).join(' L ')} Z`).join(' ')} fill="#BFDBF7" fillRule="evenodd" stroke="#1F7A8C" strokeWidth={Math.max(bb.w, bb.h) / 300} />
            ))}
          </svg>
        ) : (
          <div className="flex h-[360px] items-center justify-center text-2xs text-ink/40">No geometry selected yet.</div>
        )}
        {bb && <div className="mt-1 text-center font-mono text-3xs text-ink/50">{fmt(bb.w, 1)} × {fmt(bb.h, 1)} mm</div>}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ library import
function LibraryModal() {
  const [text, setText] = useState('');
  const [name, setName] = useState('User library');
  const [result, setResult] = useState<LibFile | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const parse = (t: string) => {
    setErr(null);
    setResult(null);
    try {
      const trimmed = t.trim();
      const lib = trimmed.startsWith('{') ? importJsonLibrary(trimmed) : importCsvLibrary(trimmed, name, 'User defined');
      setResult(lib);
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-2">
        <Field label="Library name">
          <TextInput value={name} onChange={setName} />
        </Field>
        <Field label="File">
          <input
            type="file"
            accept=".csv,.json,text/csv,application/json"
            className="w-full text-2xs"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (!f) return;
              const r = new FileReader();
              r.onload = () => {
                const t = String(r.result);
                setText(t.slice(0, 4000));
                parse(t);
              };
              r.readAsText(f);
            }}
          />
        </Field>
      </div>
      <Field label="CSV or JSON content" hint="CSV needs a designation column; dimensions use d/h, b/bf, tw, tf, t, r and properties use A, Ix, Iy, Sx, Sy, Zx, Zy, J, Cw.">
        <textarea className="h-32 w-full rounded border border-line p-2 font-mono text-3xs" value={text} onChange={(e) => setText(e.target.value)} />
      </Field>
      <Btn onClick={() => parse(text)}>Parse</Btn>
      {err && <div className="rounded border border-red-200 bg-red-50 p-2 text-2xs text-red-700">{err}</div>}
      {result && (
        <div className="rounded border border-line p-2">
          <div className="text-2xs text-ink">{result.sections.length} sections parsed.</div>
          <div className="mt-1 max-h-40 overflow-y-auto font-mono text-3xs text-ink/60">
            {result.sections.slice(0, 20).map((s) => (
              <div key={s.id}>{s.desig} · A = {fmt(s.props.A ?? 0, 1)} mm²</div>
            ))}
          </div>
          <Btn
            variant="primary"
            className="mt-2"
            onClick={() => {
              importedLibs.push({ ...result, meta: { ...result.meta, name } });
              useStore.getState().setModal('database');
            }}
          >
            Add to database
          </Btn>
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ settings
function SettingsModal() {
  const s = useStore();
  const p = s.project;
  const limits: DesignLimits = p.designLimits ?? { ...DEFAULT_DESIGN_LIMITS };
  const modelMat = resolveModelMaterial(p);
  const fy = modelMat.fy;
  const setLimits = (patch: Partial<DesignLimits>) => s.setProject({ designLimits: { ...limits, ...patch } });

  const fAxial = limits.factorAxial ?? (limits.code === 'AISC-360-LRFD' || limits.code === 'AISC-360-ASD' ? limits.phiBending : 0.6);
  const fBending = limits.factorBending ?? (limits.code === 'AISC-360-LRFD' || limits.code === 'AISC-360-ASD' ? limits.phiBending : 0.66);
  const fShear = limits.factorShear ?? (limits.code === 'AISC-360-LRFD' || limits.code === 'AISC-360-ASD' ? limits.phiShear * 0.6 : 0.4);
  const fVm = limits.factorVm ?? (limits.code === 'AISC-360-LRFD' || limits.code === 'AISC-360-ASD' ? limits.phiBending : 0.9);

  const onCodeChange = (code: DesignCode) => {
    if (code === 'Allowable') {
      setLimits({
        code,
        factorAxial: 0.6,
        factorBending: 0.66,
        factorShear: 0.4,
        factorVm: 0.9,
        phiBending: 0.66,
        phiShear: 0.4,
        allowAxial: null,
        allowBending: null,
        allowShear: null,
        allowTorsion: null,
        allowVm: null,
      });
    } else if (code === 'AISC-360-LRFD') {
      setLimits({
        code,
        factorAxial: 0.9,
        factorBending: 0.9,
        factorShear: 0.54,
        factorVm: 0.9,
        phiBending: 0.9,
        phiShear: 0.9,
        allowAxial: null,
        allowBending: null,
        allowShear: null,
        allowTorsion: null,
        allowVm: null,
      });
    } else if (code === 'AISC-360-ASD') {
      setLimits({
        code,
        factorAxial: 0.6,
        factorBending: 0.6,
        factorShear: 0.36,
        factorVm: 0.6,
        phiBending: 0.6,
        phiShear: 0.6,
        allowAxial: null,
        allowBending: null,
        allowShear: null,
        allowTorsion: null,
        allowVm: null,
      });
    } else {
      setLimits({ code });
    }
  };

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-2">
          <Field label="Project Name"><TextInput value={p.name} onChange={(v) => s.setProject({ name: v })} /></Field>
          <Field label="Section Designation"><TextInput value={p.designation} onChange={(v) => s.setProject({ designation: v })} /></Field>
          <Field label="Engineer"><TextInput value={p.engineer} onChange={(v) => s.setProject({ engineer: v })} /></Field>
          <Field label="Notes">
            <textarea className="h-20 w-full rounded border border-line p-1 text-2xs" value={p.notes} onChange={(e) => s.setProject({ notes: e.target.value })} />
          </Field>
        </div>
        <div className="space-y-2">
          <Field label="Display Units">
            <Select value={p.units} onChange={(v) => s.setUnits(v as never)} options={[{ value: 'mm', label: 'Millimetre (mm)' }, { value: 'cm', label: 'Centimetre (cm)' }, { value: 'm', label: 'Metre (m)' }, { value: 'in', label: 'Inch (in)' }]} />
          </Field>
          <Field label="Decimal Places in Tables">
            <NumberInput value={p.precision} onChange={(v) => s.setProject({ precision: Math.round(v) })} min={0} step={1} />
          </Field>
          <Field label="Default Mesh Element Size (mm)">
            <NumberInput value={p.mesh.targetSize} onChange={(v) => s.setMesh({ targetSize: v })} min={0.2} step={1} />
          </Field>
          <div className="rounded bg-bg p-2 text-3xs leading-snug text-ink/55">
            Geometry is stored in millimetres internally; switching units changes display/input only. Autosave runs after every edit.
          </div>
        </div>
      </div>

      <div className="rounded border border-line bg-bg/40 p-3">
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className="text-xs font-semibold uppercase tracking-wide text-navy">Allowable Stress &amp; Reduction Factors</span>
          <span className="font-mono text-3xs text-ink/60" title={modelMat.label}>{modelMat.label}</span>
        </div>
        <div className="grid grid-cols-5 gap-2">
          <Field label="Design Standard">
            <Select
              value={limits.code}
              onChange={(v) => onCodeChange(v as DesignCode)}
              options={[
                { value: 'Allowable', label: 'Allowable (0.60 / 0.66 / 0.40 / 0.90)' },
                { value: 'AISC-360-LRFD', label: 'AISC-360 LRFD (0.90 / 0.54)' },
                { value: 'AISC-360-ASD', label: 'AISC-360 ASD (0.60 / 0.36)' },
                { value: 'Custom', label: 'Custom MPa Limits' },
              ]}
            />
          </Field>
          <Field label="Axial Factor (× fy)">
            <NumberInput value={fAxial} onChange={(v) => setLimits({ code: 'Allowable', factorAxial: v, allowAxial: null })} min={0.05} step={0.05} />
          </Field>
          <Field label="Bending Factor (× fy)">
            <NumberInput value={fBending} onChange={(v) => setLimits({ code: 'Allowable', factorBending: v, allowBending: null })} min={0.05} step={0.02} />
          </Field>
          <Field label="Shear Factor (× fy)">
            <NumberInput value={fShear} onChange={(v) => setLimits({ code: 'Allowable', factorShear: v, allowShear: null, allowTorsion: null })} min={0.05} step={0.05} />
          </Field>
          <Field label="von Mises Factor (× fy)">
            <NumberInput value={fVm} onChange={(v) => setLimits({ code: 'Allowable', factorVm: v, allowVm: null })} min={0.05} step={0.05} />
          </Field>
        </div>
        <div className="mt-2 grid grid-cols-5 gap-2">
          {([
            ['allowAxial', 'Axial Limit (MPa)', allowableForKey('axial', limits, fy).allowable],
            ['allowBending', 'Bending Limit (MPa)', allowableForKey('sigma', limits, fy).allowable],
            ['allowShear', 'Shear Limit (MPa)', allowableForKey('tau', limits, fy).allowable],
            ['allowTorsion', 'Torsion Limit (MPa)', allowableForKey('torsion', limits, fy).allowable],
            ['allowVm', 'von Mises Limit (MPa)', allowableForKey('vm', limits, fy).allowable],
          ] as const).map(([key, label, effective]) => (
            <Field key={key} label={label} hint={`Effective: ${fmt(effective, 1)} MPa`}>
              <NumberInput
                value={limits[key] && limits[key]! > 0 ? limits[key]! : effective}
                onChange={(v) => setLimits({ code: 'Custom', [key]: v > 0 ? v : null })}
                min={0}
                step={10}
              />
            </Field>
          ))}
        </div>
        <p className="mt-2 text-3xs text-ink/55">
          Allowable stresses use the active model material&apos;s fy ({fy} MPa): Axial = {fAxial.toFixed(2)}·fy, Bending = {fBending.toFixed(2)}·fy, Shear &amp; Torsion = {fShear.toFixed(2)}·fy, von Mises = {fVm.toFixed(2)}·fy. On multi-material models, each component uses its own material&apos;s fy.
        </p>
      </div>

      {(() => {
        const ropt: ReportOptions = { ...DEFAULT_REPORT_OPTIONS, ...p.reportOptions };
        const setRopt = (patch: Partial<ReportOptions>) => s.setProject({ reportOptions: { ...ropt, ...patch } });
        const toggleField = (k: string) => {
          const cur = ropt.plotFields ?? DEFAULT_REPORT_OPTIONS.plotFields;
          const next = cur.includes(k) ? cur.filter((x) => x !== k) : [...cur, k];
          setRopt({ plotFields: next });
        };
        const sectionToggles: [keyof ReportOptions, string][] = [
          ['includeInputs', '1. Input Components, Materials & Load Cases'],
          ['includeGeometryDrawing', '2. Cross-Section Geometry Drawing'],
          ['includeGeometricProps', '3. Geometric Properties'],
          ['includePrincipalProps', '4. Principal Properties'],
          ['includeCompositeProps', '5. Composite / Transformed Properties'],
          ['includeTorsionShear', '6. Torsion, Warping & Shear'],
          ['includeStressSummary', '7a. Stress Check Summary & UC Table'],
          ['includeInducedForces', '7b. Induced Forces & Equilibrium'],
          ['includeStepwiseCalcs', '7c. Stepwise Stress Calculations'],
          ['includeStressPlots', '7d. FE Stress Contour Plots'],
          ['includeMeshQuality', '8. Finite Element Mesh Quality'],
          ['includeMethodology', '9. Methodology, Symbols & Assumptions'],
          ['includeWarnings', '10. Warnings & Limitations'],
        ];
        return (
          <div className="rounded border border-line bg-bg/40 p-3">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold uppercase tracking-wide text-navy">PDF Report Customization</span>
              <div className="flex items-center gap-2 text-3xs">
                <button type="button" className="text-teal hover:underline" onClick={() => setRopt({ ...DEFAULT_REPORT_OPTIONS })}>Reset Defaults</button>
              </div>
            </div>
            <div className="grid grid-cols-3 gap-x-3 gap-y-1">
              {sectionToggles.map(([k, label]) => (
                <label key={k} className="flex items-center gap-1.5 text-2xs text-ink">
                  <input
                    type="checkbox"
                    checked={Boolean(ropt[k])}
                    onChange={(e) => setRopt({ [k]: e.target.checked })}
                    className="accent-teal"
                  />
                  <span>{label}</span>
                </label>
              ))}
            </div>
            {ropt.includeStressPlots && (
              <div className="mt-2.5 border-t border-line pt-2">
                <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                  <span className="text-3xs font-semibold uppercase tracking-wide text-navy">Included Stress Plots &amp; Layout</span>
                  <div className="flex flex-wrap items-center gap-3 text-3xs">
                    <label className="flex items-center gap-1">
                      <input type="checkbox" checked={ropt.includeFeMeshPlot} onChange={(e) => setRopt({ includeFeMeshPlot: e.target.checked })} className="accent-teal" />
                      Include FE Mesh Plot
                    </label>
                    <label className="flex items-center gap-1">
                      <input type="checkbox" checked={ropt.showMeshOnPlots} onChange={(e) => setRopt({ showMeshOnPlots: e.target.checked })} className="accent-teal" />
                      Show Mesh Wireframe
                    </label>
                    <Select
                      className="!w-36"
                      value={String(ropt.plotColumns)}
                      onChange={(v) => setRopt({ plotColumns: v === '3' ? 3 : 2 })}
                      options={[
                        { value: '2', label: '2 Plots / Row (Large)' },
                        { value: '3', label: '3 Plots / Row (Compact)' },
                      ]}
                    />
                    <button type="button" className="text-teal hover:underline" onClick={() => setRopt({ plotFields: DEFAULT_REPORT_OPTIONS.plotFields })}>All</button>
                    <button type="button" className="text-ink/55 hover:underline" onClick={() => setRopt({ plotFields: [] })}>None</button>
                  </div>
                </div>
                <div className="grid grid-cols-4 gap-1">
                  {STRESS_FIELD_DEFS.slice(0, 11).map((d) => (
                    <label key={d.key} className="flex items-center gap-1 text-3xs text-ink/85">
                      <input
                        type="checkbox"
                        checked={(ropt.plotFields ?? []).includes(d.key)}
                        onChange={() => toggleField(d.key)}
                        className="accent-teal"
                      />
                      <span className="truncate">{d.shortLabel}</span>
                    </label>
                  ))}
                </div>
              </div>
            )}
          </div>
        );
      })()}
    </div>
  );
}

// ------------------------------------------------------------------ materials
function MaterialsModal() {
  const s = useStore();
  const p = s.project;
  const initialId = typeof s.modalData === 'string' ? s.modalData : p.referenceMaterialId;
  const [selectedId, setSelectedId] = useState<string>(
    p.materials.some((m) => m.id === initialId) ? initialId : p.materials[0]?.id ?? '',
  );
  const selected = p.materials.find((m) => m.id === selectedId) ?? p.materials[0];
  const limits = p.designLimits ?? { ...DEFAULT_DESIGN_LIMITS };

  const addNew = () => {
    const id = `user-${Date.now().toString(36)}`;
    s.addMaterial(makeCustomMaterial(id, `User Material ${p.materials.length + 1}`));
    setSelectedId(id);
  };

  const removeSelected = () => {
    if (!selected || p.materials.length <= 1) return;
    const next = p.materials.find((m) => m.id !== selected.id);
    s.removeMaterial(selected.id);
    if (next) setSelectedId(next.id);
  };

  return (
    <div className="grid grid-cols-[290px_1fr] gap-4">
      <div className="flex flex-col rounded border border-line">
        <div className="flex items-center justify-between border-b border-line bg-bg px-2.5 py-2">
          <span className="text-3xs font-semibold uppercase tracking-wide text-navy">Project Materials ({p.materials.length})</span>
          <Btn size="sm" variant="primary" onClick={addNew}>+ Add Custom</Btn>
        </div>
        <div className="max-h-[55vh] flex-1 divide-y divide-line/60 overflow-y-auto">
          {p.materials.map((m) => {
            const active = selected?.id === m.id;
            const inUse = p.components.some((c) => c.visible && c.materialId === m.id);
            const isRef = p.referenceMaterialId === m.id;
            return (
              <button
                key={m.id}
                type="button"
                onClick={() => setSelectedId(m.id)}
                className={`flex w-full items-center justify-between gap-2 px-2.5 py-2 text-left transition-colors hover:bg-accent/25 ${active ? 'bg-accent/40' : ''}`}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="h-3 w-3 shrink-0 rounded-sm border border-black/15" style={{ background: m.color }} />
                    <span className="truncate text-2xs font-semibold text-ink">{m.name}</span>
                  </div>
                  <div className="mt-0.5 pl-4.5 font-mono text-[10px] text-ink/55">
                    E = {fmt(m.E / 1000, 1)} GPa · fy = {fmt(m.fy, 0)} MPa
                  </div>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-0.5">
                  {isRef && <Pill tone="ok">Ref</Pill>}
                  {inUse && <Pill>Used</Pill>}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {selected ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-line bg-bg/50 px-3 py-2">
            <div className="flex items-center gap-2">
              <input
                type="color"
                value={selected.color}
                onChange={(e) => s.updateMaterial(selected.id, { color: e.target.value })}
                className="h-7 w-8 cursor-pointer rounded border border-line bg-white p-0.5"
                title="Material display colour"
              />
              <div>
                <div className="text-sm font-semibold text-navy">{selected.name}</div>
                <div className="text-3xs text-ink/55">{selected.builtin ? 'Built-in Grade' : 'Custom Material'}</div>
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              <Btn
                size="sm"
                disabled={p.referenceMaterialId === selected.id}
                onClick={() => s.commit({ referenceMaterialId: selected.id })}
              >
                {p.referenceMaterialId === selected.id ? 'Reference Material ✓' : 'Set as Reference'}
              </Btn>
              <Btn
                size="sm"
                variant="danger"
                disabled={p.materials.length <= 1}
                onClick={removeSelected}
                title={p.materials.length <= 1 ? 'At least one material must remain' : `Delete ${selected.name}`}
              >
                Delete Material
              </Btn>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3 rounded border border-line p-3">
            <div className="col-span-2">
              <Field label="Material Name">
                <TextInput value={selected.name} onChange={(name) => s.updateMaterial(selected.id, { name })} />
              </Field>
            </div>
            <Field label="Density ρ (kg/m³)">
              <NumberInput value={selected.density} min={1} step={50} suffix="kg/m³" onChange={(density) => s.updateMaterial(selected.id, { density })} />
            </Field>
            <Field label="Young's Modulus E (MPa)">
              <NumberInput
                value={selected.E}
                min={1}
                step={1000}
                suffix="MPa"
                onChange={(E) => s.updateMaterial(selected.id, { E, G: E / (2 * (1 + selected.nu)) })}
              />
            </Field>
            <Field label="Poisson's Ratio ν">
              <NumberInput
                value={selected.nu}
                min={0}
                step={0.01}
                onChange={(v) => {
                  const nu = Math.min(0.49, Math.max(0, v));
                  s.updateMaterial(selected.id, { nu, G: selected.E / (2 * (1 + nu)) });
                }}
              />
            </Field>
            <Field label="Shear Modulus G = E / 2(1+ν)" hint="Automatically derived from E and ν">
              <div className="rounded border border-line bg-bg px-2 py-1 font-mono text-2xs text-ink/80">
                {fmt(selected.G, 1)} MPa
              </div>
            </Field>
            <Field label="Yield Strength fy (MPa)">
              <NumberInput value={selected.fy} min={1} step={10} suffix="MPa" onChange={(fy) => s.updateMaterial(selected.id, { fy })} />
            </Field>
            <Field label="Ultimate Strength fu (MPa)">
              <NumberInput value={selected.fu} min={1} step={10} suffix="MPa" onChange={(fu) => s.updateMaterial(selected.id, { fu })} />
            </Field>
            <Field label="Governing Code Basis">
              <div className="rounded border border-line bg-bg px-2 py-1 font-mono text-2xs text-ink/80">
                {limits.code}
              </div>
            </Field>
            <div className="col-span-3">
              <Field label="Material Notes / Specification">
                <TextInput value={selected.note ?? ''} onChange={(note) => s.updateMaterial(selected.id, { note })} placeholder="Standard, grade, temperature, or design remarks…" />
              </Field>
            </div>
          </div>

          <div className="rounded border border-line bg-bg/40 p-3">
            <div className="mb-1.5 text-3xs font-semibold uppercase tracking-wide text-navy">
              Calculated Allowable Stresses for {selected.name} (fy = {fmt(selected.fy, 1)} MPa)
            </div>
            <div className="grid grid-cols-4 gap-2 font-mono text-2xs">
              {([
                ['Axial (σa)', allowableForKey('axial', limits, selected.fy)],
                ['Bending (σb)', allowableForKey('sigma', limits, selected.fy)],
                ['Shear / Torsion (τ)', allowableForKey('tau', limits, selected.fy)],
                ['von Mises (σvM)', allowableForKey('vm', limits, selected.fy)],
              ] as const).map(([label, res]) => (
                <div key={label} className="rounded border border-line bg-white p-2">
                  <div className="font-sans text-3xs text-ink/55">{label}</div>
                  <div className="text-sm font-semibold text-navy">{fmt(res.allowable, 1)} MPa</div>
                  <div className="text-[10px] text-ink/45">{res.basis}</div>
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------------ help
function HelpModal() {
  const [tab, setTab] = useState<'features' | 'mechanics' | 'example' | 'shortcuts'>('features');
  const tabs: [typeof tab, string][] = [
    ['features', '1. Features & How to Use'],
    ['mechanics', '2. Mechanics & Interpreting Results'],
    ['example', '3. Sample Problem (Hand vs Software)'],
    ['shortcuts', '4. Shortcuts & Limitations'],
  ];

  const comparisonRows: [string, string, string, string][] = [
    ['Cross-sectional area A', '9,080.00 mm²', '9,080.00 mm²', '0.000%'],
    ['Second moment Ixx', '145,226,693 mm⁴', '145,226,827 mm⁴', '0.000%'],
    ['Second moment Iyy', '21,355,667 mm⁴', '21,355,667 mm⁴', '0.000%'],
    ['Elastic / Plastic Zx', '968,178 / 1,088,360 mm³', '968,179 / 1,088,360 mm³', '0.000%'],
    ['Torsion constant J (thin-wall vs FE)', '635,467 mm⁴ (Σbt³/3)', '800,229 mm⁴ (FE warping)', 'Junction stiffening'],
    ['Direct axial stress σa = N/A', '−22.026 MPa', '−22.026 MPa', '0.000%'],
    ['Flexural extreme ±σbx (Mx = 80 kNm)', '±82.629 MPa', '±82.629 MPa', '0.000%'],
    ['Flexural extreme ±σby (My = 12 kNm)', '±56.191 MPa', '±56.191 MPa', '0.000%'],
    ['Resultant σeff max / min', '+116.794 / −160.847 MPa', '+116.794 / −160.847 MPa', '0.000%'],
    ['Peak vertical web shear τy,max', '33.724 MPa (V·Q / I·tw)', '33.724 MPa (node centroid)', '0.000%'],
    ['Bending X couple T_bx = −C_bx', '299.768 kN', '299.768 kN', '0.000%'],
    ['Net Force Equilibrium (T + C)', '+204.24 − 404.24 = −200.00 kN', '−200.00 kN (N = −200 kN)', '0.000%'],
    ['Peak effective shear / von Mises', '— (3D warping + shear)', '108.07 / 209.02 MPa', 'UC = 0.76 / 0.65 OK'],
  ];

  return (
    <div className="space-y-3 text-2xs leading-relaxed text-ink/80">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-line bg-bg/60 px-3 py-2">
        <div className="flex flex-wrap gap-1">
          {tabs.map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={() => setTab(k)}
              className={`rounded px-2.5 py-1 text-2xs font-medium transition-colors ${
                tab === k ? 'bg-navy text-white shadow-sm' : 'bg-white text-ink/75 border border-line hover:bg-accent/25'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-1.5">
          <a
            href="./Structwise_User_Manual.pdf"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 rounded bg-teal px-2.5 py-1 text-2xs font-semibold text-white hover:bg-teal/90"
          >
            Open Full User Manual (PDF) ↗
          </a>
          <a
            href="./Structwise_User_Manual.pdf"
            download="Structwise_User_Manual.pdf"
            className="inline-flex items-center rounded border border-line bg-white px-2 py-1 text-2xs font-medium text-navy hover:bg-bg"
          >
            Download PDF
          </a>
        </div>
      </div>

      {tab === 'features' && (
        <div className="space-y-3">
          <div className="rounded border border-teal/30 bg-teal/5 px-3 py-2">
            <strong className="text-navy">Quick Workflow:</strong>{' '}
            (1) Build or import cross-section geometry on the <strong>Left Sidebar</strong> →{' '}
            (2) Position, align, group, edit dimensions &amp; apply Booleans on the <strong>Canvas &amp; Right Pane</strong> →{' '}
            (3) Configure materials / composite modular ratio &amp; design limits →{' '}
            (4) Select element type (T3/Q4) &amp; click <strong>Run Analysis</strong> →{' '}
            (5) Inspect <strong>Stress Analysis / FEA Preview</strong> &amp; export custom <strong>PDF / Excel / CSV / DXF</strong> reports.
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div className="rounded border border-line bg-bg/40 p-2">
              <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-navy">Fig 1 · Axes, Centroid &amp; Shear Centre</div>
              <svg viewBox="0 0 320 190" className="w-full rounded border border-line/60 bg-[#FBFCFE]">
                <defs>
                  <pattern id="sw-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                    <line x1="0" y1="0" x2="0" y2="6" stroke="#1F7A8C" strokeWidth="1" strokeOpacity="0.25" />
                  </pattern>
                  <marker id="arr-navy" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">
                    <path d="M0,1 L7,4 L0,7 z" fill="#022B3A" />
                  </marker>
                  <marker id="arr-purp" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="5" markerHeight="5" orient="auto">
                    <path d="M0,1 L7,4 L0,7 z" fill="#7B3FA0" />
                  </marker>
                </defs>
                {/* Engineering grid */}
                <path d="M40,0 V164 M80,0 V164 M120,0 V164 M160,0 V164 M200,0 V164 M240,0 V164 M280,0 V164 M0,30 H320 M0,60 H320 M0,90 H320 M0,120 H320 M0,150 H320" stroke="#EEF2F7" strokeWidth="0.8" />
                {/* Filleted C-Channel cross-section */}
                <path
                  d="M126,32 H204 Q207,32 207,35 V42 Q207,46 203,46 H148 Q140,46 140,54 V126 Q140,134 148,134 H203 Q207,134 207,138 V145 Q207,148 204,148 H126 Z"
                  fill="url(#sw-hatch)"
                  stroke="#1F7A8C"
                  strokeWidth="1.6"
                  strokeLinejoin="round"
                />
                {/* Centroidal axes */}
                <line x1="42" y1="90" x2="294" y2="90" stroke="#64748B" strokeWidth="0.9" strokeDasharray="8 3 2 3" />
                <line x1="154" y1="16" x2="154" y2="158" stroke="#64748B" strokeWidth="0.9" strokeDasharray="8 3 2 3" />
                {/* Positive coordinate & moment vectors */}
                <line x1="154" y1="90" x2="292" y2="90" stroke="#022B3A" strokeWidth="1.4" markerEnd="url(#arr-navy)" />
                <text x="248" y="83" fontSize="9.5" fill="#022B3A" fontWeight="700">+x (+My)</text>
                <line x1="154" y1="90" x2="154" y2="14" stroke="#022B3A" strokeWidth="1.4" markerEnd="url(#arr-navy)" />
                <text x="160" y="22" fontSize="9.5" fill="#022B3A" fontWeight="700">+y (+Mx tens.)</text>
                {/* Shear centre S and eccentricity e0 */}
                <line x1="88" y1="70" x2="88" y2="122" stroke="#7B3FA0" strokeWidth="0.8" strokeDasharray="2 2" />
                <line x1="133" y1="70" x2="133" y2="122" stroke="#94A3B8" strokeWidth="0.8" strokeDasharray="2 2" />
                <line x1="88" y1="116" x2="133" y2="116" stroke="#7B3FA0" strokeWidth="1" />
                <text x="104" y="112" fontSize="8.5" fill="#7B3FA0" fontWeight="600">e₀</text>
                <path d="M74,80 A17,17 0 1,1 77,102" fill="none" stroke="#7B3FA0" strokeWidth="1.3" markerEnd="url(#arr-purp)" />
                <text x="32" y="70" fontSize="8.5" fill="#7B3FA0" fontWeight="700">+T (CCW)</text>
                <circle cx="88" cy="90" r="3.4" fill="#7B3FA0" stroke="#FFFFFF" strokeWidth="1" />
                <text x="58" y="106" fontSize="9" fill="#7B3FA0" fontWeight="700">S (xs,ys)</text>
                {/* Centroid G */}
                <circle cx="154" cy="90" r="3.6" fill="#B45309" stroke="#FFFFFF" strokeWidth="1" />
                <text x="161" y="103" fontSize="9.5" fill="#B45309" fontWeight="700">G (cx, cy)</text>
                {/* Footer banner */}
                <rect x="0" y="164" width="320" height="26" fill="#F1F5F9" />
                <line x1="0" y1="164" x2="320" y2="164" stroke="#DCE3EC" strokeWidth="1" />
                <text x="10" y="180" fontSize="8.5" fill="#0F766E" fontWeight="600">+N tension · +Mx tension @ +y · +My tension @ +x</text>
              </svg>
            </div>

            <div className="rounded border border-line bg-bg/40 p-2">
              <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-navy">Fig 2 · Auto-Snap, Fillet &amp; Measure (M)</div>
              <svg viewBox="0 0 320 190" className="w-full rounded border border-line/60 bg-[#FBFCFE]">
                <defs>
                  <marker id="arr-amb" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="5" markerHeight="5" orient="auto">
                    <path d="M0,1 L7,4 L0,7 z" fill="#D97706" />
                  </marker>
                  <marker id="arr-amb-rev" viewBox="0 0 8 8" refX="1" refY="4" markerWidth="5" markerHeight="5" orient="auto">
                    <path d="M8,1 L1,4 L8,7 z" fill="#D97706" />
                  </marker>
                </defs>
                {/* CAD Grid */}
                <path d="M32,0 V164 M64,0 V164 M96,0 V164 M128,0 V164 M160,0 V164 M192,0 V164 M224,0 V164 M256,0 V164 M288,0 V164 M0,32 H320 M0,64 H320 M0,96 H320 M0,128 H320" stroke="#EEF2F7" strokeWidth="0.8" />
                {/* Left: Plate snap & fillet */}
                <path d="M22,52 H122 Q138,52 138,68 V136 H108 V80 H22 Z" fill="rgba(31,122,140,0.18)" stroke="#1F7A8C" strokeWidth="1.5" />
                <rect x="22" y="34" width="84" height="18" fill="rgba(14,165,233,0.18)" stroke="#0284C7" strokeWidth="1.5" />
                {/* Alignment guide & Snap glyphs */}
                <line x1="22" y1="16" x2="22" y2="148" stroke="#10B981" strokeWidth="1" strokeDasharray="4 2" />
                <rect x="18.5" y="48.5" width="7" height="7" fill="#FFFFFF" stroke="#10B981" strokeWidth="1.6" />
                <text x="30" y="25" fontSize="8" fill="#059669" fontWeight="700">□ Node · Align</text>
                <polygon points="64,47 59.5,55 68.5,55" fill="#FFFFFF" stroke="#10B981" strokeWidth="1.5" />
                <text x="53" y="66" fontSize="8" fill="#059669" fontWeight="600">△ Mid</text>
                <polygon points="108,108 112.5,112 108,116 103.5,112" fill="#FFFFFF" stroke="#0EA5E9" strokeWidth="1.5" />
                <text x="72" y="115" fontSize="8" fill="#0284C7" fontWeight="600">◇ Edge</text>
                {/* Fillet R callout */}
                <line x1="122" y1="68" x2="133" y2="57" stroke="#D97706" strokeWidth="1.2" markerEnd="url(#arr-amb)" />
                <text x="115" y="46" fontSize="8.5" fill="#B45309" fontWeight="700">Fillet R</text>

                {/* Divider */}
                <line x1="158" y1="10" x2="158" y2="154" stroke="#DCE3EC" strokeWidth="1" />

                {/* Right: Unified Lines Measure (Distance + Angle + Extension Lines) */}
                <line x1="176" y1="136" x2="274" y2="136" stroke="#7C3AED" strokeWidth="2.4" />
                <line x1="196" y1="66" x2="256" y2="108" stroke="#0EA5E9" strokeWidth="2.4" />
                {/* Dashed extension lines to true intersection (296,136) */}
                <line x1="274" y1="136" x2="306" y2="136" stroke="#7C3AED" strokeWidth="1.2" strokeDasharray="4 2" />
                <line x1="256" y1="108" x2="304" y2="141.6" stroke="#0EA5E9" strokeWidth="1.2" strokeDasharray="4 2" />
                {/* Angle arc (radius 24 around 296,136 from 180° to 215°) */}
                <path d="M272,136 A24,24 0 0,1 276.3,122.2" fill="none" stroke="#0EA5E9" strokeWidth="1.6" />
                <circle cx="296" cy="136" r="2.2" fill="#0EA5E9" />
                <text x="275" y="115" fontSize="9.5" fill="#0284C7" fontWeight="700">θ</text>
                {/* Perpendicular distance witness line + ticks */}
                <line x1="250" y1="108" x2="262" y2="108" stroke="#D97706" strokeWidth="1" />
                <line x1="250" y1="136" x2="262" y2="136" stroke="#D97706" strokeWidth="1" />
                <line x1="256" y1="110" x2="256" y2="134" stroke="#D97706" strokeWidth="1.3" markerStart="url(#arr-amb-rev)" markerEnd="url(#arr-amb)" />
                <text x="242" y="126" fontSize="9.5" fill="#B45309" fontWeight="700">d</text>
                <text x="174" y="25" fontSize="8.5" fill="#5B21B6" fontWeight="700">Measure (M): Lines / Nodes</text>

                {/* Footer banner */}
                <rect x="0" y="164" width="320" height="26" fill="#F1F5F9" />
                <line x1="0" y1="164" x2="320" y2="164" stroke="#DCE3EC" strokeWidth="1" />
                <text x="10" y="180" fontSize="8.5" fill="#022B3A" fontWeight="600">1 Obj · 2 Node · 3 Edge · Viewport Snap ▾ · Lines</text>
              </svg>
            </div>

            <div className="rounded border border-line bg-bg/40 p-2">
              <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-navy">Fig 3 · Stress Couple, Shear Flow &amp; UC</div>
              <svg viewBox="0 0 320 190" className="w-full rounded border border-line/60 bg-[#FBFCFE]">
                <defs>
                  <marker id="arr-red" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="5" markerHeight="5" orient="auto">
                    <path d="M0,1 L7,4 L0,7 z" fill="#DC2626" />
                  </marker>
                  <marker id="arr-blue" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="5" markerHeight="5" orient="auto">
                    <path d="M0,1 L7,4 L0,7 z" fill="#2563EB" />
                  </marker>
                  <marker id="arr-z1" viewBox="0 0 8 8" refX="1" refY="4" markerWidth="5" markerHeight="5" orient="auto">
                    <path d="M8,1 L1,4 L8,7 z" fill="#022B3A" />
                  </marker>
                  <marker id="arr-z2" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="5" markerHeight="5" orient="auto">
                    <path d="M0,1 L7,4 L0,7 z" fill="#022B3A" />
                  </marker>
                </defs>
                {/* Projection guide lines */}
                <line x1="18" y1="26" x2="298" y2="26" stroke="#E2E8F0" strokeWidth="0.9" strokeDasharray="3 2" />
                <line x1="14" y1="84" x2="298" y2="84" stroke="#64748B" strokeWidth="1" strokeDasharray="5 2" />
                <line x1="18" y1="142" x2="298" y2="142" stroke="#E2E8F0" strokeWidth="0.9" strokeDasharray="3 2" />
                {/* Filleted I-Section on left */}
                <path
                  d="M22,26 H70 V36 H53 Q50,36 50,40 V128 Q50,132 53,132 H70 V142 H22 V132 H39 Q42,132 42,128 V40 Q42,36 39,36 H22 Z"
                  fill="rgba(31,122,140,0.22)"
                  stroke="#1F7A8C"
                  strokeWidth="1.4"
                />
                <text x="15" y="81" fontSize="8" fill="#475569" fontWeight="700">N.A.</text>

                {/* Normal stress distribution sigma_eff */}
                <polygon points="144,84 196,26 144,26" fill="rgba(220,38,38,0.20)" stroke="#DC2626" strokeWidth="1.4" />
                <polygon points="144,84 96,142 144,142" fill="rgba(37,99,235,0.20)" stroke="#2563EB" strokeWidth="1.4" />
                <line x1="144" y1="20" x2="144" y2="148" stroke="#022B3A" strokeWidth="1.1" />
                <text x="128" y="15" fontSize="8.5" fill="#022B3A" fontWeight="700">σ_eff(y)</text>
                {/* Stress resultant vectors +T and -C */}
                <line x1="144" y1="45" x2="180" y2="45" stroke="#DC2626" strokeWidth="1.6" markerEnd="url(#arr-red)" />
                <text x="184" y="48" fontSize="9" fill="#DC2626" fontWeight="700">+T</text>
                <line x1="144" y1="123" x2="112" y2="123" stroke="#2563EB" strokeWidth="1.6" markerEnd="url(#arr-blue)" />
                <text x="90" y="126" fontSize="9" fill="#2563EB" fontWeight="700">−C</text>

                {/* Lever arm z dimension */}
                <line x1="196" y1="45" x2="218" y2="45" stroke="#94A3B8" strokeWidth="0.9" strokeDasharray="2 2" />
                <line x1="144" y1="123" x2="218" y2="123" stroke="#94A3B8" strokeWidth="0.9" strokeDasharray="2 2" />
                <line x1="213" y1="47" x2="213" y2="121" stroke="#022B3A" strokeWidth="1.2" markerStart="url(#arr-z1)" markerEnd="url(#arr-z2)" />
                <text x="218" y="81" fontSize="9.5" fill="#022B3A" fontWeight="700">z</text>
                <text x="196" y="95" fontSize="8" fill="#0F766E" fontWeight="600">M=T·z</text>

                {/* Right: Jourawski parabolic shear profile tau(y) */}
                <line x1="250" y1="20" x2="250" y2="148" stroke="#022B3A" strokeWidth="1.1" />
                <text x="242" y="15" fontSize="8.5" fill="#0F766E" fontWeight="700">τ(y) = VQ/Ib</text>
                <path
                  d="M250,26 L256,36 L274,36 Q308,84 274,132 L256,132 L250,142 Z"
                  fill="rgba(15,118,110,0.18)"
                  stroke="#0F766E"
                  strokeWidth="1.4"
                />
                <text x="278" y="81" fontSize="8" fill="#0F766E" fontWeight="700">τ_max</text>

                {/* Footer banner */}
                <rect x="0" y="164" width="320" height="26" fill="#F1F5F9" />
                <line x1="0" y1="164" x2="320" y2="164" stroke="#DCE3EC" strokeWidth="1" />
                <text x="10" y="180" fontSize="8.5" fill="#022B3A" fontWeight="600">T + C = N · σ_vM = √(σ² + 3τ²) · UC = |σ|/σ_allow ≤ 1.0</text>
              </svg>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="rounded border border-line p-2.5 space-y-1.5">
              <h4 className="text-xs font-semibold text-navy">Geometry Building &amp; Database</h4>
              <ul className="ml-4 list-disc space-y-1">
                <li><strong>18 Section Templates:</strong> Rectangle, Square, Hollow RHS/SHS, Circle, CHS, I-Beam/Wide Flange (<code>r₁</code>, <code>r₂</code>, flange slope <code>α</code>), T-Beam, Equal/Unequal/Double Angle, Channel, Double Channel, Bulb Plate (<code>A</code>, <code>t</code>, <code>d</code>, <code>r₁</code>, <code>r₂</code>), Triangle, Rhombus, Parallelogram, Box Girder.</li>
                <li><strong>Standard Section Database (4,003 sections):</strong> Bundled AISC v15.0 (2,091), EN (1,792), and IS 808 (120) with case-insensitive search, table header sorting, 50-row pagination, cross-section thickness preview, and CSV/JSON import.</li>
                <li><strong>Freehand, Polygon, Path &amp; DXF:</strong> Press <strong>D</strong> to sketch shapes directly (auto-recognized as circle, square, rect, rhombus, parallelogram, angle, or plate), paste vertex tables (toggle <em>Global / Relative</em> via <strong>Shift+Alt</strong>), trace open thickness paths, or import/export DXF.</li>
                <li><strong>7 Built-Up Presets:</strong> One-click Double I, Plate Girder, 4-Plate Box, Cellular Beam, Star Column, Crane Girder, and RCC Beam.</li>
              </ul>
            </div>
            <div className="rounded border border-line p-2.5 space-y-1.5">
              <h4 className="text-xs font-semibold text-navy">Editing, Materials, Loads &amp; Exports</h4>
              <ul className="ml-4 list-disc space-y-1">
                <li><strong>Geometry Operations, Fillet/Chamfer &amp; Alignment:</strong> Union, Intersection, Difference (1st selected = base), Exclude, Split, Flip X/Y, Group (<strong>Ctrl+G</strong>), MS Office-style 6-way Align, and corner <strong>Fillet / Chamfer</strong> (select a vertex in Node mode <strong>2</strong>, or <strong>Shift+Click</strong> two adjacent edges in Edge mode <strong>3</strong>).</li>
                <li><strong>Smart Viewport Auto-Snap &amp; Lineweight:</strong> Auto-detects <strong>Nodes</strong>, <strong>Midpoints</strong>, <strong>Edges</strong>, <strong>Centroid &amp; Origin</strong>, <strong>X/Y Align</strong>, and visible <strong>Grid</strong> strictly inside the current viewport (configure targets via top-bar <strong>Snap ▾</strong> or <em>Canvas display</em>). Adjust stroke thickness anytime using the bottom-right <strong>Lines</strong> (<code>Thin / Norm / Thick</code>) HUD control.</li>
                <li><strong>Measure Tool (M):</strong> Supports <strong>Auto</strong>, <strong>Nodes</strong> (<code>Δx</code>, <code>Δy</code>, <code>L</code>, angle), and <strong>Lines</strong> (distance <code>d⊥ / d</code> and angle <code>θ</code> between any parallel, intersecting, or skew edges with dashed extension lines &amp; live preview).</li>
                <li><strong>Inline Dimension Math:</strong> Click any canvas dimension pill (<code>b</code>, <code>h</code>, <code>tf</code>, <code>tw</code>, <code>r₁</code>, <code>r₂</code>, center-to-center <code>x₀/y₀</code>, <code>Δx/Δy</code>) or numeric field and type expressions like <code>200+50</code>, <code>(300-24)/2</code>, <code>sqrt(2)*50</code>.</li>
                <li><strong>Multi-Material Composite &amp; Design Limits:</strong> Enable <em>Multi-Material (Transformed)</em> for <code>n = E/E_ref</code> scaling; configure custom materials (<code>Materials</code> modal) and reduction factors (<code>0.60·fy</code> axial, <code>0.66·fy</code> bending, <code>0.40·fy</code> shear/torsion, <code>0.90·fy</code> von Mises) in <em>Project Settings</em>.</li>
                <li><strong>Meshing, Load Cases &amp; Exports:</strong> T3 Triangular or Q4 Quadrilateral mesh with boundary refinement; unlimited Load Cases (<code>+ / −</code>); customizable Jet-contour <strong>PDF Report</strong>, <strong>Excel (.xlsx)</strong>, <strong>CSV</strong>, <strong>DXF</strong>, and <strong>JSON</strong>.</li>
              </ul>
            </div>
          </div>
        </div>
      )}

      {tab === 'mechanics' && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div className="rounded border border-line p-2.5 space-y-1.5">
              <h4 className="text-xs font-semibold text-navy">Geometric, Principal &amp; Plastic Equations</h4>
              <ul className="ml-4 list-disc space-y-1">
                <li><strong>Green&apos;s Theorem Boundary Integrals:</strong> Area <code>A = ½ Σ(x_i y_{'{i+1}'} − x_{'{i+1}'} y_i)</code>, Centroid <code>(x̄, ȳ)</code>, and centroid-shifted inertias <code>I_xx, I_yy, I_xy</code> are exact for arbitrary polygons with holes.</li>
                <li><strong>Principal Moments &amp; Angle:</strong> <code>I_{'{1,2}'} = (I_x+I_y)/2 ± √[((I_x−I_y)/2)² + I_{'{xy}'}²]</code>, <code>tan(2α) = −2 I_{'{xy}'} / (I_x − I_y)</code>. Check invariant: <code>I_1 + I_2 = I_x + I_y</code>.</li>
                <li><strong>Plastic Neutral Axis (PNA) &amp; Moduli:</strong> Equal-area cut found by bisection (<code>A_above = A_below = A/2</code>); <code>Z = Σ |∫ y dA|</code> about the PNA gives full plastic capacity <code>M_p = f_y · Z</code>.</li>
                <li><strong>Transformed Composite Section:</strong> For component <em>i</em> with modulus <code>E_i</code> and modular ratio <code>n_i = E_i / E_ref</code>: <code>A* = Σ n_i A_i</code>, <code>I* = Σ n_i(I_i + A_i d_i²)</code>, and component stress scales as <code>σ_i = n_i · σ_ref</code>.</li>
              </ul>
            </div>
            <div className="rounded border border-line p-2.5 space-y-1.5">
              <h4 className="text-xs font-semibold text-navy">Finite Element Torsion, Warping &amp; Shear</h4>
              <ul className="ml-4 list-disc space-y-1">
                <li><strong>Saint-Venant Warping FE:</strong> Solves <code>∇²w = 0</code> on the T3/Q4 mesh with natural Neumann B.C. <code>∂w/∂n = y·n_x − x·n_y</code> via Jacobi-CG. Exact on hollow/multiply-connected sections (never assumes <code>J ≈ J_p</code>).</li>
                <li><strong>Torsion &amp; Warping Constants:</strong> <code>J = ∫(x² + y² + x·∂w/∂y − y·∂w/∂x) dA</code>; shear centre <code>(x_s, y_s)</code> from orthogonality; warping constant <code>C_w = ∫ w² dA</code> about shear centre.</li>
                <li><strong>Transverse Shear (Jourawski Strips):</strong> <code>τ_y = V_y · Q_x(y) / (I_x · b(y))</code> and <code>τ_x = V_x · Q_y(x) / (I_y · h(x))</code>; shear areas <code>A_{'{sx}'}, A_{'{sy}'}</code> from strain energy (exact: <code>5/6·A</code> rectangle, <code>0.9·A</code> circle).</li>
                <li><strong>Torsional Shear:</strong> <code>τ_T = (|T| / J) · |∇w + r_⊥|</code> directly captures peak shear at re-entrant fillets &amp; junctions.</li>
              </ul>
            </div>
          </div>

          <div className="rounded border border-line p-2.5 space-y-1.5">
            <h4 className="text-xs font-semibold text-navy">How to Interpret Every Stress Field &amp; Result</h4>
            <div className="grid grid-cols-2 gap-x-4 gap-y-1">
              <div><strong>• Direct axial (σ_a = N/A):</strong> Uniform tension (+) or compression (−) due to axial force <code>N</code> alone.</div>
              <div><strong>• Flexural bending X (σ_bx) &amp; Y (σ_by):</strong> General unsymmetric matrix <code>[I_x I_xy; I_xy I_y]·[b a]ᵀ = [M_x M_y]ᵀ</code>; <code>σ_bx = b·y</code>, <code>σ_by = a·x</code>.</div>
              <div><strong>• Effective axial (σ_eff = σ_a + σ_bx + σ_by):</strong> Resultant normal stress; split into <strong>Tensile (σ_t ≥ 0)</strong> and <strong>Compressive (σ_c ≤ 0)</strong> zones.</div>
              <div><strong>• Induced Forces &amp; Couple (T, C, z):</strong> Integrating <code>∫σ_eff dA</code> gives Net Tension <code>+T</code>, Net Compression <code>−C</code>, and lever arm <code>z</code>. Check equilibrium: <code>T + C = N</code>.</div>
              <div><strong>• Shear along X (τ_x), Y (τ_y) &amp; Torsion (τ_T):</strong> Pure shear components combined into <strong>Effective shear</strong> <code>τ_eff = √(τ_x² + τ_y² + τ_T²)</code>.</div>
              <div><strong>• Equivalent von Mises &amp; UC Check:</strong> <code>σ_vM = √(σ_eff² + 3·τ_eff²)</code>; Utilization Check <code>UC = Peak |stress| / Allowable ≤ 1.0</code>.</div>
            </div>
            <div className="mt-1 rounded bg-bg px-2.5 py-1.5 text-3xs text-ink/70">
              <strong>Reading FEA Plots &amp; Mesh Quality:</strong> Blue→Red Jet colorbar maps minimum to maximum node values; dashed black line shows the active Neutral Axis (<code>σ_eff = 0</code>); red/blue dots mark Net <code>+T</code> and <code>−C</code> centroids. Target <strong>Area Error &lt; 0.5%</strong>, refine element size if <em>Minimum Angle &lt; 15°</em> or peak shear is near thin corners.
            </div>
          </div>
        </div>
      )}

      {tab === 'example' && (
        <div className="space-y-2.5">
          <div className="rounded border border-teal/30 bg-bg/60 p-2.5">
            <div className="font-semibold text-navy">Benchmark Problem: Welded I-Beam (b = 200 mm, h = 300 mm, t_w = 10 mm, t_f = 16 mm, r = 0 mm)</div>
            <div className="mt-0.5 text-3xs text-ink/75">
              Material: Structural Steel S355 (<code>fy = 355 MPa</code>, Allowable factors <code>0.60 / 0.66 / 0.40 / 0.90</code>) ·
              Load Case: <code>N = −200 kN</code>, <code>M_x = +80 kNm</code>, <code>M_y = +12 kNm</code>, <code>V_x = 40 kN</code>, <code>V_y = 90 kN</code>, <code>T = 4 kNm</code> · Mesh: T3 8 mm refined (525 nodes, 794 tri).
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 text-3xs">
            <div className="rounded border border-line p-2 space-y-1 font-mono">
              <div className="font-sans text-2xs font-semibold text-navy">Step-by-Step Hand Calculation</div>
              <div>1. A = 2(200×16) + 10×268 = <strong>9,080.0 mm²</strong></div>
              <div>2. I_xx = 2[200·16³/12 + 3200·142²] + 10·268³/12 = <strong>145.227×10⁶ mm⁴</strong></div>
              <div>3. I_yy = 2(16·200³/12) + 268·10³/12 = <strong>21.356×10⁶ mm⁴</strong></div>
              <div>4. Z_x = 2(3200·142 + 1340·67) = <strong>1,088,360 mm³</strong></div>
              <div>5. J_tw = (2·200·16³ + 268·10³)/3 = 635,467 mm⁴ (FE: <strong>800,229 mm⁴</strong>)</div>
              <div>6. σ_a = −200,000 / 9,080 = <strong>−22.026 MPa</strong></div>
              <div>7. σ_bx = ±(80×10⁶ × 150) / 145.227×10⁶ = <strong>±82.629 MPa</strong></div>
              <div>8. σ_by = ±(12×10⁶ × 100) / 21.356×10⁶ = <strong>±56.191 MPa</strong></div>
              <div>9. σ_eff(+100,+150) = −22.026 + 82.629 + 56.191 = <strong>+116.794 MPa</strong></div>
              <div>10. σ_eff(−100,−150) = −22.026 − 82.629 − 56.191 = <strong>−160.847 MPa</strong></div>
              <div>11. τ_y,max = 90,000 × 544,180 / (145.227×10⁶ × 10) = <strong>33.724 MPa</strong></div>
              <div>12. T_bx = (80×10⁶ / 145.227×10⁶) × 544,180 = <strong>299.768 kN</strong></div>
            </div>

            <div className="rounded border border-line overflow-hidden">
              <table className="w-full border-collapse text-3xs">
                <thead className="bg-navy text-white">
                  <tr>
                    <th className="px-2 py-1 text-left">Quantity</th>
                    <th className="px-2 py-1 text-right">Hand Calc</th>
                    <th className="px-2 py-1 text-right">Structwise</th>
                    <th className="px-2 py-1 text-right">Note / Diff</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line/60 font-mono">
                  {comparisonRows.map(([q, h, sVal, n]) => (
                    <tr key={q} className="hover:bg-bg/50">
                      <td className="px-2 py-0.5 font-sans text-ink/85">{q}</td>
                      <td className="px-2 py-0.5 text-right">{h}</td>
                      <td className="px-2 py-0.5 text-right text-navy font-semibold">{sVal}</td>
                      <td className="px-2 py-0.5 text-right text-emerald-700">{n}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="rounded border border-line bg-bg/40 p-2 text-3xs">
            <strong>Composite Verification (RCC Beam 300×500 M30 Concrete + 3×Ø20 S355 Rebar):</strong>{' '}
            Modular ratio <code>n = 200,000 / 27,386 = 7.3030</code>. Subtracting rebar holes (<code>A_s = 941.0 mm²</code>, <code>A_c = 149,059 mm²</code>):{' '}
            Hand <code>A* = 149,059 + 7.3030×941 = 155,931 mm²</code>, <code>ȳ* = −7.61 mm</code>, <code>I_xx* = 3.3534×10⁹ mm⁴</code> — matches Structwise composite output identically (0.00%).
          </div>
        </div>
      )}

      {tab === 'shortcuts' && (
        <div className="grid grid-cols-2 gap-3">
          <div className="rounded border border-line p-2.5 space-y-1.5">
            <h4 className="text-xs font-semibold text-navy">Keyboard &amp; Mouse Controls</h4>
            <ul className="ml-4 list-disc space-y-1">
              <li><strong>V / D / M / H:</strong> Select, Freehand Draw, Measure, Pan tools (<code>Esc</code> resets tool or clears selection).</li>
              <li><strong>1 / 2 / 3 or Right-Click:</strong> Switch between <strong>Object</strong>, <strong>Node / Vertex</strong>, and <strong>Edge / Thickness</strong> modes (<strong>Shift+Right-Click</strong> cycles directly; right-drag pans; <strong>Shift+Click</strong> adjacent edges or double-click a node to Fillet/Chamfer).</li>
              <li><strong>Wheel / Space+Drag / Middle-Drag:</strong> Cursor-centered zoom &amp; smooth pan; <strong>Ctrl+Plus / Minus / 0</strong> zoom &amp; fit; bottom-right <strong>Lines</strong> adjusts Thin/Thick stroke weight.</li>
              <li><strong>Viewport Auto-Snap (Snap ▾):</strong> Auto-detects viewport-visible nodes (<code>□</code>), midpoints (<code>△</code>), edges (<code>◇</code>), centroid/origin (<code>⊙</code>), X/Y align, and visible grid (<code>+</code>); hold <code>Alt</code> to bypass snap.</li>
              <li><strong>Shift+Alt:</strong> Toggle <strong>Global / Relative</strong> coordinates &amp; dimensioning (hold <code>Alt</code> to peek opposite mode).</li>
              <li><strong>Ctrl+A / G / Shift+G / D / C / X / V:</strong> Select all, Group, Ungroup, Duplicate, Copy, Cut, Paste.</li>
              <li><strong>F2 / F1 / Ctrl+S / Ctrl+P / Ctrl+Z / Ctrl+Y:</strong> Rename item, Help, Save JSON, Export PDF, Undo/Redo.</li>
              <li><strong>Arrow Keys / Delete:</strong> Nudge selection (<code>Shift</code> 1 mm, <code>Ctrl</code> 5× grid) / Delete selection.</li>
            </ul>
          </div>
          <div className="rounded border border-line p-2.5 space-y-1.5">
            <h4 className="text-xs font-semibold text-navy">Math Inputs, Verification &amp; Scope Limits</h4>
            <ul className="ml-4 list-disc space-y-1">
              <li><strong>Expression Inputs:</strong> Every dimension box and canvas pill evaluates arithmetic (<code>+ − * / ^</code>, parentheses) &amp; math functions (<code>sqrt</code>, <code>sin</code>, <code>cos</code>, <code>tan</code>, <code>pi</code>). Leading <code>=</code> is optional.</li>
              <li><strong>In-App Verification Suite:</strong> Click the flask icon in the top bar anytime to run 9 live benchmarks (44 closed-form &amp; FE checks) with computed vs. expected error percentages.</li>
              <li><strong>Cross-Section Scope Only:</strong> Member global buckling, lateral-torsional stability, plate local buckling, and connection bolts/welds are outside cross-sectional analysis scope.</li>
              <li><strong>Database Approximations:</strong> Bundled steel outlines generate simplified root fillets/tapers; compare the displayed <em>Published vs. Computed</em> columns when importing sections.</li>
              <li><strong>Shear &amp; Composite Assumptions:</strong> Transformed section assumes linear-elastic strain compatibility (no slip); transverse shear uses Jourawski strips without shear-lag modeling.</li>
            </ul>
          </div>
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ verification
function VerifyModal() {
  const [includeFEM, setIncludeFEM] = useState(true);
  const [meshSize, setMeshSize] = useState(6);
  const [cases, setCases] = useState<VerifyCase[] | null>(null);
  const [busy, setBusy] = useState(false);

  const run = () => {
    setBusy(true);
    setTimeout(() => {
      try {
        setCases(runVerification({ includeFEM, meshSize }));
      } finally {
        setBusy(false);
      }
    }, 40);
  };

  useEffect(() => {
    run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const total = cases?.reduce((n, c) => n + c.checks.length, 0) ?? 0;
  const passed = cases?.reduce((n, c) => n + c.checks.filter((k) => k.pass).length, 0) ?? 0;

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-3">
        <label className="flex items-center gap-1 text-2xs">
          <input type="checkbox" checked={includeFEM} onChange={(e) => setIncludeFEM(e.target.checked)} className="accent-teal" />
          include finite element checks (J, shear centre)
        </label>
        <div className="w-32">
          <NumberInput value={meshSize} onChange={setMeshSize} min={1} step={1} suffix="mm" />
        </div>
        <Btn onClick={run} disabled={busy}>{busy ? 'Running…' : 'Run again'}</Btn>
        {cases && <Pill tone={passed === total ? 'ok' : 'error'}>{passed}/{total} checks pass</Pill>}
      </div>
      <p className="text-3xs leading-snug text-ink/55">
        Each case builds geometry, runs the real engine and compares the result with an independently evaluated closed-form solution. Nothing is compared against a stored number produced by the same code.
      </p>
      <div className="space-y-1">
        {cases?.map((c) => (
          <div key={c.id} className="rounded border border-line">
            <div className="flex items-center justify-between border-b border-line bg-bg px-2 py-1">
              <div>
                <span className="text-2xs font-semibold text-ink">{c.name}</span>
                <span className="ml-2 text-3xs text-ink/50">{c.reference}</span>
              </div>
              <Pill tone={c.pass ? 'ok' : 'error'}>{c.pass ? 'pass' : 'fail'}</Pill>
            </div>
            <table className="w-full text-3xs">
              <thead className="text-ink/45">
                <tr>
                  <th className="px-2 py-0.5 text-left">Check</th>
                  <th className="px-2 py-0.5 text-right">Computed</th>
                  <th className="px-2 py-0.5 text-right">Reference</th>
                  <th className="px-2 py-0.5 text-right">Error</th>
                  <th className="px-2 py-0.5 text-right">Tolerance</th>
                  <th className="px-2 py-0.5 text-right">Unit</th>
                </tr>
              </thead>
              <tbody className="font-mono">
                {c.checks.map((k) => (
                  <tr key={k.key} className={k.pass ? '' : 'bg-red-50'}>
                    <td className="px-2 py-0.5 font-sans text-ink/70">{k.label}</td>
                    <td className="px-2 py-0.5 text-right">{fmt(k.computed, 5)}</td>
                    <td className="px-2 py-0.5 text-right">{fmt(k.expected, 5)}</td>
                    <td className={`px-2 py-0.5 text-right ${k.pass ? 'text-emerald-700' : 'text-red-600'}`}>{k.errorPct.toFixed(3)}%</td>
                    <td className="px-2 py-0.5 text-right text-ink/40">±{(k.tol * 100).toFixed(2)}%</td>
                    <td className="px-2 py-0.5 text-right text-ink/40">{k.unit}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
      </div>
    </div>
  );
}
