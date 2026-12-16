/** Application state: project model, selection, view, derived results and history. */
import { create } from 'zustand';
import type {
  ComponentGroup,
  LoadCase,
  Material,
  MeshSettings,
  PolySet,
  ProjectState,
  SectionComponent,
  Selection,
  TemplateId,
  Transform,
} from '../core/types';
import { emptyProject, autosave, parseProject, readAutosave, serializeProject } from '../core/project/project';
import { defaultParams, buildTemplate, templateById } from '../core/geometry/shapes';
import { computeProperties, type GeoProps } from '../core/props/properties';
import { compositeSection, materialById, resolveComponents, type ComponentGeometry, type CompositeResult } from '../core/material/materials';
import { applyTransform, centrePolySet, differenceSets, intersectSets, smoothRingCorner, unionSets, validatePolySet, xorSets, type GeoIssue } from '../core/geometry/ops';
import { clonePolySet, polySetArea } from '../core/geometry/poly';
import { buildEntities, unionBBox, type Entity } from '../core/geometry/relativeDims';
import { generateMesh, meshStats, type Mesh, type MeshStats } from '../core/mesh/mesh';
import { solveTorsion, type TorsionResult } from '../core/props/torsion';
import { shearAreas, type ShearAreaResult } from '../core/props/shear';
import {
  computeStressField, type StressField, type StressFieldKey,
} from '../core/stress/stress';
import type { UnitKey } from './format';

export type BottomTab = 'geometry' | 'section' | 'principal' | 'stress' | 'torsion' | 'fea' | 'warnings';
export type RightTab = 'component' | 'project';
export type CanvasView = 'geometry' | 'mesh' | 'stress';
export type CanvasTool = 'select' | 'draw' | 'pan' | 'measure';
export type SelectionMode = 'object' | 'vertex' | 'edge';
export type AlignMode = 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom';
export type CoordMode = 'relative' | 'global';

export interface SnapOptions {
  endpoints: boolean;
  midpoints: boolean;
  edges: boolean;
  centroid: boolean;
  align: boolean;
  grid: boolean;
}

export interface Derived {
  world: PolySet;
  comps: ComponentGeometry[];
  props: GeoProps | null;
  composite: CompositeResult | null;
  issues: GeoIssue[];
  totalArea: number;
}

export interface Analysis {
  mesh: Mesh;
  stats: MeshStats;
  torsion: TorsionResult;
  shear: ShearAreaResult;
  stress: StressField;
  ms: number;
  at: string;
}

export interface AppState {
  project: ProjectState;
  selection: Selection;
  past: ProjectState[];
  future: ProjectState[];
  bottomTab: BottomTab;
  rightTab: RightTab;
  view: CanvasView;
  tool: CanvasTool;
  selectionMode: SelectionMode;
  selectedCorner: number | null;
  selectedEdges: number[];
  coordMode: CoordMode;
  clipboard: SectionComponent[];
  pasteCount: number;
  opNotice: { tone: 'info' | 'warn'; text: string } | null;
  stressField: StressFieldKey;
  derived: Derived;
  analysis: Analysis | null;
  analysing: boolean;
  modal: string | null;
  modalData: unknown;
  canvas: { scale: number; tx: number; ty: number };
  show: { grid: boolean; snap: boolean; dims: boolean; centroid: boolean; principal: boolean; labels: boolean };
  snapOptions: SnapOptions;
  gridStep: number;
  lineScale: number;
  dirty: boolean;

