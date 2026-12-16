/** Material library and transformed (multi-material) section engine. */
import type { Material, PolySet, ProjectState, SectionComponent } from '../types';
import type { GeoProps } from '../props/properties';
import { computeProperties } from '../props/properties';
import { differenceSets, unionSets } from '../geometry/ops';
import { applyTransform } from '../geometry/ops';

export const BUILTIN_MATERIALS: Material[] = [
  {
    id: 'steel-s355',
    name: 'Structural Steel S355',
    E: 200000,
    nu: 0.3,
    G: 76923,
    density: 7850,
    fy: 355,
    fu: 510,
    color: '#1F7A8C',
    builtin: true,
    note: 'EN 10025-2. E and G are nominal design values.',
  },
  {
    id: 'steel-s275',
    name: 'Structural Steel S275',
    E: 200000,
    nu: 0.3,
    G: 76923,
    density: 7850,
    fy: 275,
    fu: 430,
    color: '#2E8FA3',
    builtin: true,
    note: 'EN 10025-2.',
  },
  {
    id: 'stainless-304',
    name: 'Stainless Steel 1.4301',
    E: 200000,
    nu: 0.3,
    G: 76923,
    density: 7900,
    fy: 210,
    fu: 520,
    color: '#6C8EAD',
    builtin: true,
    note: 'Austenitic 304. Nominal 0.2% proof stress; cold work raises it.',
  },
  {
    id: 'aluminium-6061',
    name: 'Aluminium 6061-T6',
    E: 68900,
    nu: 0.33,
    G: 25900,
    density: 2700,
    fy: 276,
    fu: 310,
    color: '#8AB6D6',
    builtin: true,
    note: 'Typical handbook values; check the temper and product standard.',
  },
  {
    id: 'concrete-m30',
    name: 'Concrete M30',
    E: 27386,
    nu: 0.2,
    G: 11411,
    density: 2500,
    fy: 30,
    fu: 30,
    color: '#B9C4CC',
    builtin: true,
    note: 'IS 456 / EN: Ec = 5000·√fck for fck = 30 MPa. fy is the cube strength — not a tensile strength.',
  },
  {
    id: 'timber-c24',
    name: 'Timber C24',
    E: 11000,
    nu: 0.3,
    G: 690,
    density: 420,
    fy: 24,
    fu: 24,
    color: '#C7A17A',
    builtin: true,
    note: 'EN 338 strength class C24, mean E along the grain, characteristic bending strength.',
  },
];

export function materialById(mats: Material[], id: string): Material {
  return mats.find((m) => m.id === id) ?? mats[0];
}

export interface ModelMaterialInfo {
  materialsUsed: Material[];
  governingMat: Material;
  fy: number;
  label: string;
  isMulti: boolean;
}

/** Resolve the effective material(s) actively used by components in the model for allowable stress checks. */
export function resolveModelMaterial(
  project: Pick<ProjectState, 'components' | 'materials' | 'referenceMaterialId'>,
): ModelMaterialInfo {
  const refMat = materialById(project.materials, project.referenceMaterialId);
  const activeComps = project.components.filter((c) => c.visible);
  const sourceComps = activeComps.length ? activeComps : project.components;
  if (!sourceComps.length) {
    return {
      materialsUsed: [refMat],
      governingMat: refMat,
      fy: refMat.fy,
      label: `${refMat.name} (fy = ${refMat.fy} MPa)`,
      isMulti: false,
    };
  }
  const byId = new Map<string, Material>();
  for (const c of sourceComps) {
    const m = materialById(project.materials, c.materialId);
    if (!byId.has(m.id)) byId.set(m.id, m);
  }
  const used = [...byId.values()].sort((a, b) => a.fy - b.fy);
  const gov = used[0] ?? refMat;
  if (used.length === 1) {
    return {
      materialsUsed: used,
      governingMat: gov,
      fy: gov.fy,
      label: `${gov.name} (fy = ${gov.fy} MPa)`,
      isMulti: false,
    };
  }
  return {
    materialsUsed: used,
    governingMat: gov,
    fy: gov.fy,
    label: `Multi-material (min fy = ${gov.fy} MPa — ${used.map((m) => `${m.name}: ${m.fy}`).join(', ')})`,
    isMulti: true,
  };
}

export function makeCustomMaterial(id: string, name: string): Material {
  return { id, name, E: 200000, nu: 0.3, G: 76923, density: 7850, fy: 355, fu: 510, color: '#7F8FA6', builtin: false };
}

// ---------------------------------------------------------------- net geometry
export interface ComponentGeometry {
  id: string;
  name: string;
  materialId: string;
  color: string;
  /** geometry with the component transform applied */
  world: PolySet;
  /** part of `world` not already claimed by an earlier component (no double counting) */
  net: PolySet;
}

/**
 * Applies each component's transform and resolves overlaps: when materials are
 * supplied, stiffer materials (higher E, e.g. steel rebars inside concrete) claim
 * their footprint first so embedded inserts are never erased by the host matrix;
 * ties preserve component-tree order so overlapping areas are counted once.
 */
