/**
 * Standard section database engine.
 *
 * Bundled libraries are parsed from the generated JSON (see scripts/build-db.mjs).
 * Every value comes from the published source named in the library metadata.
 * Libraries that are not bundled are listed as such rather than filled with
 * invented numbers; any library can be added at runtime from CSV or JSON.
 */
export interface DbSection {
  id: string;
  desig: string;
  lib: string;
  country: string;
  std: string;
  family: string;
  category: string;
  gen: string;
  mass?: number;
  dims: Record<string, number>;
  props: Record<string, number>;
  notes?: string;
}

export interface LibMeta {
  name: string;
  country: string;
  standard: string;
  source: string;
  unitBasis: string;
  note?: string;
}

export interface LibFile {
  meta: LibMeta;
  sections: DbSection[];
}

export const BUNDLED_LIBS = ['AISC', 'EN', 'IS'] as const;
export type BundledLib = (typeof BUNDLED_LIBS)[number];

const FILE_BY_LIB: Record<string, string> = {
  AISC: './data/aisc.json',
  EN: './data/en.json',
  IS: './data/is.json',
};

const rawLoaders = import.meta.glob('./data/*.json', {
  query: '?raw',
  import: 'default',
}) as Record<string, () => Promise<string>>;

const cache = new Map<string, LibFile>();

export async function loadLibrary(lib: string): Promise<LibFile> {
  const hit = cache.get(lib);
  if (hit) return hit;
  const path = FILE_BY_LIB[lib];
  const loader = path ? rawLoaders[path] : undefined;
  if (!loader) throw new Error(`Library ${lib} is not bundled. Import it from CSV or JSON instead.`);
  const text = await loader();
  const parsed = JSON.parse(text) as LibFile;
  const seenIds = new Set<string>();
  parsed.sections = parsed.sections.map((s, idx) => {
    const base = s.id || `${parsed.meta?.name || lib}:${s.desig}:${idx}`;
    const uniq = seenIds.has(base) ? `${base}:${s.family || idx}` : base;
    seenIds.add(uniq);
    return uniq === s.id ? s : { ...s, id: uniq };
  });
  cache.set(lib, parsed);
  return parsed;
}

/** Libraries the app knows about, with an honest status for each. */
export interface LibStatus {
  code: string;
  name: string;
  country: string;
  standard: string;
  status: 'bundled' | 'not bundled';
  count: number;
  note: string;
}

export const LIBRARY_CATALOGUE: LibStatus[] = [
  {
    code: 'AISC',
    name: 'AISC Shapes Database v15.0',
    country: 'United States',
    standard: 'AISC 360-22 / Shapes DB v15.0',
    status: 'bundled',
    count: 2091,
    note: 'W, S, M, HP, C, MC, L, WT/ST/MT, 2L, HSS, Pipe — published dimensions and properties (SI edition).',
  },
  {
    code: 'EN',
    name: 'European profile library',
    country: 'Europe',
    standard: 'EN 10365 / 10210 / 10219 / 10056 / 10058',
    status: 'bundled',
    count: 1792,
    note: 'IPE, HEA, HEB, HEM, IPN, UPN, UPE, SHS, RHS, CHS (hot finished and cold formed), equal and unequal angles, flat bars.',
  },
  {
    code: 'IS',
    name: 'Indian Standard sections',
    country: 'India',
    standard: 'IS 808',
    status: 'bundled',
    count: 120,
    note: 'ISMB, ISWB, ISMC, ISA equal angles. Transcribed tables — check against the current IS 808 / SP-6 before design use.',
  },
  { code: 'UK', name: 'UK universal sections', country: 'United Kingdom', standard: 'BS 4 / BS EN 10365', status: 'not bundled', count: 0, note: 'Not bundled: the UK universal ranges are the same EN 10365 profiles — use the EN library (UB/UC designations differ only in naming).' },
  { code: 'CA', name: 'Canadian sections', country: 'Canada', standard: 'CSA G40.20 / CISC', status: 'not bundled', count: 0, note: 'Not bundled — no verified dataset available here. Add it from CSV/JSON.' },
  { code: 'AU', name: 'Australian sections', country: 'Australia', standard: 'AS/NZS 3679.1', status: 'not bundled', count: 0, note: 'Not bundled — no verified dataset available here. Add it from CSV/JSON.' },
  { code: 'NZ', name: 'New Zealand sections', country: 'New Zealand', standard: 'AS/NZS 3679.1', status: 'not bundled', count: 0, note: 'Not bundled — no verified dataset available here. Add it from CSV/JSON.' },
  { code: 'CN', name: 'Chinese sections', country: 'China', standard: 'GB/T 706 / GB/T 11263', status: 'not bundled', count: 0, note: 'Not bundled — no verified dataset available here. Add it from CSV/JSON.' },
  { code: 'MX', name: 'Mexican sections', country: 'Mexico', standard: 'NMX / ASTM', status: 'not bundled', count: 0, note: 'Not bundled — no verified dataset available here. Add it from CSV/JSON.' },
  { code: 'SG', name: 'Singapore sections', country: 'Singapore', standard: 'SS / EN', status: 'not bundled', count: 0, note: 'Not bundled — Singapore practice uses the EN and AISC ranges above. Add a local library from CSV/JSON.' },
  { code: 'ZA', name: 'South African sections', country: 'South Africa', standard: 'SANS 10094', status: 'not bundled', count: 0, note: 'Not bundled — no verified dataset available here. Add it from CSV/JSON.' },
];

