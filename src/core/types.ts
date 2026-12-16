/** Core domain types for Structwise Section Builder. */

export interface Vec {
  x: number;
  y: number;
}
/** Closed ring, first point NOT repeated. */
export type Ring = Vec[];
/** One connected region: outer ring (CCW) followed by hole rings (CW). */
export type Region = Ring[];
/** Several disconnected regions. */
export type PolySet = Region[];

export type TemplateId =
  | 'rect'
  | 'square'
  | 'rhs'
  | 'shs'
  | 'circle'
  | 'chs'
  | 'ibeam'
  | 'tbeam'
  | 'angle_eq'
  | 'angle_uneq'
  | 'double_angle'
  | 'channel'
  | 'double_channel'
  | 'bulb'
  | 'triangle'
  | 'rhombus'
  | 'parallelogram'
  | 'box_girder';

export interface ParamDef {
  key: string;
  label: string;
  unit?: 'length' | 'angle' | '-';
  def: number;
  min?: number;
  max?: number;
  step?: number;
}

export interface TemplateDef {
  id: TemplateId;
  name: string;
  category: string;
  params: ParamDef[];
  /** Builds geometry in local coordinates, bounding box centred on the origin. */
  build: (p: Record<string, number>) => PolySet;
  /** Returns human readable problems; empty array means valid. */
  validate: (p: Record<string, number>) => string[];
  /** Optional dimension annotations for the preview. */
  dims?: (p: Record<string, number>) => DimLine[];
}

export interface DimLine {
  a: Vec;
  b: Vec;
  /** Optional geometry anchor endpoints for perpendicular extension witness lines. */
  wa?: Vec;
  wb?: Vec;
  text: string;
  paramKey?: string;
}

export type ComponentSource =
  | { kind: 'template'; template: TemplateId; params: Record<string, number> }
  | { kind: 'custom'; label: string; points: Vec[]; paths?: { points: Vec[]; thickness: number }[] }
  | { kind: 'database'; dbId: string; lib: string; designation: string }
  | { kind: 'import'; label: string };

export interface Transform {
  dx: number;
  dy: number;
  rot: number; // degrees, CCW
  mirrorX: boolean;
  mirrorY: boolean;
}

export interface ComponentGroup {
  id: string;
  name: string;
}

export interface SectionComponent {
  id: string;
  name: string;
  color: string;
  visible: boolean;
  locked: boolean;
  materialId: string;
  groupId?: string;
  transform: Transform;
  source: ComponentSource;
  /** Resolved geometry in local coordinates (already includes template params). */
  geometry: PolySet;
  /** Optional catalogue values carried through from the database. */
  catalogue?: Record<string, number>;
  dbMeta?: { lib: string; std: string; desig: string; category: string; source: string };
}

export interface Material {
  id: string;
  name: string;
  /** MPa */
  E: number;
  nu: number;
  /** MPa */
  G: number;
  /** kg/m^3 */
  density: number;
  fy: number;
  fu: number;
  color: string;
  builtin: boolean;
  note?: string;
}

export interface LoadCase {
  id: string;
  name: string;
  N: number; // kN, +ve tension
  Mx: number; // kNm, +ve sagging (tension at +y)
  My: number; // kNm, +ve tension at +x
  Vx: number; // kN
  Vy: number; // kN
  T: number; // kNm
}

export type MeshType = 'tri' | 'quad';

export interface MeshSettings {
  elementType?: MeshType;
  targetSize: number;
  boundaryRefine: boolean;
}

export type DesignCode = 'Allowable' | 'AISC-360-LRFD' | 'AISC-360-ASD' | 'Custom';

export interface DesignLimits {
  code: DesignCode;
  /** Reduction factor applied to fy for axial stress (default 0.60) */
  factorAxial?: number;
  /** Reduction factor applied to fy for bending / normal stress (default 0.66) */
  factorBending?: number;
  /** Reduction factor applied to fy for shear & torsion stress (default 0.40) */
  factorShear?: number;
  /** Reduction factor applied to fy for equivalent von Mises stress (default 0.90) */
  factorVm?: number;
  /** Legacy code factors kept for AISC-360 LRFD/ASD presets */
  phiBending: number;
  phiShear: number;
  /** Optional explicit MPa limits (0/null/undefined = auto from reduction factor * fy) */
  allowAxial?: number | null;
  allowBending?: number | null;
  allowShear?: number | null;
  allowTorsion?: number | null;
  allowVm?: number | null;
}

export interface ReportOptions {
  includeInputs: boolean;
  includeGeometryDrawing: boolean;
  includeGeometricProps: boolean;
  includePrincipalProps: boolean;
  includeCompositeProps: boolean;
  includeTorsionShear: boolean;
  includeStressSummary: boolean;
  includeInducedForces: boolean;
  includeStepwiseCalcs: boolean;
  includeStressPlots: boolean;
  includeFeMeshPlot: boolean;
  includeMeshQuality: boolean;
  includeMethodology: boolean;
  includeWarnings: boolean;
  showMeshOnPlots: boolean;
  plotColumns: 2 | 3;
  plotFields: string[];
}

export interface ProjectState {
  name: string;
  designation: string;
  engineer: string;
  notes: string;
  units: 'mm' | 'cm' | 'm' | 'in';
  components: SectionComponent[];
  groups?: ComponentGroup[];
  materials: Material[];
  referenceMaterialId: string;
  composite: boolean;
  loadCases: LoadCase[];
  activeLoadCaseId: string;
  mesh: MeshSettings;
  designLimits?: DesignLimits;
  reportOptions?: ReportOptions;
  precision: number;
}

export type Selection = string[];