export function resolveComponents(components: SectionComponent[], materials?: Material[]): ComponentGeometry[] {
  const visible = components.filter((c) => c.visible);
  const items = visible.map((c, idx) => ({
    c,
    idx,
    E: materials ? materialById(materials, c.materialId).E : 0,
    world: applyTransform(c.geometry, c.transform),
  }));
  const order = materials
    ? [...items].sort((a, b) => (b.E !== a.E ? b.E - a.E : a.idx - b.idx))
    : items;

  let claimed: PolySet = [];
  const netByIdx = new Map<number, PolySet>();
  for (const it of order) {
    const net = claimed.length ? differenceSets(it.world, claimed) : it.world;
    netByIdx.set(it.idx, net);
    claimed = unionSets([claimed, it.world]);
  }
  return items.map((it) => ({
    id: it.c.id,
    name: it.c.name,
    materialId: it.c.materialId,
    color: it.c.color,
    world: it.world,
    net: netByIdx.get(it.idx) ?? [],
  }));
}

export function unionOfComponents(comps: ComponentGeometry[]): PolySet {
  return unionSets(comps.map((c) => c.world));
}

// ---------------------------------------------------------------- composite
export interface CompositePart {
  componentId: string;
  name: string;
  materialId: string;
  materialName: string;
  E: number;
  n: number; // modular ratio E / Eref
  area: number; // geometric
  areaTransformed: number;
  cx: number;
  cy: number;
  Ix: number;
  Iy: number;
  Ixy: number;
  props: GeoProps;
}

export interface CompositeResult {
  parts: CompositePart[];
  referenceMaterialId: string;
  Eref: number;
  areaGeometric: number;
  areaTransformed: number;
  cx: number;
  cy: number;
  Ix: number;
  Iy: number;
  Ixy: number;
  IxGeometric: number;
  IyGeometric: number;
  IxyGeometric: number;
  cxGeometric: number;
  cyGeometric: number;
  areaGeometricUnion: number;
  I1: number;
  I2: number;
  alpha: number;
  rx: number;
  ry: number;
  multiMaterial: boolean;
}

/**
 * Transformed section method: each part's stiffness is scaled by n = E/E_ref
 * about a common reference material, then combined with the parallel axis
 * theorem. Both the original geometric properties and the transformed
 * properties are returned so they can never be confused.
 */
export function compositeSection(
  comps: ComponentGeometry[],
  materials: Material[],
  referenceMaterialId: string,
): CompositeResult {
  const ref = materialById(materials, referenceMaterialId);
  const parts: CompositePart[] = [];
  let At = 0;
  let A = 0;
  let SxT = 0;
  let SyT = 0;
  let sumIxT = 0;
  let sumIyT = 0;
  let sumIxyT = 0;
  for (const c of comps) {
    if (!c.net.length) continue;
    const p = computeProperties(c.net);
    if (Math.abs(p.area) < 1e-12) continue;
    const mat = materialById(materials, c.materialId);
    const n = ref.E > 0 ? mat.E / ref.E : 1;
    parts.push({
      componentId: c.id,
      name: c.name,
      materialId: mat.id,
      materialName: mat.name,
      E: mat.E,
      n,
      area: p.area,
      areaTransformed: n * p.area,
      cx: p.cx,
      cy: p.cy,
      Ix: p.Ix,
      Iy: p.Iy,
      Ixy: p.Ixy,
      props: p,
    });
    At += n * p.area;
    A += p.area;
    SxT += n * p.area * p.cy;
    SyT += n * p.area * p.cx;
    sumIxT += n * (p.Ix + p.area * p.cy * p.cy);
    sumIyT += n * (p.Iy + p.area * p.cx * p.cx);
    sumIxyT += n * (p.Ixy + p.area * p.cx * p.cy);
  }
  const cx = At !== 0 ? SyT / At : 0;
  const cy = At !== 0 ? SxT / At : 0;
  const Ix = sumIxT - At * cy * cy;
  const Iy = sumIyT - At * cx * cx;
  const Ixy = sumIxyT - At * cx * cy;
  // geometric (no modular ratio)
  let Ag = 0;
  let Sxg = 0;
  let Syg = 0;
  let Ixg = 0;
  let Iyg = 0;
  let Ixyg = 0;
  for (const p of parts) {
    Ag += p.area;
    Sxg += p.area * p.cy;
    Syg += p.area * p.cx;
    Ixg += p.Ix + p.area * p.cy * p.cy;
    Iyg += p.Iy + p.area * p.cx * p.cx;
    Ixyg += p.Ixy + p.area * p.cx * p.cy;
  }
  const cgx = Ag !== 0 ? Syg / Ag : 0;
  const cgy = Ag !== 0 ? Sxg / Ag : 0;
  const avg = (Ix + Iy) / 2;
  const rad = Math.sqrt(Math.max(0, ((Ix - Iy) / 2) ** 2 + Ixy * Ixy));
  const distinctMats = new Set(parts.map((p) => p.materialId)).size;
  return {
    parts,
    referenceMaterialId,
    Eref: ref.E,
    areaGeometric: A,
    areaTransformed: At,
    cx,
    cy,
    Ix,
    Iy,
    Ixy,
    IxGeometric: Ixg - Ag * cgy * cgy,
    IyGeometric: Iyg - Ag * cgx * cgx,
    IxyGeometric: Ixyg - Ag * cgx * cgy,
    cxGeometric: cgx,
    cyGeometric: cgy,
    areaGeometricUnion: A,
    I1: avg + rad,
    I2: avg - rad,
    alpha: 0.5 * Math.atan2(-2 * Ixy, Ix - Iy),
    rx: At > 0 ? Math.sqrt(Math.abs(Ix) / At) : 0,
    ry: At > 0 ? Math.sqrt(Math.abs(Iy) / At) : 0,
    multiMaterial: distinctMats > 1,
  };
}
