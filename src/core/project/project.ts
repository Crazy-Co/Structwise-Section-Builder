/** Project persistence: JSON save/load, autosave and history. */
import type { DesignLimits, ProjectState, ReportOptions } from '../types';
import { BUILTIN_MATERIALS } from '../material/materials';
import { STRESS_FIELD_DEFS } from '../stress/stress';

export const DEFAULT_DESIGN_LIMITS: DesignLimits = {
  code: 'Allowable',
  factorAxial: 0.6,
  factorBending: 0.66,
  factorShear: 0.4,
  factorVm: 0.9,
  phiBending: 0.66,
  phiShear: 0.4,
};

export const DEFAULT_REPORT_OPTIONS: ReportOptions = {
  includeInputs: true,
  includeGeometryDrawing: true,
  includeGeometricProps: true,
  includePrincipalProps: true,
  includeCompositeProps: true,
  includeTorsionShear: true,
  includeStressSummary: true,
  includeInducedForces: true,
  includeStepwiseCalcs: true,
  includeStressPlots: true,
  includeFeMeshPlot: true,
  includeMeshQuality: true,
  includeMethodology: true,
  includeWarnings: true,
  showMeshOnPlots: true,
  plotColumns: 2,
  plotFields: STRESS_FIELD_DEFS.slice(0, 11).map((d) => d.key),
};

export const PROJECT_VERSION = 2;

export interface ProjectFile {
  app: 'Structwise Section Builder';
  version: number;
  savedAt: string;
  project: ProjectState;
}

export function serializeProject(p: ProjectState): string {
  const file: ProjectFile = {
    app: 'Structwise Section Builder',
    version: PROJECT_VERSION,
    savedAt: new Date().toISOString(),
    project: p,
  };
  return JSON.stringify(file, null, 2);
}

export function parseProject(text: string): ProjectState {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('This file is not valid JSON.');
  }
  const obj = parsed as Partial<ProjectFile> & Partial<ProjectState>;
  const project = (obj.project ?? obj) as ProjectState;
  if (!project || !Array.isArray(project.components)) throw new Error('The file does not contain a Structwise project.');
  return {
    ...emptyProject(),
    ...project,
    groups: Array.isArray(project.groups) ? project.groups : [],
    materials: project.materials?.length ? project.materials : BUILTIN_MATERIALS,
    mesh: {
      elementType: project.mesh?.elementType ?? 'tri',
      targetSize: project.mesh?.targetSize ?? 5,
      boundaryRefine: project.mesh?.boundaryRefine ?? false,
    },
    designLimits: project.designLimits ?? { ...DEFAULT_DESIGN_LIMITS },
    reportOptions: project.reportOptions ? { ...DEFAULT_REPORT_OPTIONS, ...project.reportOptions } : { ...DEFAULT_REPORT_OPTIONS },
    loadCases: project.loadCases?.length ? project.loadCases : emptyProject().loadCases,
  };
}

export function emptyProject(): ProjectState {
  return {
    name: 'Untitled Project',
    designation: 'SECTION-1',
    engineer: '',
    notes: '',
    units: 'mm',
    components: [],
    groups: [],
    materials: BUILTIN_MATERIALS,
    referenceMaterialId: 'steel-s355',
    composite: false,
    loadCases: [
      { id: 'lc1', name: 'LC1 — pure bending', N: 0, Mx: 50, My: 0, Vx: 0, Vy: 0, T: 0 },
      { id: 'lc2', name: 'LC2 — axial + shear', N: 200, Mx: 0, My: 0, Vx: 0, Vy: 50, T: 0 },
      { id: 'lc3', name: 'LC3 — torsion', N: 0, Mx: 0, My: 0, Vx: 0, Vy: 0, T: 5 },
    ],
    activeLoadCaseId: 'lc1',
    mesh: { elementType: 'tri', targetSize: 5, boundaryRefine: false },
    designLimits: { ...DEFAULT_DESIGN_LIMITS },
    reportOptions: { ...DEFAULT_REPORT_OPTIONS },
    precision: 3,
  };
}

const AUTOSAVE_KEY = 'structwise.autosave.v2';

export function autosave(p: ProjectState) {
  try {
    localStorage.setItem(AUTOSAVE_KEY, serializeProject(p));
  } catch {
    /* storage may be full or blocked — not fatal */
  }
}

export function readAutosave(): ProjectState | null {
  try {
    const t = localStorage.getItem(AUTOSAVE_KEY);
    if (!t) return null;
    return parseProject(t);
  } catch {
    return null;
  }
}

export function clearAutosave() {
  try {
    localStorage.removeItem(AUTOSAVE_KEY);
  } catch {
    /* ignore */
  }
}

export function downloadBlob(content: string | Blob, filename: string, mime = 'application/json') {
  const blob = typeof content === 'string' ? new Blob([content], { type: mime }) : content;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