  // actions
  setProject: (p: Partial<ProjectState>) => void;
  commit: (p: Partial<ProjectState>, label?: string) => void;
  pushHistory: (prevProject?: ProjectState) => void;
  addTemplate: (id: TemplateId, params?: Record<string, number>) => void;
  addComponent: (c: SectionComponent) => void;
  updateComponent: (id: string, patch: Partial<SectionComponent>) => void;
  updateComponentParams: (id: string, params: Record<string, number>) => void;
  updateTransform: (id: string, patch: Partial<Transform>) => void;
  removeComponents: (ids: string[]) => void;
  duplicateComponents: (ids: string[]) => void;
  copyComponents: (ids: string[]) => void;
  cutComponents: (ids: string[]) => void;
  pasteComponents: () => void;
  selectAll: () => void;
  groupSelection: () => void;
  ungroupSelection: () => void;
  renameComponent: (id: string, name: string) => void;
  renameGroup: (groupId: string, name: string) => void;
  selectGroup: (groupId: string, additive?: boolean) => void;
  reorderComponent: (id: string, dir: -1 | 1) => void;
  select: (ids: Selection) => void;
  toggleSelect: (id: string) => void;
  undo: () => void;
  redo: () => void;
  setUnits: (u: UnitKey) => void;
  setLoadCase: (id: string) => void;
  updateLoadCase: (id: string, patch: Partial<LoadCase>) => void;
  addLoadCase: () => void;
  removeLoadCase: (id: string) => void;
  updateMaterial: (id: string, patch: Partial<Material>) => void;
  addMaterial: (m: Material) => void;
  removeMaterial: (id: string) => void;
  setMesh: (m: Partial<MeshSettings>) => void;
  runAnalysis: () => Promise<void>;
  refreshStress: () => void;
  setModal: (m: string | null, data?: unknown) => void;
  setBottomTab: (t: BottomTab) => void;
  setRightTab: (t: RightTab) => void;
  setView: (v: CanvasView) => void;
  setTool: (t: CanvasTool) => void;
  setSelectionMode: (m: SelectionMode) => void;
  setSelectedCorner: (idx: number | null) => void;
  setSelectedEdges: (edges: number[]) => void;
  applyCornerSmooth: (compId: string, vertexIndex: number, mode: 'fillet' | 'chamfer', sizeMm: number) => boolean;
  setCoordMode: (m: CoordMode) => void;
  toggleCoordMode: () => void;
  setOpNotice: (n: { tone: 'info' | 'warn'; text: string } | null) => void;
  setStressField: (f: AppState['stressField']) => void;
  setCanvas: (c: Partial<AppState['canvas']>) => void;
  toggleShow: (k: keyof AppState['show']) => void;
  toggleSnapOption: (k: keyof SnapOptions) => void;
  setGridStep: (v: number) => void;
  setLineScale: (v: number) => void;
  newProject: () => void;
  loadProjectText: (text: string) => void;
  saveProjectFile: () => string;
  recompute: () => void;
  applyBoolean: (op: 'union' | 'intersect' | 'difference' | 'xor' | 'split') => void;
  mirrorComponents: (ids: string[], axis: 'x' | 'y') => void;
  alignSelection: (mode: AlignMode) => void;
}

const COLOURS = ['#1F7A8C', '#3F8FBF', '#7B6BB0', '#C08457', '#4E9F6B', '#B25C6B', '#5C7A99', '#8E7B3F'];

function derive(project: ProjectState): Derived {
  const comps = resolveComponents(project.components, project.materials);
  const world = unionSets(comps.map((c) => c.world));
  const props = world.length ? computeProperties(world) : null;
  const composite = comps.length ? compositeSection(comps, project.materials, project.referenceMaterialId) : null;
  const issues = project.components.length ? validatePolySet(world) : [];
  return { world, comps, props, composite, issues, totalArea: props?.area ?? 0 };
}

let uid = 0;
const nextId = (p: string) => `${p}-${Date.now().toString(36)}-${(uid++).toString(36)}`;

function nextCopyName(baseName: string, used: Set<string>): string {
  const stem = baseName.replace(/\s+copy(?:\s+\d+)?$/i, '').trim() || baseName;
  let candidate = `${stem} copy`;
  let idx = 2;
  while (used.has(candidate)) {
    candidate = `${stem} copy ${idx++}`;
  }
  used.add(candidate);
  return candidate;
}

function nextGroupName(existing: ComponentGroup[]): string {
  const used = new Set(existing.map((g) => g.name));
  let idx = existing.length + 1;
  while (used.has(`Group ${idx}`)) idx++;
  return `Group ${idx}`;
}

function pruneGroups(project: ProjectState): ProjectState {
  const counts = new Map<string, number>();
  for (const c of project.components) {
    if (c.groupId) counts.set(c.groupId, (counts.get(c.groupId) ?? 0) + 1);
  }
  const validIds = new Set([...counts.entries()].filter(([, n]) => n >= 2).map(([id]) => id));
  const groups = (project.groups ?? []).filter((g) => validIds.has(g.id));
  const components = project.components.map((c) => (c.groupId && !validIds.has(c.groupId) ? { ...c, groupId: undefined } : c));
  return { ...project, components, groups };
}

function cloneComponent(c: SectionComponent, id: string, name: string, dxOff: number, dyOff: number, groupId?: string): SectionComponent {
  return {
    ...c,
    id,
    name,
    groupId,
    locked: false,
    transform: { ...c.transform, dx: c.transform.dx + dxOff, dy: c.transform.dy + dyOff },
    source:
      c.source.kind === 'template'
        ? { ...c.source, params: { ...c.source.params } }
        : c.source.kind === 'custom'
          ? {
              ...c.source,
              points: c.source.points.map((p) => ({ ...p })),
              paths: c.source.paths?.map((pt) => ({ ...pt, points: pt.points.map((p) => ({ ...p })) })),
            }
          : { ...c.source },
    geometry: clonePolySet(c.geometry),
    catalogue: c.catalogue ? { ...c.catalogue } : undefined,
    dbMeta: c.dbMeta ? { ...c.dbMeta } : undefined,
  };
}