export interface DbFilter {
  lib?: string;
  country?: string;
  category?: string;
  family?: string;
  search?: string;
  minDepth?: number;
  maxDepth?: number;
  sortKey?: string;
  sortDir?: 'asc' | 'desc';
}

function matchScore(s: DbSection, tokens: string[], compactQuery: string): number {
  if (!tokens.length) return 1;
  const desig = s.desig.toUpperCase().replace(/[×*]/g, 'X');
  const desigCompact = desig.replace(/\s+/g, '');
  const desigWords = desig.split(/[^A-Z0-9.]+/).filter(Boolean);

  // If the user typed a single compact designation without spaces (e.g. "heb200"),
  // match strictly against the normalized spaceless designation.
  if (tokens.length === 1) {
    const tok = tokens[0];
    if (desig === tok || desigCompact === tok) return 300;
    if (desig.startsWith(tok) || desigCompact.startsWith(tok)) return 200;
    if (desigWords.some((w) => w.startsWith(tok))) return 100;
    if (desig.includes(tok) || desigCompact.includes(tok)) return 40;
    return 0;
  }

  // Multi-token query: every token must match inside the section designation (case-insensitive)
  let score = 0;
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (desigWords.includes(tok)) score += i === 0 ? 120 : 60;
    else if (desig.startsWith(tok) || desigWords.some((w) => w.startsWith(tok))) score += i === 0 ? 90 : 40;
    else if (desig.includes(tok)) score += 20;
    else return 0;
  }
  if (compactQuery && desigCompact.startsWith(compactQuery)) score += 150;
  return score;
}

export function filterSections(sections: DbSection[], f: DbFilter): DbSection[] {
  const norm = (f.search ?? '').trim().toUpperCase().replace(/[×*]/g, 'X');
  const tokens = norm.split(/\s+/).filter(Boolean);
  const compactQuery = norm.replace(/\s+/g, '');
  const scored: { s: DbSection; score: number }[] = [];
  for (const s of sections) {
    if (f.lib && s.lib !== f.lib) continue;
    if (f.country && s.country !== f.country) continue;
    if (f.category && s.category !== f.category) continue;
    if (f.family && s.family !== f.family) continue;
    const depth = valueOf(s, 'd') as number;
    if (f.minDepth !== undefined && depth < f.minDepth) continue;
    if (f.maxDepth !== undefined && depth > f.maxDepth) continue;
    const score = matchScore(s, tokens, compactQuery);
    if (score <= 0) continue;
    scored.push({ s, score });
  }
  const key = f.sortKey;
  if (key) {
    const dir = f.sortDir === 'desc' ? -1 : 1;
    scored.sort((a, b) => {
      if (tokens.length && key === 'designation' && b.score !== a.score) return b.score - a.score;
      const va = valueOf(a.s, key);
      const vb = valueOf(b.s, key);
      if (typeof va === 'string' || typeof vb === 'string') {
        return String(va).localeCompare(String(vb), undefined, { numeric: true, sensitivity: 'base' }) * dir;
      }
      return ((va as number) - (vb as number)) * dir;
    });
  } else if (tokens.length) {
    scored.sort((a, b) => b.score - a.score);
  }
  return scored.map((x) => x.s);
}

export function valueOf(s: DbSection, key: string): number | string {
  if (key === 'designation') return s.desig;
  if (key === 'mass') return s.mass ?? 0;
  if (key === 'd') return s.dims.d ?? s.dims.h ?? s.dims.Ht ?? s.dims.OD ?? (s.gen === 'SHS' ? s.dims.b : undefined) ?? 0;
  if (key === 'b') return s.dims.bf ?? s.dims.B ?? s.dims.b ?? (s.gen === 'CHS' ? (s.dims.OD ?? s.dims.D) : undefined) ?? 0;
  if (key === 't') return s.dims.tw ?? s.dims.t ?? s.dims.tnom ?? s.dims.tdes ?? 0;
  if (key in s.dims) return s.dims[key];
  if (key in s.props) return s.props[key];
  return 0;
}

// ------------------------------------------------------------------ import
const HEADER_MAP: Record<string, string> = {
  designation: 'desig',
  desig: 'desig',
  section: 'desig',
  name: 'desig',
  shape: 'desig',
  a: 'A',
  area: 'A',
  ix: 'Ix',
  iy: 'Iy',
  sx: 'Sx',
  sy: 'Sy',
  zx: 'Zx',
  zy: 'Zy',
  j: 'J',
  it: 'J',
  cw: 'Cw',
  iw: 'Cw',
  d: 'd',
  h: 'h',
  depth: 'd',
  bf: 'bf',
  b: 'b',
  width: 'b',
  tw: 'tw',
  tf: 'tf',
  t: 't',
  r: 'r',
  mass: 'mass',
  weight: 'mass',
  gen: 'gen',
  category: 'category',
  family: 'family',
};

function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else q = false;
      } else cur += c;
    } else if (c === '"') q = true;
    else if (c === ',') {
      out.push(cur);
      cur = '';
    } else cur += c;
  }
  out.push(cur);
  return out.map((s) => s.trim());
}

/** Imports a library from CSV text. Header names are matched case-insensitively. */
export function importCsvLibrary(text: string, name = 'User library', std = 'User defined'): LibFile {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== '');
  if (lines.length < 2) throw new Error('The CSV needs a header row and at least one data row.');
  const head = splitCsvLine(lines[0]).map((h) => HEADER_MAP[h.toLowerCase()] ?? h);
  if (!head.includes('desig')) throw new Error('The CSV needs a "designation" column.');
  const sections: DbSection[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cells = splitCsvLine(lines[i]);
    const dims: Record<string, number> = {};
    const props: Record<string, number> = {};
    let desig = '';
    let gen = '';
    let mass: number | undefined;
    let category = 'User defined';
    let family = 'USER';
    head.forEach((h, k) => {
      const raw = cells[k] ?? '';
      if (h === 'desig') desig = raw;
      else if (h === 'gen') gen = raw;
      else if (h === 'category') category = raw;
      else if (h === 'family') family = raw;
      else if (h === 'mass') mass = Number(raw) || undefined;
      else {
        const v = Number(raw);
        if (!Number.isFinite(v) || raw === '') return;
        if (['d', 'h', 'b', 'bf', 'tw', 'tf', 't', 'r', 'OD', 'B', 'Ht', 'tnom', 'tdes'].includes(h)) dims[h] = v;
        else props[h] = v;
      }
    });
    if (!desig) continue;
    sections.push({
      id: `${name}:${desig}`,
      desig,
      lib: name,
      country: 'User',
      std,
      family,
      category,
      gen: gen || guessGen(dims),
      mass,
      dims,
      props,
    });
  }
  return { meta: { name, country: 'User', standard: std, source: 'Imported by the user', unitBasis: 'mm' }, sections };
}

export function guessGen(dims: Record<string, number>): string {
  if (dims.OD && !dims.bf) return 'CHS';
  if (dims.B && dims.Ht) return 'RHS';
  if (dims.d && dims.bf) return 'I';
  if (dims.h && dims.b && dims.t) return 'L_EQ';
  return 'I';
}

export function importJsonLibrary(text: string): LibFile {
  const parsed = JSON.parse(text) as LibFile;
  if (!parsed || !Array.isArray(parsed.sections)) throw new Error('The JSON must contain { meta, sections: [...] }.');
  return parsed;
}