function cloneBatch(
  src: SectionComponent[],
  existingComps: SectionComponent[],
  existingGroups: ComponentGroup[],
  dxOff: number,
  dyOff: number,
): { copies: SectionComponent[]; newGroups: ComponentGroup[] } {
  const usedNames = new Set(existingComps.map((c) => c.name));
  const usedGroupNames = new Set(existingGroups.map((g) => g.name));
  // Only preserve grouping when 2+ members of a group are cloned together.
  const groupMemberCounts = new Map<string, number>();
  for (const c of src) {
    if (c.groupId) groupMemberCounts.set(c.groupId, (groupMemberCounts.get(c.groupId) ?? 0) + 1);
  }
  const groupMap = new Map<string, string>();
  const newGroups: ComponentGroup[] = [];
  for (const [oldGid, count] of groupMemberCounts) {
    if (count < 2) continue;
    const newGid = nextId('g');
    const orig = existingGroups.find((g) => g.id === oldGid);
    const gName = orig ? nextCopyName(orig.name, usedGroupNames) : nextGroupName([...existingGroups, ...newGroups]);
    usedGroupNames.add(gName);
    groupMap.set(oldGid, newGid);
    newGroups.push({ id: newGid, name: gName });
  }
  const copies = src.map((c) =>
    cloneComponent(c, nextId('c'), nextCopyName(c.name, usedNames), dxOff, dyOff, c.groupId ? groupMap.get(c.groupId) : undefined),
  );
  return { copies, newGroups };
}

const initial = readAutosave() ?? emptyProject();

export const useStore = create<AppState>((set, get) => ({
  project: initial,
  selection: [],
  past: [],
  future: [],
  bottomTab: 'section',
  rightTab: 'component',
  view: 'geometry',
  tool: 'select',
  selectionMode: 'object',
  selectedCorner: null,
  selectedEdges: [],
  coordMode: 'relative',
  clipboard: [],
  pasteCount: 0,
  opNotice: null,
  stressField: 'sigma',
  derived: derive(initial),
  analysis: null,
  analysing: false,
  modal: null,
  modalData: null,
  canvas: { scale: 1.4, tx: 0, ty: 0 },
  show: { grid: true, snap: true, dims: true, centroid: true, principal: false, labels: true },
  snapOptions: { endpoints: true, midpoints: true, edges: true, centroid: true, align: true, grid: true },
  gridStep: 25,
  lineScale: 1,
  dirty: false,

  setProject: (p) => {
    const project = { ...get().project, ...p };
    set({ project, derived: derive(project), dirty: true });
  },

  commit: (p, label) => {
    const s = get();
    const project = { ...s.project, ...p };
    set({
      project,
      past: [...s.past.slice(-49), s.project],
      future: [],
      derived: derive(project),
      dirty: true,
      analysis: null,
    });
    autosave(project);
    void label;
  },

  pushHistory: (prevProject) => {
    const s = get();
    set({
      past: [...s.past.slice(-49), prevProject ?? s.project],
      future: [],
    });
  },

  addTemplate: (id, params) => {
    const t = templateById(id);
    const p = params ?? defaultParams(id);
    const errors = t.validate(p);
    if (errors.length) return;
    const geometry = buildTemplate(id, p);
    const comp: SectionComponent = {
      id: nextId('c'),
      name: `${t.name} ${get().project.components.length + 1}`,
      color: COLOURS[get().project.components.length % COLOURS.length],
      visible: true,
      locked: false,
      materialId: get().project.referenceMaterialId,
      transform: { dx: 0, dy: 0, rot: 0, mirrorX: false, mirrorY: false },
      source: { kind: 'template', template: id, params: { ...p } },
      geometry,
    };
    const project = { ...get().project, components: [...get().project.components, comp] };
    set({
      project,
      selection: [comp.id],
      past: [...get().past.slice(-49), get().project],
      future: [],
      derived: derive(project),
      analysis: null,
      dirty: true,
      rightTab: 'component',
    });
    autosave(project);
  },

  addComponent: (c) => {
    const project = { ...get().project, components: [...get().project.components, c] };
    set({
      project,
      selection: [c.id],
      past: [...get().past.slice(-49), get().project],
      future: [],
      derived: derive(project),
      analysis: null,
      dirty: true,
    });
    autosave(project);
  },

  updateComponent: (id, patch) => {
    const project = {
      ...get().project,
      components: get().project.components.map((c) => (c.id === id ? { ...c, ...patch } : c)),
    };
    set({ project, derived: derive(project), dirty: true, analysis: null });
    autosave(project);
  },

  updateComponentParams: (id, params) => {
    const comp = get().project.components.find((c) => c.id === id);
    if (!comp || comp.source.kind !== 'template') return;
    const t = templateById(comp.source.template);
    if (t.validate(params).length) return;
    const geometry = t.build(params);
    get().updateComponent(id, { geometry, source: { kind: 'template', template: comp.source.template, params: { ...params } } });
  },

  updateTransform: (id, patch) => {
    const comp = get().project.components.find((c) => c.id === id);
    if (!comp) return;
    get().updateComponent(id, { transform: { ...comp.transform, ...patch } });
  },

  removeComponents: (ids) => {
    const s = get();
    const project = pruneGroups({ ...s.project, components: s.project.components.filter((c) => !ids.includes(c.id)) });
    set({
      project,
      selection: s.selection.filter((id) => !ids.includes(id)),
      past: [...s.past.slice(-49), s.project],
      future: [],
      derived: derive(project),
      analysis: null,
      dirty: true,
    });
    autosave(project);
  },

  duplicateComponents: (ids) => {
    const s = get();
    const src = ids
      .map((id) => s.project.components.find((c) => c.id === id))
      .filter((c): c is SectionComponent => !!c);
    if (!src.length) return;
    const step = s.show.snap ? s.gridStep : 20;
    const { copies, newGroups } = cloneBatch(src, s.project.components, s.project.groups ?? [], step, step);
    const project = {
      ...s.project,
      components: [...s.project.components, ...copies],
      groups: [...(s.project.groups ?? []), ...newGroups],
    };
    set({
      project,
      selection: copies.map((c) => c.id),
      past: [...s.past.slice(-49), s.project],
      future: [],
      derived: derive(project),
      dirty: true,
      analysis: null,
      rightTab: 'component',
      opNotice: { tone: 'info', text: `Duplicated ${copies.length} component${copies.length === 1 ? '' : 's'}.` },
    });
    autosave(project);
  },

  copyComponents: (ids) => {
    const s = get();
    const src = ids
      .map((id) => s.project.components.find((c) => c.id === id))
      .filter((c): c is SectionComponent => !!c);
    if (!src.length) return;
    set({
      clipboard: src.map((c) => cloneComponent(c, c.id, c.name, 0, 0, c.groupId)),
      pasteCount: 0,
      opNotice: { tone: 'info', text: `Copied ${src.length} component${src.length === 1 ? '' : 's'}.` },
    });
  },

  cutComponents: (ids) => {
    const s = get();
    if (!ids.length) return;
    s.copyComponents(ids);
    s.removeComponents(ids);
    set({ opNotice: { tone: 'info', text: `Cut ${ids.length} component${ids.length === 1 ? '' : 's'}.` } });
  },

  pasteComponents: () => {
    const s = get();
    if (!s.clipboard.length) return;
    const n = s.pasteCount + 1;
    const step = (s.show.snap ? s.gridStep : 20) * n;
    const { copies, newGroups } = cloneBatch(s.clipboard, s.project.components, s.project.groups ?? [], step, step);
    const project = {
      ...s.project,
      components: [...s.project.components, ...copies],
      groups: [...(s.project.groups ?? []), ...newGroups],
    };
    set({
      project,
      selection: copies.map((c) => c.id),
      pasteCount: n,
      past: [...s.past.slice(-49), s.project],
      future: [],
      derived: derive(project),
      dirty: true,
      analysis: null,
      rightTab: 'component',
      opNotice: { tone: 'info', text: `Pasted ${copies.length} component${copies.length === 1 ? '' : 's'}.` },
    });
    autosave(project);
  },

  selectAll: () => {
    const comps = get().project.components.filter((c) => c.visible);
    set({ selection: comps.map((c) => c.id) });
  },

  groupSelection: () => {
    const s = get();
    const ids = s.selection.filter((id) => s.project.components.some((c) => c.id === id));
    if (ids.length < 2) {
      set({ opNotice: { tone: 'warn', text: 'Select at least 2 components to form a group.' } });
      return;
    }
    const existingGroups = s.project.groups ?? [];
    const group: ComponentGroup = { id: nextId('g'), name: nextGroupName(existingGroups) };
    const idSet = new Set(ids);
    const rawProject: ProjectState = {
      ...s.project,
      components: s.project.components.map((c) => (idSet.has(c.id) ? { ...c, groupId: group.id } : c)),
      groups: [...existingGroups, group],
    };
    const project = pruneGroups(rawProject);
    set({
      project,
      past: [...s.past.slice(-49), s.project],
      future: [],
      derived: derive(project),
      dirty: true,
      opNotice: { tone: 'info', text: `Grouped ${ids.length} components into ${group.name}.` },
    });
    autosave(project);
  },

  ungroupSelection: () => {
    const s = get();
    const gids = new Set(
      s.project.components.filter((c) => s.selection.includes(c.id) && c.groupId).map((c) => c.groupId!),
    );
    if (!gids.size) return;
    const project: ProjectState = {
      ...s.project,
      components: s.project.components.map((c) => (c.groupId && gids.has(c.groupId) ? { ...c, groupId: undefined } : c)),
      groups: (s.project.groups ?? []).filter((g) => !gids.has(g.id)),
    };
    set({
      project,
      past: [...s.past.slice(-49), s.project],
      future: [],
      derived: derive(project),
      dirty: true,
      opNotice: { tone: 'info', text: 'Ungrouped selection.' },
    });
    autosave(project);
  },

  renameComponent: (id, name) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    const s = get();
    const cur = s.project.components.find((c) => c.id === id);
    if (!cur || cur.name === trimmed) return;
    const project: ProjectState = {
      ...s.project,
      components: s.project.components.map((c) => (c.id === id ? { ...c, name: trimmed } : c)),
    };
    set({
      project,
      past: [...s.past.slice(-49), s.project],
      future: [],
      derived: derive(project),
      dirty: true,
    });
    autosave(project);
  },

  renameGroup: (groupId, name) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    const s = get();
    const cur = (s.project.groups ?? []).find((g) => g.id === groupId);
    if (!cur || cur.name === trimmed) return;
    const project: ProjectState = {
      ...s.project,
      groups: (s.project.groups ?? []).map((g) => (g.id === groupId ? { ...g, name: trimmed } : g)),
    };
    set({
      project,
      past: [...s.past.slice(-49), s.project],
      future: [],
      dirty: true,
    });
    autosave(project);
  },

  selectGroup: (groupId, additive = false) => {
    const s = get();
    const memberIds = s.project.components.filter((c) => c.visible && c.groupId === groupId).map((c) => c.id);
    if (!memberIds.length) return;
    if (!additive) {
      set({ selection: memberIds, rightTab: 'component' });
      return;
    }
    const allIn = memberIds.every((id) => s.selection.includes(id));
    if (allIn) set({ selection: s.selection.filter((id) => !memberIds.includes(id)) });
    else set({ selection: [...s.selection, ...memberIds.filter((id) => !s.selection.includes(id))] });
  },

  reorderComponent: (id, dir) => {
    const comps = [...get().project.components];
    const i = comps.findIndex((c) => c.id === id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= comps.length) return;
    [comps[i], comps[j]] = [comps[j], comps[i]];
    const project = { ...get().project, components: comps };
    set({ project, derived: derive(project), dirty: true, analysis: null });
  },

  select: (ids) => set({ selection: ids, rightTab: 'component', selectedCorner: null, selectedEdges: [] }),
  toggleSelect: (id) => {
    const s = get().selection;
    set({ selection: s.includes(id) ? s.filter((x) => x !== id) : [...s, id], selectedCorner: null, selectedEdges: [] });
  },

  undo: () => {
    const { past, project, future } = get();
    if (!past.length) return;
    const prev = past[past.length - 1];
    set({
      project: prev,
      past: past.slice(0, -1),
      future: [project, ...future].slice(0, 50),
      derived: derive(prev),
      analysis: null,
      dirty: true,
    });
  },
  redo: () => {
    const { past, project, future } = get();
    if (!future.length) return;
    const nxt = future[0];
    set({
      project: nxt,
      past: [...past, project],
      future: future.slice(1),
      derived: derive(nxt),
      analysis: null,
      dirty: true,
    });
  },

  setUnits: (u) => get().commit({ units: u }),
  setLoadCase: (id) => { get().setProject({ activeLoadCaseId: id }); get().refreshStress(); },
  updateLoadCase: (id, patch) => {
    get().setProject({ loadCases: get().project.loadCases.map((l) => (l.id === id ? { ...l, ...patch } : l)) });
    get().refreshStress();
  },
  refreshStress: () => {
    const s = get();
    if (!s.analysis || !s.derived.props) return;
    const lc = s.project.loadCases.find((l) => l.id === s.project.activeLoadCaseId) ?? s.project.loadCases[0];
    const compOpts =
      s.project.composite && s.derived.composite?.multiMaterial
        ? {
            composite: s.derived.composite,
            comps: s.derived.comps,
            materials: s.project.materials,
            referenceMaterialId: s.project.referenceMaterialId,
          }
        : undefined;
    const stress = computeStressField(
      s.analysis.mesh,
      s.derived.world,
      s.derived.props,
      s.analysis.torsion,
      lc,
      compOpts,
      { comps: s.derived.comps, materials: s.project.materials },
    );
    set({ analysis: { ...s.analysis, stress } });
  },
  addLoadCase: () => {
    const n = get().project.loadCases.length + 1;
    const lc: LoadCase = { id: nextId('lc'), name: `LC${n}`, N: 0, Mx: 0, My: 0, Vx: 0, Vy: 0, T: 0 };
    get().setProject({ loadCases: [...get().project.loadCases, lc], activeLoadCaseId: lc.id });
    autosave(get().project);
    get().refreshStress();
  },
  removeLoadCase: (id) => {
    const p = get().project;
    const rest = p.loadCases.filter((l) => l.id !== id);
    if (!rest.length) return;
    const activeLoadCaseId = p.activeLoadCaseId === id ? rest[0].id : p.activeLoadCaseId;
    get().setProject({ loadCases: rest, activeLoadCaseId });
    autosave(get().project);
    get().refreshStress();
  },
  updateMaterial: (id, patch) => {
    get().setProject({ materials: get().project.materials.map((m) => (m.id === id ? { ...m, ...patch } : m)) });
    get().refreshStress();
  },
  addMaterial: (m) => get().setProject({ materials: [...get().project.materials, m] }),
  removeMaterial: (id) => {
    const p = get().project;
    if (p.materials.length <= 1) return;
    const materials = p.materials.filter((m) => m.id !== id);
    const fallbackId = materials[0].id;
    const referenceMaterialId = p.referenceMaterialId === id ? fallbackId : p.referenceMaterialId;
    const components = p.components.map((c) => (c.materialId === id ? { ...c, materialId: fallbackId } : c));
    get().commit({ materials, referenceMaterialId, components });
  },
  setMesh: (m) => get().setProject({ mesh: { ...get().project.mesh, ...m } }),

  runAnalysis: async () => {
    const { project, derived } = get();
    if (!derived.world.length || !derived.props) return;
    set({ analysing: true });
    await new Promise((r) => setTimeout(r, 30));
    const t0 = performance.now();
    try {
      const mesh = generateMesh(derived.world, project.mesh.targetSize, project.mesh.boundaryRefine, project.mesh.elementType ?? 'tri');
      const stats = meshStats(mesh, derived.world);
      const p = derived.props;
      const torsion = solveTorsion(mesh, derived.world, { x: p.cx, y: p.cy }, p.Ix, p.Iy, p.Ixy);
      const shear = shearAreas(derived.world, p);
      const lc = project.loadCases.find((l) => l.id === project.activeLoadCaseId) ?? project.loadCases[0];
      const compOpts =
        project.composite && derived.composite?.multiMaterial
          ? {
              composite: derived.composite,
              comps: derived.comps,
              materials: project.materials,
              referenceMaterialId: project.referenceMaterialId,
            }
          : undefined;
      const stress = computeStressField(mesh, derived.world, p, torsion, lc, compOpts, {
        comps: derived.comps,
        materials: project.materials,
      });
      set({
        analysis: { mesh, stats, torsion, shear, stress, ms: Math.round(performance.now() - t0), at: new Date().toLocaleTimeString() },
        analysing: false,
        bottomTab: 'fea',
        modal: 'feaPreview',
      });
    } catch (e) {
      set({ analysing: false });
      throw e;
    }
  },

  setModal: (m, data) => set({ modal: m, modalData: data ?? null }),
  setBottomTab: (t) => set({ bottomTab: t }),
  setRightTab: (t) => set({ rightTab: t }),
  setView: (v) => set({ view: v }),
  setTool: (t) => set({ tool: t }),
  setSelectionMode: (m) => set({ selectionMode: m, tool: 'select', selectedCorner: null, selectedEdges: [] }),
  setSelectedCorner: (idx) => set({ selectedCorner: idx }),
  setSelectedEdges: (edges) => set({ selectedEdges: edges }),
  applyCornerSmooth: (compId, vertexIndex, mode, sizeMm) => {
    const s = get();
    const comp = s.project.components.find((c) => c.id === compId);
    if (!comp || comp.locked) return false;
    const res = smoothRingCorner(comp.geometry, vertexIndex, mode, sizeMm, comp.transform, true);
    if (!res.applied) return false;
    const pts = res.geometry[0]?.[0] ?? [];
    s.pushHistory(s.project);
    s.updateComponent(comp.id, {
      geometry: res.geometry,
      transform: res.transform,
      source: comp.source.kind === 'custom' ? { ...comp.source, points: pts } : { kind: 'custom', label: comp.name, points: pts },
    });
    set({ selectedCorner: null, selectedEdges: [] });
    return true;
  },
  setCoordMode: (m) => set({ coordMode: m }),
  toggleCoordMode: () => set({ coordMode: get().coordMode === 'relative' ? 'global' : 'relative' }),
  setOpNotice: (n) => set({ opNotice: n }),
  setStressField: (f) => set({ stressField: f }),
  setCanvas: (c) => set({ canvas: { ...get().canvas, ...c } }),
  toggleShow: (k) => set({ show: { ...get().show, [k]: !get().show[k] } }),
  toggleSnapOption: (k) => set({ snapOptions: { ...get().snapOptions, [k]: !get().snapOptions[k] } }),
  setGridStep: (v) => set({ gridStep: v }),
  setLineScale: (v) => set({ lineScale: Math.max(0.3, Math.min(3.5, Math.round(v * 10) / 10)) }),

  newProject: () => {
    const p = emptyProject();
    set({ project: p, derived: derive(p), selection: [], selectedCorner: null, selectedEdges: [], past: [], future: [], analysis: null, dirty: false });
    autosave(p);
  },

  loadProjectText: (text) => {
    const p = parseProject(text);
    set({ project: p, derived: derive(p), selection: [], selectedCorner: null, selectedEdges: [], past: [], future: [], analysis: null, dirty: false });
    autosave(p);
  },

  saveProjectFile: () => serializeProject(get().project),

  recompute: () => set({ derived: derive(get().project) }),

  applyBoolean: (op) => {
    const { project, selection } = get();
    // Preserve selection order so the first selected component is always the base.
    const chosen = selection
      .map((id) => project.components.find((c) => c.id === id))
      .filter((c): c is SectionComponent => !!c);
    if (chosen.length < 1) return;
    if (op !== 'split' && chosen.length < 2) {
      set({ opNotice: { tone: 'warn', text: 'Select at least 2 components for this operation.' } });
      return;
    }

    const geoms = chosen.map((c) => applyTransform(c.geometry, c.transform));
    const remaining = project.components.filter((c) => !selection.includes(c.id));

    if (op === 'split') {
      let pieces: PolySet[] = [];
      if (geoms.length === 1) {
        if (geoms[0].length <= 1) {
          set({ opNotice: { tone: 'warn', text: 'Selected component has a single region — nothing to split.' } });
          return;
        }
        pieces = geoms[0].map((r) => [r]);
      } else {
        const combined = unionSets(geoms);
        if (combined.length > 1) {
          pieces = combined.map((r) => [r]);
        } else {
          // Overlapping selection: partition into non-overlapping fragments.
          let acc: PolySet[] = [geoms[0]];
          let covered: PolySet = geoms[0];
          for (let i = 1; i < geoms.length; i++) {
            const g = geoms[i];
            const nextAcc: PolySet[] = [];
            for (const p of acc) {
              const outside = differenceSets(p, g);
              const inside = intersectSets(p, g);
              if (outside.length) nextAcc.push(outside);
              if (inside.length) nextAcc.push(inside);
            }
            const added = differenceSets(g, covered);
            if (added.length) nextAcc.push(added);
            acc = nextAcc;
            covered = unionSets([covered, g]);
          }
          for (const p of acc) for (const r of p) pieces.push([r]);
        }
      }

      if (pieces.length <= 1) {
        set({ opNotice: { tone: 'warn', text: 'Could not split into multiple parts.' } });
        return;
      }

      const created = pieces.map((g, i) => {
        const centered = centrePolySet(g);
        return {
          id: nextId('c'),
          name: `Split ${i + 1}`,
          color: COLOURS[(remaining.length + i) % COLOURS.length],
          visible: true,
          locked: false,
          materialId: chosen[0].materialId,
          transform: { dx: centered.cx, dy: centered.cy, rot: 0, mirrorX: false, mirrorY: false },
          source: { kind: 'custom' as const, label: 'Split region', points: [] },
          geometry: centered.geometry,
        };
      });
      const next = pruneGroups({ ...project, components: [...remaining, ...created] });
      set({
        project: next,
        selection: created.map((c) => c.id),
        past: [...get().past.slice(-49), project],
        future: [],
        derived: derive(next),
        dirty: true,
        analysis: null,
        opNotice: { tone: 'info', text: `Split into ${created.length} components.` },
      });
      autosave(next);
      return;
    }

    let result: PolySet = geoms[0];
    for (let i = 1; i < geoms.length; i++) {
      if (op === 'union') result = unionSets([result, geoms[i]]);
      else if (op === 'intersect') result = intersectSets(result, geoms[i]);
      else if (op === 'difference') result = differenceSets(result, geoms[i]);
      else if (op === 'xor') result = xorSets(result, geoms[i]);
    }

    if (!result.length || Math.abs(polySetArea(result)) <= 1e-9) {
      set({ opNotice: { tone: 'warn', text: `${op} produced empty geometry — original components kept.` } });
      return;
    }

    const centered = centrePolySet(result);
    const label = op === 'xor' ? 'Exclude' : op.charAt(0).toUpperCase() + op.slice(1);
    const comp: SectionComponent = {
      id: nextId('c'),
      name: `${label} result`,
      color: chosen[0].color || COLOURS[0],
      visible: true,
      locked: false,
      materialId: chosen[0].materialId,
      transform: { dx: centered.cx, dy: centered.cy, rot: 0, mirrorX: false, mirrorY: false },
      source: { kind: 'custom', label: `${label} result`, points: [] },
      geometry: centered.geometry,
    };
    const next = pruneGroups({ ...project, components: [...remaining, comp] });
    set({
      project: next,
      selection: [comp.id],
      past: [...get().past.slice(-49), project],
      future: [],
      derived: derive(next),
      dirty: true,
      analysis: null,
      opNotice: { tone: 'info', text: `${label} applied (${chosen.length} components).` },
    });
    autosave(next);
  },

  mirrorComponents: (ids, axis) => {
    const s = get();
    if (!ids.length) return;
    const next = {
      ...s.project,
      components: s.project.components.map((c) => {
        if (!ids.includes(c.id) || c.locked) return c;
        return {
          ...c,
          transform: {
            ...c.transform,
            mirrorX: axis === 'x' ? !c.transform.mirrorX : c.transform.mirrorX,
            mirrorY: axis === 'y' ? !c.transform.mirrorY : c.transform.mirrorY,
          },
        };
      }),
    };
    set({
      project: next,
      past: [...s.past.slice(-49), s.project],
      future: [],
      derived: derive(next),
      dirty: true,
      analysis: null,
      opNotice: { tone: 'info', text: `Mirrored ${ids.length} component${ids.length === 1 ? '' : 's'} (${axis.toUpperCase()}).` },
    });
    autosave(next);
  },

  alignSelection: (mode) => {
    const s = get();
    const visible = s.project.components.filter((c) => c.visible);
    const { byCompId } = buildEntities(visible);

    // Group-aware deduplication: if user entered a single member of a group, align just that selection;
    // otherwise align each selected entity (group or single component) as a rigid unit.
    const selectedComps = s.selection
      .map((id) => visible.find((c) => c.id === id))
      .filter((c): c is SectionComponent => !!c);
    if (!selectedComps.length) return;

    const entities: Entity[] = [];
    const seen = new Set<string>();
    for (const c of selectedComps) {
      const ent = byCompId.get(c.id);
      if (!ent) continue;
      // If only 1 component inside a multi-member group is explicitly selected, align it individually.
      if (c.groupId && selectedComps.filter((x) => x.groupId === c.groupId).length < ent.memberIds.length) {
        if (!seen.has(`single:${c.id}`)) {
          seen.add(`single:${c.id}`);
          const singleEnt = buildEntities([{ ...c, groupId: undefined }]).entities[0];
          entities.push(singleEnt);
        }
      } else if (!seen.has(ent.key)) {
        seen.add(ent.key);
        entities.push(ent);
      }
    }

    const unlocked = entities.filter((e) => !e.locked);
    if (!unlocked.length) return;

    const env = unlocked.length === 1 ? { xmin: 0, ymin: 0, xmax: 0, ymax: 0 } : unionBBox(unlocked.map((e) => e.bbox));
    const targetX = mode === 'left' ? env.xmin : mode === 'right' ? env.xmax : (env.xmin + env.xmax) / 2;
    const targetY = mode === 'bottom' ? env.ymin : mode === 'top' ? env.ymax : (env.ymin + env.ymax) / 2;

    const deltas = new Map<string, { dx: number; dy: number }>();
    for (const ent of unlocked) {
      let dx = 0;
      let dy = 0;
      if (mode === 'left') dx = targetX - ent.bbox.xmin;
      else if (mode === 'center') dx = targetX - ent.center.x;
      else if (mode === 'right') dx = targetX - ent.bbox.xmax;
      else if (mode === 'top') dy = targetY - ent.bbox.ymax;
      else if (mode === 'middle') dy = targetY - ent.center.y;
      else if (mode === 'bottom') dy = targetY - ent.bbox.ymin;
      for (const id of ent.memberIds) deltas.set(id, { dx, dy });
    }

    const next: ProjectState = {
      ...s.project,
      components: s.project.components.map((c) => {
        const d = deltas.get(c.id);
        if (!d || c.locked || (Math.abs(d.dx) < 1e-9 && Math.abs(d.dy) < 1e-9)) return c;
        return { ...c, transform: { ...c.transform, dx: c.transform.dx + d.dx, dy: c.transform.dy + d.dy } };
      }),
    };

    set({
      project: next,
      past: [...s.past.slice(-49), s.project],
      future: [],
      derived: derive(next),
      dirty: true,
      analysis: null,
      opNotice: {
        tone: 'info',
        text: unlocked.length === 1 ? `Aligned ${mode} to origin.` : `Aligned ${unlocked.length} objects (${mode}).`,
      },
    });
    autosave(next);
  },
}));

export function activeComponent(state: AppState): SectionComponent | null {
  if (state.selection.length !== 1) return null;
  return state.project.components.find((c) => c.id === state.selection[0]) ?? null;
}

export function activeLoadCase(state: AppState): LoadCase {
  return state.project.loadCases.find((l) => l.id === state.project.activeLoadCaseId) ?? state.project.loadCases[0];
}

export function materialOf(state: AppState, id: string): Material {
  return materialById(state.project.materials, id);
}
