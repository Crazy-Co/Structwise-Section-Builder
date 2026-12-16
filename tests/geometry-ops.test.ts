import { describe, it, expect } from 'vitest';
import {
  applyTransform, differenceSets, extractSnapAnchors, extractSnapData, intersectSets, measureEdges, measureParallelEdges, measurePoints, moveRingEdge, polySetCentroid, segmentInRect, setRingEdgeLength,
  setRingVertex, sharedCornerOfEdges, smoothRingCorner, snapMoveAuto, snapMoveToTargets, snapPointAuto, unionSets, visibleGridStep, xorSets,
} from '../src/core/geometry/ops';
import { vdist } from '../src/core/geometry/poly';
import { buildTemplate, defaultParams, geometryFromDb, sectionThicknessAnnotations, templateById } from '../src/core/geometry/shapes';
import { filterSections, valueOf } from '../src/core/db';
import type { DbSection } from '../src/core/types';
import { polySetArea, ringSelfIntersects, bboxOf } from '../src/core/geometry/poly';
import { BUILTIN_MATERIALS, compositeSection, resolveComponents, resolveModelMaterial } from '../src/core/material/materials';
import { recognizeFreehand } from '../src/core/geometry/recognize';
import { computeRelativeDims, layoutScreenBadges } from '../src/core/geometry/relativeDims';
import { computeProperties } from '../src/core/props/properties';
import { shearAreas, shearStressAt } from '../src/core/props/shear';
import { generateMesh, meshStats } from '../src/core/mesh/mesh';
import { solveTorsion } from '../src/core/props/torsion';
import { allowableForKey, computeStressField, stressComponentSummary } from '../src/core/stress/stress';
import { jetRgb } from '../src/core/stress/contourPlot';
import { buildReport } from '../src/core/report/report';
import { DEFAULT_REPORT_OPTIONS, emptyProject } from '../src/core/project/project';
import { evalMathExpr, isExpressionText } from '../src/ui/mathExpr';
import { useStore } from '../src/ui/store';

describe('geometry operations', () => {
  it('handles mirrored and clockwise polygons without losing area', () => {
    const rect = buildTemplate('rect', { b: 100, h: 200 });
    const mirrored = applyTransform(rect, { dx: 50, dy: 0, rot: 0, mirrorX: true, mirrorY: false });
    expect(polySetArea(mirrored)).toBeCloseTo(20000, 3);
    const u = unionSets([rect, mirrored]);
    expect(polySetArea(u)).toBeCloseTo(30000, 3);

    // Clockwise input polygon
    const cw = [[[{ x: 0, y: 0 }, { x: 0, y: 50 }, { x: 50, y: 50 }, { x: 50, y: 0 }]]];
    const uCw = unionSets([cw]);
    expect(polySetArea(uCw)).toBeCloseTo(2500, 3);
  });

  it('performs union, intersection, difference, xor and split in selection order', () => {
    const s = useStore.getState();
    s.newProject();
    s.addTemplate('rect', { b: 200, h: 100 });
    s.addTemplate('rect', { b: 100, h: 200 });
    const comps = useStore.getState().project.components;
    expect(comps).toHaveLength(2);

    // Select second component first as base, then first component -> difference keeps vertical excess
    useStore.getState().select([comps[1].id, comps[0].id]);
    useStore.getState().applyBoolean('difference');
    const afterDiff = useStore.getState().project.components;
    expect(afterDiff).toHaveLength(1);
    expect(polySetArea(afterDiff[0].geometry)).toBeCloseTo(10000, 2);

    // Split should separate the two disconnected regions (top and bottom halves)
    useStore.getState().applyBoolean('split');
    const afterSplit = useStore.getState().project.components;
    expect(afterSplit).toHaveLength(2);
    expect(polySetArea(afterSplit[0].geometry)).toBeCloseTo(5000, 2);
    expect(polySetArea(afterSplit[1].geometry)).toBeCloseTo(5000, 2);

    // Union & intersect sanity
    const a = applyTransform(buildTemplate('rect', { b: 100, h: 100 }), { dx: 0, dy: 0, rot: 0, mirrorX: false, mirrorY: false });
    const b = applyTransform(buildTemplate('rect', { b: 100, h: 100 }), { dx: 50, dy: 0, rot: 0, mirrorX: false, mirrorY: false });
    expect(polySetArea(intersectSets(a, b))).toBeCloseTo(5000, 2);
    expect(polySetArea(xorSets(a, b))).toBeCloseTo(10000, 2);
    expect(polySetArea(differenceSets(a, b))).toBeCloseTo(5000, 2);
  });

  it('preserves originals when boolean operation produces empty geometry', () => {
    const s = useStore.getState();
    s.newProject();
    s.addTemplate('rect', { b: 50, h: 50 });
    s.addTemplate('rect', { b: 50, h: 50 });
    const comps = useStore.getState().project.components;
    useStore.getState().updateTransform(comps[1].id, { dx: 300, dy: 0 });
    useStore.getState().select([comps[0].id, comps[1].id]);
    useStore.getState().applyBoolean('intersect');
    expect(useStore.getState().project.components).toHaveLength(2);
    expect(useStore.getState().opNotice?.tone).toBe('warn');
  });

  it('supports selectAll, duplicate (Ctrl+D) with undo, and copy/cut/paste (Ctrl+C/X/V)', () => {
    const s = useStore.getState();
    s.newProject();
    s.addTemplate('rect', { b: 100, h: 100 });
    s.addTemplate('circle', { d: 80 });

    useStore.getState().selectAll();
    expect(useStore.getState().selection).toHaveLength(2);

    // Duplicate selection
    useStore.getState().duplicateComponents(useStore.getState().selection);
    expect(useStore.getState().project.components).toHaveLength(4);
    expect(useStore.getState().selection).toHaveLength(2);

    // Undo duplicate
    useStore.getState().undo();
    expect(useStore.getState().project.components).toHaveLength(2);

    // Copy & Paste twice with progressive offset
    useStore.getState().selectAll();
    useStore.getState().copyComponents(useStore.getState().selection);
    useStore.getState().pasteComponents();
    useStore.getState().pasteComponents();
    const comps = useStore.getState().project.components;
    expect(comps).toHaveLength(6);
    expect(comps[4].transform.dx).toBe(50); // 2 * gridStep(25)
    expect(comps[2].transform.dx).toBe(25);

    // Cut removes and puts on clipboard
    useStore.getState().cutComponents([comps[0].id]);
    expect(useStore.getState().project.components).toHaveLength(5);
    useStore.getState().pasteComponents();
    expect(useStore.getState().project.components).toHaveLength(6);
  });
});

describe('freehand shape detection', () => {
  it('recognizes a hand-drawn circle', () => {
    const pts = Array.from({ length: 40 }, (_, i) => {
      const a = (2 * Math.PI * i) / 40;
      const r = 80 + Math.sin(i * 3) * 2;
      return { x: 100 + r * Math.cos(a), y: -50 + r * Math.sin(a) };
    });
    pts.push(pts[0]);
    const res = recognizeFreehand(pts, 5);
    expect(res?.template).toBe('circle');
    expect(res?.params?.d).toBeGreaterThan(140);
    expect(res?.dx).toBeCloseTo(100, -1);
  });

  it('recognizes a hand-drawn rectangle', () => {
    const pts = [
      { x: 0, y: 0 }, { x: 100, y: 1 }, { x: 200, y: 0 },
      { x: 201, y: 60 }, { x: 199, y: 120 },
      { x: 100, y: 121 }, { x: 0, y: 119 },
      { x: -1, y: 60 }, { x: 0, y: 2 },
    ];
    const res = recognizeFreehand(pts, 5);
    expect(res?.template).toBe('rect');
    expect(res?.params?.b).toBeCloseTo(200, -1);
    expect(res?.params?.h).toBeCloseTo(120, -1);
  });

  it('recognizes a hand-drawn square, rhombus, and parallelogram with editable template dims', () => {
    // Square
    const sqPts = [
      { x: 0, y: 0 }, { x: 60, y: 1 }, { x: 120, y: 0 },
      { x: 119, y: 60 }, { x: 120, y: 120 },
      { x: 60, y: 121 }, { x: 0, y: 120 },
      { x: -1, y: 60 }, { x: 0, y: 2 },
    ];
    const sq = recognizeFreehand(sqPts, 5);
    expect(sq?.template).toBe('square');
    expect(sq?.params?.a).toBeCloseTo(120, -1);

    // Rhombus (diamond: d1=180, d2=120)
    const rhPts = [
      { x: 0, y: -60 }, { x: 45, y: -30 }, { x: 90, y: 0 },
      { x: 45, y: 31 }, { x: 0, y: 60 },
      { x: -45, y: 29 }, { x: -90, y: 0 },
      { x: -45, y: -30 }, { x: 0, y: -58 },
    ];
    const rh = recognizeFreehand(rhPts, 5);
    expect(rh?.template).toBe('rhombus');
    expect(rh?.params?.d1).toBeCloseTo(180, -1);
    expect(rh?.params?.d2).toBeCloseTo(120, -1);

    // Parallelogram (b=200, h=120, skew=60)
    const paPts = [
      { x: 0, y: 0 }, { x: 100, y: 1 }, { x: 200, y: 0 },
      { x: 230, y: 60 }, { x: 260, y: 120 },
      { x: 160, y: 121 }, { x: 60, y: 120 },
      { x: 30, y: 60 }, { x: 1, y: 2 },
    ];
    const pa = recognizeFreehand(paPts, 5);
    expect(pa?.template).toBe('parallelogram');
    expect(pa?.params?.b).toBeCloseTo(200, -1);
    expect(pa?.params?.h).toBeCloseTo(120, -1);
    expect(pa?.params?.skew).toBeCloseTo(60, -1);
  });

  it('recognizes a hand-drawn L-angle', () => {
    const pts = [
      { x: 0, y: 0 }, { x: 120, y: 0 }, { x: 120, y: 20 },
      { x: 20, y: 20 }, { x: 20, y: 150 }, { x: 0, y: 150 }, { x: 0, y: 2 },
    ];
    const res = recognizeFreehand(pts, 5);
    expect(res?.template).toBe('angle_uneq');
  });

  it('recognizes a straight open stroke as a plate/bar', () => {
    const pts = [{ x: 0, y: 0 }, { x: 50, y: 1 }, { x: 100, y: 0 }, { x: 150, y: 0 }];
    const res = recognizeFreehand(pts, 5);
    expect(res?.template).toBe('rect');
    expect(res?.params?.b).toBe(150);
  });

  it('auto-names duplicated and pasted objects sequentially without collisions', () => {
    const s = useStore.getState();
    s.newProject();
    s.addTemplate('rect', { b: 200, h: 16 });
    const id = useStore.getState().project.components[0].id;
    useStore.getState().updateComponent(id, { name: 'Flange 200x16' });

    useStore.getState().select([id]);
    useStore.getState().duplicateComponents([id]);
    useStore.getState().select([id]);
    useStore.getState().duplicateComponents([id]);
    const copy2Id = useStore.getState().selection[0];
    useStore.getState().duplicateComponents([copy2Id]);

    const names = useStore.getState().project.components.map((c) => c.name);
    expect(names).toEqual(['Flange 200x16', 'Flange 200x16 copy', 'Flange 200x16 copy 2', 'Flange 200x16 copy 3']);
  });
});

describe('grouping and center-to-center relative dimensioning', () => {
  it('computes center-to-center origin and pairwise dimensions for components', () => {
    const s = useStore.getState();
    s.newProject();
    s.addTemplate('rect', { b: 100, h: 100 });
    s.addTemplate('rect', { b: 100, h: 100 });
    const comps = useStore.getState().project.components;

    useStore.getState().updateTransform(comps[1].id, { dx: 140, dy: 20 });
    const updated = useStore.getState().project.components;

    const singleDims = computeRelativeDims(updated, [comps[1].id], 1);
    expect(singleDims.find((d) => d.labelPrefix === 'x₀')?.rawValue).toBeCloseTo(140, 3);
    expect(singleDims.find((d) => d.labelPrefix === 'y₀')?.rawValue).toBeCloseTo(20, 3);
    expect(singleDims.find((d) => d.labelPrefix === 'Δx')?.rawValue).toBeCloseTo(140, 3);
    expect(singleDims.find((d) => d.labelPrefix === 'Δy')?.rawValue).toBeCloseTo(20, 3);

    const pairDims = computeRelativeDims(updated, [comps[0].id, comps[1].id], 1);
    expect(pairDims.some((d) => d.mode === 'origin')).toBe(false);
    expect(pairDims.find((d) => d.labelPrefix === 'Δx')?.rawValue).toBeCloseTo(140, 3);
    expect(pairDims.find((d) => d.labelPrefix === 'Δx')?.targetIds).toEqual([comps[1].id]);
  });

  it('groups objects, preserves groups on duplication, and gives center-to-center group distances', () => {
    const s = useStore.getState();
    s.newProject();
    s.addTemplate('rect', { b: 40, h: 40 });
    s.addTemplate('rect', { b: 40, h: 40 });
    const [a, b] = useStore.getState().project.components;
    useStore.getState().updateTransform(a.id, { dx: -20, dy: 0 });
    useStore.getState().updateTransform(b.id, { dx: 20, dy: 0 });

    // Group A + B -> group center is at (0, 0)
    useStore.getState().select([a.id, b.id]);
    useStore.getState().groupSelection();
    expect(useStore.getState().project.groups).toHaveLength(1);

    // Duplicate the group -> creates Group 1 copy shifted by +gridStep (25, 25)
    useStore.getState().duplicateComponents(useStore.getState().selection);
    const st = useStore.getState();
    expect(st.project.groups).toHaveLength(2);
    expect(st.project.groups?.map((g) => g.name)).toEqual(['Group 1', 'Group 1 copy']);

    // Select both groups: first Group 1 (center 0,0), then Group 1 copy (center 25,25)
    const g1Ids = st.project.components.filter((c) => c.groupId === st.project.groups![0].id).map((c) => c.id);
    const g2Ids = st.project.components.filter((c) => c.groupId === st.project.groups![1].id).map((c) => c.id);
    const groupPairDims = computeRelativeDims(st.project.components, [...g1Ids, ...g2Ids], 1);
    const dx = groupPairDims.find((d) => d.labelPrefix === 'Δx');
    const dy = groupPairDims.find((d) => d.labelPrefix === 'Δy');
    expect(dx?.rawValue).toBeCloseTo(25, 3);
    expect(dy?.rawValue).toBeCloseTo(25, 3);
    expect(dx?.targetIds).toEqual(g2Ids);

    // Ungroup clears groupId
    st.select(g2Ids);
    st.ungroupSelection();
    expect(useStore.getState().project.groups).toHaveLength(1);
  });

  it('aligns left, center, right, top, middle, and bottom across components and groups', () => {
    const s = useStore.getState();
    s.newProject();
    // 100x40 at (0, 0) -> x: [-50..50], y: [-20..20]
    s.addTemplate('rect', { b: 100, h: 40 });
    // 40x20 at (100, 80) -> x: [80..120], y: [70..90]
    s.addTemplate('rect', { b: 40, h: 20 });
    const [a, b] = useStore.getState().project.components;
    useStore.getState().updateTransform(b.id, { dx: 100, dy: 80 });
    useStore.getState().select([a.id, b.id]);

    // Align Left: both left edges align to -50 -> b moves from 100 (xmin=80) to dx=-30 (xmin=-50)
    useStore.getState().alignSelection('left');
    expect(useStore.getState().project.components[1].transform.dx).toBeCloseTo(-30, 5);
    useStore.getState().undo();

    // Align Right: envelope xmax=120 -> a moves to dx=70 (xmax=120)
    useStore.getState().alignSelection('right');
    expect(useStore.getState().project.components[0].transform.dx).toBeCloseTo(70, 5);
    useStore.getState().undo();

    // Align Center: envelope x=[-50..120], center=35 -> both centers at 35
    useStore.getState().alignSelection('center');
    expect(useStore.getState().project.components[0].transform.dx).toBeCloseTo(35, 5);
    expect(useStore.getState().project.components[1].transform.dx).toBeCloseTo(35, 5);
    useStore.getState().undo();

    // Align Top: envelope ymax=90 -> a moves to dy=70 (ymax=90)
    useStore.getState().alignSelection('top');
    expect(useStore.getState().project.components[0].transform.dy).toBeCloseTo(70, 5);
    useStore.getState().undo();

    // Align Bottom: envelope ymin=-20 -> b moves to dy=-10 (ymin=-20)
    useStore.getState().alignSelection('bottom');
    expect(useStore.getState().project.components[1].transform.dy).toBeCloseTo(-10, 5);
    useStore.getState().undo();

    // Align Middle: envelope y=[-20..90], middle=35 -> both centers at y=35
    useStore.getState().alignSelection('middle');
    expect(useStore.getState().project.components[0].transform.dy).toBeCloseTo(35, 5);
    expect(useStore.getState().project.components[1].transform.dy).toBeCloseTo(35, 5);

    // Single selection aligns to origin (0, 0)
    useStore.getState().select([a.id]);
    useStore.getState().alignSelection('center');
    useStore.getState().alignSelection('middle');
    expect(useStore.getState().project.components[0].transform.dx).toBeCloseTo(0, 5);
    expect(useStore.getState().project.components[0].transform.dy).toBeCloseTo(0, 5);
  });

  it('renames components and groups with trimming, empty guard, and undo', () => {
    const s = useStore.getState();
    s.newProject();
    s.addTemplate('rect', { b: 100, h: 40 });
    s.addTemplate('rect', { b: 100, h: 40 });
    const [a, b] = useStore.getState().project.components;

    useStore.getState().renameComponent(a.id, '  Top Flange  ');
    expect(useStore.getState().project.components[0].name).toBe('Top Flange');
    useStore.getState().renameComponent(a.id, '   '); // blank ignored
    expect(useStore.getState().project.components[0].name).toBe('Top Flange');

    useStore.getState().select([a.id, b.id]);
    useStore.getState().groupSelection();
    const gid = useStore.getState().project.groups![0].id;
    useStore.getState().renameGroup(gid, '  Girder Assembly  ');
    expect(useStore.getState().project.groups![0].name).toBe('Girder Assembly');

    useStore.getState().undo();
    expect(useStore.getState().project.groups![0].name).toBe('Group 1');
  });
});

describe('algebra expression evaluator', () => {
  it('evaluates arithmetic, parentheses, powers, functions, and leading =', () => {
    expect(evalMathExpr('200 + 50')).toBe(250);
    expect(evalMathExpr('=(300 - 24) / 2')).toBe(138);
    expect(evalMathExpr('10 * 2.5 - 5')).toBe(20);
    expect(evalMathExpr('2^3 + 4')).toBe(12);
    expect(evalMathExpr('-50 + 12.5')).toBe(-37.5);
    expect(evalMathExpr('sqrt(144) * 2')).toBe(24);
    expect(evalMathExpr('abs(-45)')).toBe(45);
    expect(evalMathExpr('10 / 0')).toBeNull();
    expect(evalMathExpr('200 +')).toBeNull();
    expect(evalMathExpr('alert(1)')).toBeNull();
    expect(isExpressionText('-12.5')).toBe(false);
    expect(isExpressionText('200+50')).toBe(true);
    expect(isExpressionText('=150')).toBe(true);
  });
});

describe('custom polygon side and vertex editing', () => {
  it('updates an arbitrary polygon side length and vertex while keeping world anchors consistent', () => {
    // 5-sided pentagon-like custom polygon centered near origin
    const poly = [[
      [
        { x: -50, y: -40 },
        { x: 50, y: -40 },
        { x: 70, y: 10 },
        { x: 0, y: 60 },
        { x: -70, y: 10 },
      ],
    ]];
    const t0 = { dx: 100, dy: 50, rot: 0, mirrorX: false, mirrorY: false };

    // Edge 0 is from (-50,-40) to (50,-40), length 100 -> set to 140
    const res1 = setRingEdgeLength(poly, 0, 140, t0);
    const r1 = res1.geometry[0][0];
    expect(vdist(r1[0], r1[1])).toBeCloseTo(140, 4);
    // Anchor vertex 0 stayed at world (50, 10)
    const world1 = applyTransform(res1.geometry, res1.transform)[0][0];
    expect(world1[0].x).toBeCloseTo(50, 4);
    expect(world1[0].y).toBeCloseTo(10, 4);

    // Move vertex 3 (top apex) to local (0, 90)
    const res2 = setRingVertex(res1.geometry, 3, { x: 0, y: 90 }, res1.transform, true);
    const world2 = applyTransform(res2.geometry, res2.transform)[0][0];
    expect(world2.length).toBe(5);
    expect(Math.max(...world2.map((p) => p.y))).toBeGreaterThan(Math.max(...world1.map((p) => p.y)));
  });

  it('switches between global and relative dimensioning modes', () => {
    const s = useStore.getState();
    s.newProject();
    s.addTemplate('rect', { b: 60, h: 60 });
    s.addTemplate('rect', { b: 60, h: 60 });
    const [a, b] = useStore.getState().project.components;
    useStore.getState().updateTransform(b.id, { dx: 120, dy: 40 });
    const comps = useStore.getState().project.components;

    const rel = computeRelativeDims(comps, [a.id, b.id], 1, 'relative');
    expect(rel.some((d) => d.labelPrefix === 'Δx')).toBe(true);
    expect(rel.some((d) => d.mode === 'origin')).toBe(false);

    const glob = computeRelativeDims(comps, [a.id, b.id], 1, 'global');
    expect(glob.some((d) => d.labelPrefix === 'x₀')).toBe(true);
    expect(glob.find((d) => d.labelPrefix === 'x₀')?.rawValue).toBeCloseTo(120, 4);
    expect(glob.some((d) => d.labelPrefix === 'Δx')).toBe(false);
  });

  it('fillets and chamfers a selected corner or adjacent edges pair with undo', () => {
    expect(sharedCornerOfEdges(4, 0, 1)).toBe(1);
    expect(sharedCornerOfEdges(4, 3, 0)).toBe(0);
    expect(sharedCornerOfEdges(4, 0, 2)).toBeNull();

    const id = { dx: 0, dy: 0, rot: 0, mirrorX: false, mirrorY: false };
    const rect = buildTemplate('rect', { b: 100, h: 100 });
    const chamfered = smoothRingCorner(rect, 1, 'chamfer', 20, id);
    expect(chamfered.applied).toBe(true);
    expect(ringSelfIntersects(chamfered.geometry[0][0])).toBe(false);
    expect(polySetArea(chamfered.geometry)).toBeCloseTo(10000 - 0.5 * 20 * 20, 3);

    const filleted = smoothRingCorner(rect, 1, 'fillet', 20, id);
    expect(filleted.applied).toBe(true);
    expect(ringSelfIntersects(filleted.geometry[0][0])).toBe(false);
    expect(polySetArea(filleted.geometry)).toBeCloseTo(10000 - (1 - Math.PI / 4) * 20 * 20, -1);

    // Reflex (concave) inner corner of an L-angle adds fillet area
    const angle = buildTemplate('angle_eq', { b: 100, t: 10, r1: 0, r2: 0 });
    const baseArea = polySetArea(angle);
    const angleFilleted = smoothRingCorner(angle, 3, 'fillet', 10, id);
    expect(angleFilleted.applied).toBe(true);
    expect(polySetArea(angleFilleted.geometry)).toBeGreaterThan(baseArea + 15);

    // Store action converts template to custom, updates area, and supports undo
    const s = useStore.getState();
    s.newProject();
    s.addTemplate('rect', { b: 100, h: 100 });
    const comp = useStore.getState().project.components[0];
    const corner = sharedCornerOfEdges(4, 0, 1)!;
    expect(useStore.getState().applyCornerSmooth(comp.id, corner, 'chamfer', 10)).toBe(true);
    expect(useStore.getState().derived.totalArea).toBeCloseTo(10000 - 50, 3);
    expect(useStore.getState().project.components[0].source.kind).toBe('custom');
    useStore.getState().undo();
    expect(useStore.getState().derived.totalArea).toBeCloseTo(10000, 3);
  });

  it('measures dx, dy, length between two nodes and perpendicular distance between parallel lines', () => {
    const m = measurePoints({ x: 10, y: 20 }, { x: 40, y: 60 });
    expect(m.dx).toBe(30);
    expect(m.dy).toBe(40);
    expect(m.absDx).toBe(30);
    expect(m.absDy).toBe(40);
    expect(m.length).toBeCloseTo(50, 6);

    const pHoriz = measureParallelEdges({ x: -75, y: 150 }, { x: 75, y: 150 }, { x: 75, y: -150 }, { x: -75, y: -150 });
    expect(pHoriz.parallel).toBe(true);
    if (pHoriz.parallel) {
      expect(pHoriz.distance).toBeCloseTo(300, 6);
      expect(pHoriz.dx).toBeCloseTo(0, 6);
      expect(pHoriz.dy).toBeCloseTo(300, 6);
    }

    const off = 100 * Math.SQRT1_2;
    const pDiag = measureParallelEdges({ x: 0, y: 0 }, { x: 100, y: 100 }, { x: -off, y: off }, { x: 100 - off, y: 100 + off });
    expect(pDiag.parallel).toBe(true);
    if (pDiag.parallel) {
      expect(pDiag.distance).toBeCloseTo(100, 5);
      expect(pDiag.dx).toBeCloseTo(off, 5);
      expect(pDiag.dy).toBeCloseTo(off, 5);
    }

    const nonPar = measureParallelEdges({ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 100 });
    expect(nonPar.parallel).toBe(false);
    if (!nonPar.parallel) expect(nonPar.angleDeg).toBeCloseTo(90, 4);
  });

  it('places template dimension pills outside geometry without overlapping each other', () => {
    for (const id of ['ibeam', 'bulb', 'angle_eq', 'double_angle', 'channel'] as const) {
      const p = defaultParams(id);
      const geo = buildTemplate(id, p);
      const bb = bboxOf(geo);
      const scale = 1.4;
      const toScreen = (v: { x: number; y: number }) => ({ x: 400 + v.x * scale, y: 300 - v.y * scale });
      const dims = templateById(id).dims!(p);
      const items = dims.map((d, i) => {
        const a = toScreen(d.a);
        const b = toScreen(d.b);
        return { key: `${id}-${i}`, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, text: d.text, priority: 20 };
      });
      const p0 = toScreen({ x: bb.xmin, y: bb.ymax });
      const p1 = toScreen({ x: bb.xmax, y: bb.ymin });
      const obstacles = [{ x0: p0.x - 4, y0: p0.y - 4, x1: p1.x + 4, y1: p1.y + 4 }];
      const placed = layoutScreenBadges(items, { w: 800, h: 600 }, obstacles);
      // Every pill must fit without overlapping geometry or being pushed far from its dim anchor
      for (const it of items) {
        const pl = placed.get(it.key)!;
        expect(pl.shifted).toBe(false);
      }
    }
  });
});

describe('FEA net compression & tension resultants', () => {
  it('integrates exact tension/compression forces and lever arm for bending and axial load', () => {
    const geo = buildTemplate('rect', { b: 200, h: 300 });
    const props = computeProperties(geo);
    const meshCoarse = generateMesh(geo, 20, false);
    const meshRefined = generateMesh(geo, 20, true);
    expect(meshRefined.tris.length).toBeGreaterThan(meshCoarse.tris.length);

    const torsion = solveTorsion(meshRefined, geo, { x: props.cx, y: props.cy }, props.Ix, props.Iy, props.Ixy);

    // Pure bending Mx = 60 kNm: for 200x300 rect, lever arm = 2/3 * 300 = 200 mm, T = -C = 60/0.2 = 300 kN
    const pureBend = computeStressField(meshRefined, geo, props, torsion, {
      id: 'lc-bend', name: 'Bend', N: 0, Mx: 60, My: 0, Vx: 0, Vy: 0, T: 0,
    });
    expect(pureBend.resultants.netTensionForce).toBeCloseTo(300, 0);
    expect(pureBend.resultants.netCompressionForce).toBeCloseTo(-300, 0);
    expect(pureBend.resultants.netForceSum).toBeCloseTo(0, 1);
    expect(pureBend.resultants.leverArm).toBeCloseTo(200, 0);
    expect(pureBend.resultants.bendCouple).toBeCloseTo(60, 1);

    // Axial + bending: N = 120 kN, Mx = 60 kNm -> T + C = 120 kN
    const combined = computeStressField(meshRefined, geo, props, torsion, {
      id: 'lc-comb', name: 'Combined', N: 120, Mx: 60, My: 0, Vx: 0, Vy: 0, T: 0,
    });
    expect(combined.resultants.netForceSum).toBeCloseTo(120, 0);
    expect(combined.resultants.netTensionForce).toBeGreaterThan(300);
    expect(Math.abs(combined.resultants.netCompressionForce)).toBeLessThan(300);
  });
});

describe('fillet rings & RCC composite solving', () => {
  it('builds non-self-intersecting rolled fillets for I-beam, channel and tee sections', () => {
    for (const id of ['ibeam', 'channel', 'tbeam'] as const) {
      const poly = buildTemplate(id, defaultParams(id));
      expect(poly.length).toBeGreaterThan(0);
      for (const region of poly) {
        for (const ring of region) expect(ringSelfIntersects(ring)).toBe(false);
      }
    }
  });

  it('supports root radius r1, toe radius r2, and flange slope alpha on I-beam and hot-rolled DB I sections', () => {
    const ib = templateById('ibeam');
    expect(ib.params.some((p) => p.key === 'r1')).toBe(true);
    expect(ib.params.some((p) => p.key === 'r2')).toBe(true);
    expect(ib.params.find((p) => p.key === 'alpha')?.unit).toBe('angle');
    expect(ib.validate({ h: 300, b: 150, tw: 8, tf: 12, r1: 10, r2: 13, alpha: 0 })).toContain('Toe radius cannot exceed the flange tip thickness.');
    expect(ib.validate({ h: 300, b: 50, tw: 10, tf: 16, r1: 12, r2: 10, alpha: 0 })).toContain('Root and toe radii exceed the flange overhang.');
    expect(ib.validate({ h: 300, b: 200, tw: 10, tf: 6, r1: 6, r2: 2, alpha: 10 })).toContain('Flange slope makes the flange tip thickness zero or negative.');

    const h = 400, b = 200, tw = 10, tf = 16, r1 = 14, r2 = 6;
    const poly = buildTemplate('ibeam', { h, b, tw, tf, r1, r2, alpha: 0 });
    const polyNoToe = buildTemplate('ibeam', { h, b, tw, tf, r1, r2: 0, alpha: 0 });
    expect(ringSelfIntersects(poly[0][0])).toBe(false);
    const plain = 2 * b * tf + (h - 2 * tf) * tw;
    const expected = plain + 4 * (1 - Math.PI / 4) * (r1 * r1 - r2 * r2);
    expect(Math.abs(polySetArea(poly) - expected) / expected).toBeLessThan(0.002);
    expect(polySetArea(polyNoToe) - polySetArea(poly)).toBeCloseTo(4 * (1 - Math.PI / 4) * r2 * r2, -1);

    // Tapered hot-rolled I-section (alpha = 8 deg, tf = mean thickness) stays non-self-intersecting with same nominal flange area
    const sloped = buildTemplate('ibeam', { h: 200, b: 100, tw: 6, tf: 10, r1: 10, r2: 5, alpha: 8 });
    expect(ringSelfIntersects(sloped[0][0])).toBe(false);
    const slopedPlain = buildTemplate('ibeam', { h: 200, b: 100, tw: 6, tf: 10, r1: 0, r2: 0, alpha: 8 });
    expect(polySetArea(slopedPlain)).toBeCloseTo(2 * 100 * 10 + (200 - 20) * 6, 3);

    const dbHot = geometryFromDb('I_TAPERED', { h: 200, b: 100, tw: 5.7, tf: 10, r1: 11, r2: 5.5, slope_deg: -8 });
    const dbNoToe = geometryFromDb('I_TAPERED', { h: 200, b: 100, tw: 5.7, tf: 10, r1: 11, r2: 0, slope_deg: -8 });
    expect(ringSelfIntersects(dbHot[0][0])).toBe(false);
    expect(polySetArea(dbNoToe) - polySetArea(dbHot)).toBeLessThan(4 * (1 - Math.PI / 4) * 5.5 * 5.5);
    expect(polySetArea(dbNoToe) - polySetArea(dbHot)).toBeGreaterThan(0);
  });

  it('solves RCC beam composite transformed properties & modular-ratio stresses accurately', () => {
    const conc = {
      id: 'c1', name: 'Concrete', color: '#94A3B8', visible: true, locked: false, materialId: 'concrete-m30',
      transform: { dx: 0, dy: 0, rot: 0, mirrorX: false, mirrorY: false },
      source: { kind: 'template' as const, template: 'rect' as const, params: { b: 300, h: 500 } },
      geometry: buildTemplate('rect', { b: 300, h: 500 }),
    };
    const rebars = ([-90, 0, 90] as const).map((dx, i) => ({
      id: `r${i}`, name: `Bar ${i}`, color: '#C05621', visible: true, locked: false, materialId: 'steel-s355',
      transform: { dx, dy: -200, rot: 0, mirrorX: false, mirrorY: false },
      source: { kind: 'template' as const, template: 'circle' as const, params: { d: 20 } },
      geometry: buildTemplate('circle', { d: 20 }),
    }));
    const resolved = resolveComponents([conc, ...rebars], BUILTIN_MATERIALS);
    const barPolyArea = polySetArea(rebars[0].geometry);
    expect(Math.abs(barPolyArea - Math.PI * 100) / (Math.PI * 100)).toBeLessThan(0.005);
    expect(polySetArea(resolved[0].net)).toBeCloseTo(150000 - 3 * barPolyArea, 3);
    expect(polySetArea(resolved[1].net)).toBeCloseTo(barPolyArea, 3);

    const comp = compositeSection(resolved, BUILTIN_MATERIALS, 'concrete-m30');
    expect(comp.multiMaterial).toBe(true);
    const m = 200000 / 27386;
    expect(comp.areaTransformed).toBeCloseTo(150000 + (m - 1) * 3 * barPolyArea, 1);

    const world = resolved.flatMap((r) => r.net);
    const baseProps = computeProperties(world);
    const mesh = generateMesh(world, 10, true);
    const torsion = solveTorsion(mesh, world, { x: baseProps.cx, y: baseProps.cy }, baseProps.Ix, baseProps.Iy, baseProps.Ixy);
    const stress = computeStressField(
      mesh, world, baseProps, torsion,
      { id: 'lc1', name: 'Bend', N: 0, Mx: 50, My: 0, Vx: 0, Vy: 0, T: 0 },
      { composite: comp, comps: resolved, materials: BUILTIN_MATERIALS, referenceMaterialId: 'concrete-m30' },
    );
    expect(stress.resultants.bendCouple).toBeCloseTo(50, 0);
    expect(Math.abs(stress.resultants.netForceSum)).toBeLessThan(2);

    // Check modular ratio n = Es/Ec on steel rebar nodes near y = -200 vs concrete at same y
    const steelIdx = mesh.nodes.findIndex((p) => Math.hypot(p.x, p.y + 200) < 9);
    const concIdx = mesh.nodes.findIndex((p) => Math.abs(p.x - 130) < 15 && Math.abs(p.y + 200) < 15);
    expect(steelIdx).toBeGreaterThanOrEqual(0);
    expect(concIdx).toBeGreaterThanOrEqual(0);
    const sigmaSteel = (50e6 / comp.Ix) * (mesh.nodes[steelIdx].y - comp.cy) * m;
    const sigmaConc = (50e6 / comp.Ix) * (mesh.nodes[concIdx].y - comp.cy);
    expect(stress.sigmaNormal[steelIdx]).toBeCloseTo(sigmaSteel, 2);
    expect(stress.sigmaNormal[concIdx]).toBeCloseTo(sigmaConc, 2);
  });

  it('computes individual axial, Mx/My bending, Vx/Vy shear, torsion and effective stress components', () => {
    const geo = buildTemplate('rect', { b: 100, h: 200 });
    const props = computeProperties(geo);
    const mesh = generateMesh(geo, 20, false);
    const torsion = solveTorsion(mesh, geo, { x: props.cx, y: props.cy }, props.Ix, props.Iy, props.Ixy);
    const f = computeStressField(mesh, geo, props, torsion, {
      id: 'lc-all', name: 'All', N: 100, Mx: 20, My: 10, Vx: 30, Vy: 40, T: 5,
    });
    const summary = stressComponentSummary(f);
    expect(summary).toHaveLength(11);
    const byKey = Object.fromEntries(summary.map((r) => [r.key, r]));
    // N/A = 100e3 / 20000 = 5 MPa
    expect(byKey.axial.max).toBeCloseTo(5, 3);
    // Mx*y/Ix max = 20e6 * 100 / (100*200^3/12) = 30 MPa
    expect(byKey.bendX.max).toBeCloseTo(30, 1);
    // My*x/Iy max = 10e6 * 50 / (200*100^3/12) = 30 MPa
    expect(byKey.bendY.max).toBeCloseTo(30, 1);
    expect(byKey.tension.max).toBeCloseTo(65, 1);
    expect(byKey.compression.min).toBeCloseTo(-55, 1);
    // Jourawski max shear: 1.5*Vx/A = 2.25 MPa, 1.5*Vy/A = 3.0 MPa; rectangle shear area = 5/6 A
    const sh = shearAreas(geo, props);
    expect(sh.Asx).toBeCloseTo((5 / 6) * props.area, -1);
    expect(sh.Asy).toBeCloseTo((5 / 6) * props.area, -1);
    const sh0 = shearStressAt(geo, props, 0, 0, 30e3, 40e3);
    expect(sh0.tauX).toBeCloseTo(2.25, 4);
    expect(sh0.tauY).toBeCloseTo(3.0, 4);
    expect(byKey.tauX.absMax).toBeGreaterThan(2.0);
    expect(byKey.tauX.absMax).toBeLessThanOrEqual(2.25 + 1e-6);
    expect(byKey.tauY.absMax).toBeGreaterThan(2.7);
    expect(byKey.tauY.absMax).toBeLessThanOrEqual(3.0 + 1e-6);
    expect(byKey.torsion.max).toBeGreaterThan(5);
    expect(byKey.tau.max).toBeGreaterThan(byKey.torsion.max);
    expect(byKey.vm.max).toBeGreaterThan(65);
    // Induced bending axial forces: Mx=20 kNm -> T_bx = 20 / (2*0.2/3) = 150 kN; My=10 kNm -> T_by = 10 / (2*0.1/3) = 150 kN
    expect(f.resultants.axialForce).toBeCloseTo(100, 4);
    expect(f.resultants.bendXTensionForce).toBeCloseTo(150, 0);
    expect(f.resultants.bendXCompressionForce).toBeCloseTo(-150, 0);
    expect(f.resultants.bendYTensionForce).toBeCloseTo(150, 0);
    expect(f.resultants.bendYCompressionForce).toBeCloseTo(-150, 0);
  });

  it('builds clean angle, double-angle, double-channel, bulb and hollow box-girder templates', () => {
    for (const id of ['angle_eq', 'angle_uneq', 'double_angle', 'double_channel', 'bulb', 'box_girder'] as const) {
      const ps = buildTemplate(id, defaultParams(id));
      for (const reg of ps) {
        for (const ring of reg) expect(ringSelfIntersects(ring)).toBe(false);
      }
    }

    // Ship bulb plate (JIS G 3192): params t, d, A, r1, r2 and cross-sectional areas
    const bulbTpl = templateById('bulb');
    expect(bulbTpl.params.map((p) => p.key).sort()).toEqual(['A', 'd', 'r1', 'r2', 't']);
    expect(bulbTpl.validate({ A: 180, t: 9.5, d: 23, r1: 25, r2: 2 })).toContain('Root radius r1 cannot exceed bulb width d.');
    expect(bulbTpl.validate({ A: 20, t: 9.5, d: 23, r1: 7, r2: 2 })).toContain('Bulb height exceeds overall depth A.');
    for (const [A, t, d, r1, r2, pubArea] of [
      [180, 9.5, 23, 7, 2, 2106],
      [200, 10, 26.5, 8, 2, 2523],
      [250, 12, 33, 10, 2, 3813],
    ]) {
      const bp = buildTemplate('bulb', { A, t, d, r1, r2 });
      expect(ringSelfIntersects(bp[0][0])).toBe(false);
      expect(bboxOf(bp).w).toBeCloseTo(t + d, 3);
      expect(bboxOf(bp).h).toBeCloseTo(A, 3);
      expect(Math.abs(polySetArea(bp) - pubArea) / pubArea).toBeLessThan(0.001);
    }

    // Double angle with gap = 20 mm produces 2 disjoint angles of total width 2*b + gap
    const da = buildTemplate('double_angle', { b: 100, t: 10, gap: 20, r1: 10, r2: 5 });
    expect(da).toHaveLength(2);
    expect(bboxOf(da).w).toBeCloseTo(220, 3);
    const sa = buildTemplate('angle_eq', { b: 100, t: 10, r1: 10, r2: 5 });
    expect(polySetArea(da)).toBeCloseTo(2 * polySetArea(sa), 2);

    // Double channel with gap = 14 mm produces 2 disjoint back-to-back channels of width 2*b + gap
    const dc = buildTemplate('double_channel', { h: 200, b: 80, tw: 7, tf: 11, gap: 14, r1: 9 });
    expect(dc).toHaveLength(2);
    expect(bboxOf(dc).w).toBeCloseTo(174, 3);
    const sc = buildTemplate('channel', { h: 200, b: 80, tw: 7, tf: 11, r1: 9 });
    expect(polySetArea(dc)).toBeCloseTo(2 * polySetArea(sc), 2);

    // Hollow rectangular box girder (bTop=bBot=500, h=1000, tTop=tBot=20, tw=12): area = 500*1000 - 476*960 = 43040 mm²
    const bgRect = buildTemplate('box_girder', { h: 1000, bTop: 500, bBot: 500, tTop: 20, tBot: 20, tw: 12, diaphragms: 0, tDia: 12 });
    expect(bgRect).toHaveLength(1);
    expect(bgRect[0]).toHaveLength(2);
    expect(polySetArea(bgRect)).toBeCloseTo(500 * 1000 - 476 * 960, 1);

    // Multi-cell box girder with 1 internal web splits cavity cleanly into 2 cells (outer + 2 inner CW rings)
    const bg2Cell = buildTemplate('box_girder', { h: 1000, bTop: 500, bBot: 500, tTop: 20, tBot: 20, tw: 12, diaphragms: 1, tDia: 10 });
    expect(bg2Cell).toHaveLength(1);
    expect(bg2Cell[0]).toHaveLength(3);
    expect(polySetArea(bg2Cell)).toBeCloseTo(500 * 1000 - 476 * 960 + 10 * 960, 1);
  });

  it('automatically repositions overlapping canvas labels and pills without collisions', () => {
    const inputs = [
      { key: 'a', x: 200, y: 200, text: 'Rebar 1', priority: 20 },
      { key: 'b', x: 204, y: 202, text: 'Rebar 2', priority: 15 },
      { key: 'c', x: 200, y: 200, text: 'd = 20.0', priority: 10 },
      { key: 'd', x: 205, y: 204, text: 'x0 = -90.0', priority: 5 },
    ];
    const placed = layoutScreenBadges(inputs, { w: 600, h: 500 });
    const rects = inputs.map((i) => {
      const p = placed.get(i.key)!;
      const w = Math.max(38, i.text.length * 6.4 + 14);
      const h = 18;
      return { x0: p.x - w / 2, y0: p.y - h / 2, x1: p.x + w / 2, y1: p.y + h / 2 };
    });
    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        const overlaps = rects[i].x0 < rects[j].x1 && rects[i].x1 > rects[j].x0 && rects[i].y0 < rects[j].y1 && rects[i].y1 > rects[j].y0;
        expect(overlaps).toBe(false);
      }
    }
  });

  it('supports Q4 quad-dominant meshing in torsion, stress, and full PDF report generation', () => {
    const geo = buildTemplate('rect', { b: 100, h: 200 });
    const props = computeProperties(geo);
    const triMesh = generateMesh(geo, 12, false, 'tri');
    const quadMesh = generateMesh(geo, 12, false, 'quad');
    expect(triMesh.quads).toHaveLength(0);
    expect(quadMesh.quads.length).toBeGreaterThan(0);

    const qStats = meshStats(quadMesh, geo);
    expect(qStats.quadCount).toBeGreaterThan(qStats.triCount);
    expect(Math.abs(qStats.areaError)).toBeLessThan(1e-3);

    // Closed-form rectangle J (Roark: a=200, b=100 -> 4.5729e7 mm^4)
    const torsion = solveTorsion(quadMesh, geo, { x: props.cx, y: props.cy }, props.Ix, props.Iy, props.Ixy);
    expect(torsion.J).toBeGreaterThan(4.45e7);
    expect(torsion.J).toBeLessThan(4.68e7);

    const lc = { id: 'lc1', name: 'Combined', N: 50, Mx: 25, My: 10, Vx: 15, Vy: 20, T: 4 };
    const stress = computeStressField(quadMesh, geo, props, torsion, lc);
    expect(stress.resultants.bendXTensionForce).toBeCloseTo(187.5, 0);
    expect(stress.resultants.netForceSum).toBeCloseTo(50, 1);

    const shear = shearAreas(geo, props);
    const project = emptyProject();
    project.engineer = 'Test Eng';
    project.notes = 'Quad mesh verification report';
    project.mesh = { elementType: 'quad', targetSize: 12, boundaryRefine: false };
    const doc = buildReport({
      project,
      geometry: geo,
      components: [{
        name: 'Rect 100x200',
        material: 'Structural Steel S355',
        color: '#1F7A8C',
        area: props.area,
        geometry: geo,
        sourceDesc: 'rect (b=100, h=200 mm)',
        position: '(0, 0) mm, 0.0°',
      }],
      props,
      composite: null,
      torsion,
      shear,
      stress,
      meshStats: qStats,
      mesh: quadMesh,
      loadCase: lc,
      warnings: [],
      units: 'mm',
    });
    expect(doc.getNumberOfPages()).toBeGreaterThanOrEqual(3);
    const out = doc.output('arraybuffer');
    expect(out.byteLength).toBeGreaterThan(15000);
    expect(String.fromCharCode(...new Uint8Array(out, 0, 5))).toBe('%PDF-');
  });

  it('auto-snaps plate geometries, thickens plates via moveRingEdge, and checks AISC-360 UC', () => {
    // 1. Edge push/pull increases thickness cleanly
    const plate = buildTemplate('rect', { b: 100, h: 20 });
    const t0 = { dx: 0, dy: 0, rot: 0, mirrorX: false, mirrorY: false };
    // Edge 2 is the top horizontal edge (50, 10) -> (-50, 10)
    const thickened = moveRingEdge(plate, 2, 5, t0, true);
    expect(bboxOf(thickened.geometry).h).toBeCloseTo(25, 3);
    expect(polySetArea(thickened.geometry)).toBeCloseTo(2500, 2);

    // 2. Geometry auto-snap aligns moving plate midpoint flush onto fixed web top midpoint (0, 100)
    const web = applyTransform(buildTemplate('rect', { b: 12, h: 200 }), t0);
    const flangeNear = applyTransform(buildTemplate('rect', { b: 120, h: 16 }), { dx: 1, dy: 111, rot: 0, mirrorX: false, mirrorY: false });
    const snapRes = snapMoveToTargets(extractSnapAnchors([flangeNear], 16), extractSnapAnchors([web], 16), 8);
    expect(snapRes).not.toBeNull();
    // Web top midpoint is (0, 100); flange bottom midpoint is (1, 103) -> snap delta is (-1, -3)
    expect(snapRes!.dx).toBeCloseTo(-1, 3);
    expect(snapRes!.dy).toBeCloseTo(-3, 3);

    // 3. AISC-360 LRFD, ASD, and Custom UC calculation
    const lrfdNormal = allowableForKey('sigma', { code: 'AISC-360-LRFD', phiBending: 0.9, phiShear: 0.9 }, 355);
    const asdShear = allowableForKey('tau', { code: 'AISC-360-ASD', phiBending: 0.6, phiShear: 0.6 }, 355);
    const customVm = allowableForKey('vm', { code: 'Custom', phiBending: 0.9, phiShear: 0.9, allowVm: 200 }, 355);
    expect(lrfdNormal.allowable).toBeCloseTo(319.5, 2);
    expect(asdShear.allowable).toBeCloseTo(127.8, 2);
    expect(customVm.allowable).toBeCloseTo(200, 2);

    const mesh = generateMesh(web, 10, false, 'tri');
    const props = computeProperties(web);
    const torsion = solveTorsion(mesh, web, { x: props.cx, y: props.cy }, props.Ix, props.Iy, props.Ixy);
    const stress = computeStressField(mesh, web, props, torsion, {
      id: 'uc', name: 'Over', N: 0, Mx: 30, My: 0, Vx: 0, Vy: 0, T: 0,
    });
    const rows = stressComponentSummary(stress, { code: 'AISC-360-LRFD', phiBending: 0.9, phiShear: 0.9 }, 355);
    const sig = rows.find((r) => r.key === 'sigma')!;
    // Sx = 12 * 200^2 / 6 = 80,000 mm^3 -> sigma = 30e6 / 80,000 = 375 MPa > 319.5 MPa -> FAIL
    expect(sig.absMax).toBeCloseTo(375, 0);
    expect(sig.uc).toBeCloseTo(375 / 319.5, 2);
    expect(sig.pass).toBe(false);
  });

  it('supports database multi-token search, cross-schema header sorting, load case & material CRUD, exterior dims, and stepwise PDF report', () => {
    // 1. Database filterSections + valueOf cross-schema header sorting
    const mkSec = (id: string, desig: string, dims: Record<string, number>, A: number, mass: number): DbSection => ({
      id,
      lib: 'AISC',
      std: 'AISC 360',
      category: dims.OD ? 'CHS' : 'W',
      family: dims.OD ? 'HSS-R' : 'W14',
      desig,
      gen: dims.OD ? 'chs' : 'ibeam',
      dims,
      props: { A, Ix: A * 100 },
      mass,
    });
    const rows = [
      mkSec('1', 'W310X97', { d: 308, bf: 305, tw: 9.9, tf: 15.4 }, 12300, 97),
      mkSec('2', 'HSS168.3X7.1', { OD: 168.3, B: 168.3, tnom: 7.1 }, 3610, 28.3),
      mkSec('3', 'W610X155', { Ht: 611, B: 324, tw: 12.7 }, 19700, 155),
    ];
    expect(valueOf(rows[1], 'd')).toBeCloseTo(168.3, 2);
    expect(valueOf(rows[1], 't')).toBeCloseTo(7.1, 2);
    expect(valueOf(rows[2], 'b')).toBeCloseTo(324, 2);
    const matched = filterSections(rows, { search: 'hss 168' });
    expect(matched.map((s) => s.desig)).toEqual(['HSS168.3X7.1']);
    const byDepthDesc = filterSections(rows, { sortKey: 'd', sortDir: 'desc' });
    expect(byDepthDesc.map((s) => s.desig)).toEqual(['W610X155', 'W310X97', 'HSS168.3X7.1']);
    const byThicknessAsc = filterSections(rows, { sortKey: 't', sortDir: 'asc' });
    expect(byThicknessAsc.map((s) => s.desig)).toEqual(['HSS168.3X7.1', 'W310X97', 'W610X155']);

    // 2. Store load case & material add/edit/remove
    const st = useStore.getState();
    st.newProject();
    st.addTemplate('rect', { b: 100, h: 100 });
    const matCount0 = useStore.getState().project.materials.length;
    st.addMaterial({
      id: 'user-test-mat',
      name: 'User Custom Steel',
      E: 205000,
      nu: 0.3,
      G: 205000 / 2.6,
      fy: 400,
      fu: 520,
      density: 7850,
      color: '#112233',
    });
    expect(useStore.getState().project.materials.length).toBe(matCount0 + 1);
    const compId = useStore.getState().project.components[0].id;
    useStore.getState().updateComponent(compId, { materialId: 'user-test-mat' });
    useStore.getState().removeMaterial('user-test-mat');
    expect(useStore.getState().project.materials.some((m) => m.id === 'user-test-mat')).toBe(false);
    // Removed material on component cleanly falls back to a surviving material
    expect(useStore.getState().project.components[0].materialId).toBe(useStore.getState().project.materials[0].id);

    const lcCount0 = useStore.getState().project.loadCases.length;
    useStore.getState().addLoadCase();
    expect(useStore.getState().project.loadCases).toHaveLength(lcCount0 + 1);
    const lcNew = useStore.getState().project.activeLoadCaseId;
    useStore.getState().updateLoadCase(lcNew, { name: 'Wind X', N: 42 });
    expect(useStore.getState().project.loadCases.find((l) => l.id === lcNew)?.name).toBe('Wind X');
    useStore.getState().removeLoadCase(lcNew);
    expect(useStore.getState().project.loadCases).toHaveLength(lcCount0);
    // Remove until 1 remains, then last load case cannot be removed
    while (useStore.getState().project.loadCases.length > 1) {
      useStore.getState().removeLoadCase(useStore.getState().project.loadCases[0].id);
    }
    expect(useStore.getState().project.loadCases).toHaveLength(1);
    const onlyLc = useStore.getState().project.loadCases[0].id;
    useStore.getState().removeLoadCase(onlyLc);
    expect(useStore.getState().project.loadCases).toHaveLength(1);

    // 3. Exterior template witness lines & obstacle-aware badge placement
    const ib = templateById('ibeam');
    const ibDims = ib.dims!({ h: 300, b: 150, tw: 8, tf: 14, r1: 10, r2: 0, alpha: 0 });
    expect(ibDims.every((d) => d.wa && d.wb)).toBe(true);
    expect(ibDims.map((d) => d.paramKey)).toEqual(['b', 'h', 'tf', 'tw', 'r1', 'r2']);
    const bulbDims = templateById('bulb').dims!({ A: 180, t: 9.5, d: 23, r1: 7, r2: 2 });
    expect(bulbDims.map((d) => d.paramKey)).toEqual(['A', 't', 'd', 'r1', 'r2']);
    const dimA = bulbDims.find((d) => d.paramKey === 'A')!;
    expect(dimA.wa!.y).toBeCloseTo(dimA.a.y, 6);
    expect(dimA.wb!.y).toBeCloseTo(dimA.b.y, 6);
    const dimD = bulbDims.find((d) => d.paramKey === 'd')!;
    expect(dimD.wa!.x).toBeCloseTo(dimD.a.x, 6);
    expect(dimD.wb!.x).toBeCloseTo(dimD.b.x, 6);
    const badges = layoutScreenBadges(
      [{ key: 'd1', x: 100, y: 100, text: 'b = 150 mm', priority: 10 }],
      { w: 400, h: 400 },
      [{ x0: 60, y0: 80, x1: 140, y1: 120 }],
    );
    const b1 = badges.get('d1')!;
    // Shifted out of the center geometry box [60..140] x [80..120]
    const overlapsObstacle = b1.x + 30 > 60 && b1.x - 30 < 140 && b1.y + 9 > 80 && b1.y - 9 < 120;
    expect(overlapsObstacle).toBe(false);

    // 4. Stepwise PDF report content + exterior dimensions
    const geo = buildTemplate('rect', { b: 100, h: 200 });
    const props = computeProperties(geo);
    const mesh = generateMesh(geo, 16, false, 'tri');
    const stats = meshStats(mesh, geo);
    const torsion = solveTorsion(mesh, geo, { x: props.cx, y: props.cy }, props.Ix, props.Iy, props.Ixy);
    const shear = shearAreas(geo, props);
    const proj = emptyProject();
    const lc = { id: 'lc1', name: 'StepTest', N: 60, Mx: 20, My: 5, Vx: 10, Vy: 12, T: 3 };
    const stress = computeStressField(mesh, geo, props, torsion, lc);
    const doc = buildReport({
      project: proj,
      geometry: geo,
      components: [{ name: 'Rect 100x200', material: 'S355', color: '#1F7A8C', area: props.area, geometry: geo }],
      props,
      composite: null,
      torsion,
      shear,
      stress,
      meshStats: stats,
      mesh,
      loadCase: lc,
      warnings: [],
      units: 'mm',
    });
    const rawPdf = doc.output('datauristring');
    const allPagesText = (doc as unknown as { internal: { pages: string[][] } }).internal.pages.flat().join('\n');
    expect(rawPdf.length).toBeGreaterThan(10000);
    expect(allPagesText).toContain('Reference Section Constants');
    expect(allPagesText).toContain('Direct Axial Stress');
    expect(allPagesText).toContain('Unsymmetric Bending');
    expect(allPagesText).toContain('Effective Shear, von Mises');
    expect(allPagesText).toContain('W = 100 mm');
    expect(allPagesText).toContain('H = 200 mm');
  });

  it('calculates allowable stress from active model materials using 0.6/0.66/0.4/0.9 fy reduction factors', () => {
    // 1. Default reduction factors (0.60 axial, 0.66 bending, 0.40 shear/torsion, 0.90 von Mises)
    expect(allowableForKey('axial', undefined, 250).allowable).toBeCloseTo(150, 4);
    expect(allowableForKey('bendX', undefined, 250).allowable).toBeCloseTo(165, 4);
    expect(allowableForKey('sigma', undefined, 250).allowable).toBeCloseTo(165, 4);
    expect(allowableForKey('tau', undefined, 250).allowable).toBeCloseTo(100, 4);
    expect(allowableForKey('torsion', undefined, 250).allowable).toBeCloseTo(100, 4);
    expect(allowableForKey('vm', undefined, 250).allowable).toBeCloseTo(225, 4);

    // 2. resolveModelMaterial tracks component material even if referenceMaterialId is still steel-s355
    const s = useStore.getState();
    s.newProject();
    s.addTemplate('rect', { b: 100, h: 100 });
    const compId = useStore.getState().project.components[0].id;
    useStore.getState().updateComponent(compId, { materialId: 'steel-s275' });
    let info = resolveModelMaterial(useStore.getState().project);
    expect(info.fy).toBe(275);
    expect(info.isMulti).toBe(false);

    // Adding a component with custom lower fy (200 MPa) updates model governing material cleanly
    useStore.getState().addMaterial({
      id: 'low-fy',
      name: 'Mild Steel 200',
      E: 200000,
      nu: 0.3,
      G: 76923,
      density: 7850,
      fy: 200,
      fu: 340,
      color: '#445566',
      builtin: false,
    });
    useStore.getState().addTemplate('rect', { b: 100, h: 100 });
    const comp2Id = useStore.getState().project.components[1].id;
    useStore.getState().updateTransform(comp2Id, { dx: 120, dy: 0 });
    useStore.getState().updateComponent(comp2Id, { materialId: 'low-fy' });
    const proj = useStore.getState().project;
    info = resolveModelMaterial(proj);
    expect(info.fy).toBe(200);
    expect(info.isMulti).toBe(true);

    // 3. Per-node fy check checks each node against its component's material fy
    const { comps, world, props } = useStore.getState().derived;
    const mesh = generateMesh(world, 25, false, 'tri');
    const torsion = solveTorsion(mesh, world, { x: props!.cx, y: props!.cy }, props!.Ix, props!.Iy, props!.Ixy);
    const field = computeStressField(
      mesh,
      world,
      props!,
      torsion,
      { id: 'ax', name: 'Axial', N: 2000, Mx: 0, My: 0, Vx: 0, Vy: 0, T: 0 },
      undefined,
      { comps, materials: proj.materials },
    );
    // Uniform axial stress = 2000 kN / 20,000 mm^2 = 100 MPa everywhere -> UC governed by 200 MPa steel: 100 / (0.60*200) = 0.8333
    const rows = stressComponentSummary(field, proj.designLimits, info.fy);
    const axRow = rows.find((r) => r.key === 'axial')!;
    expect(axRow.allowable).toBeCloseTo(120, 2);
    expect(axRow.uc).toBeCloseTo(100 / 120, 2);
    expect(axRow.pass).toBe(true);
  });

  it('ranks EN HEB search results ahead of CHS and emits Greek Symbol glyphs and Stress Check Summary in PDF', async () => {
    const fs = await import('node:fs');
    const enData = JSON.parse(fs.readFileSync('src/core/db/data/en.json', 'utf8')) as { sections: DbSection[] };
    const aiscData = JSON.parse(fs.readFileSync('src/core/db/data/aisc.json', 'utf8')) as { sections: DbSection[] };

    // Case-insensitive strict designation matching: lowercase 'heb' matches ONLY HEB sections
    const hebMatches = filterSections(enData.sections, { search: 'heb', sortKey: 'designation', sortDir: 'asc' });
    expect(hebMatches.length).toBeGreaterThan(10);
    expect(hebMatches.every((s) => s.desig.toUpperCase().includes('HEB'))).toBe(true);

    // Spaceless designation query 'heb200' matches strictly HEB 200
    const heb200 = filterSections(enData.sections, { search: 'heb200' });
    expect(heb200.map((s) => s.desig)).toEqual(['HEB 200']);

    // Verify all bundled databases have unique section IDs (no duplicate HF/CF keys) and EN 'h' depth resolves properly
    const isData = JSON.parse(fs.readFileSync('src/core/db/data/is.json', 'utf8')) as { sections: DbSection[] };
    for (const db of [aiscData, enData, isData]) {
      const ids = new Set(db.sections.map((s) => s.id));
      expect(ids.size).toBe(db.sections.length);
    }
    const heb200Row = filterSections(enData.sections, { search: 'heb200' })[0];
    expect(valueOf(heb200Row, 'd')).toBe(200);
    const chsMatches = filterSections(enData.sections, { search: 'chs', sortKey: 'designation', sortDir: 'asc' });
    expect(chsMatches.length).toBeGreaterThan(20);
    expect(chsMatches.every((s) => s.desig.startsWith('CHS'))).toBe(true);

    // Searching '360' in AISC must NOT leak unrelated sections from std 'AISC 360'
    const aisc360 = filterSections(aiscData.sections, { search: '360' });
    expect(aisc360.length).toBeGreaterThan(0);
    expect(aisc360.every((s) => s.desig.toUpperCase().includes('360'))).toBe(true);

    // Searching 'HE' strictly matches designations containing 'HE' (HEA/HEB/HEM), never CHS
    const heMatches = filterSections(enData.sections, { search: 'he', sortKey: 'designation', sortDir: 'asc' });
    expect(heMatches.length).toBeGreaterThan(30);
    expect(heMatches.every((s) => s.desig.toUpperCase().includes('HE'))).toBe(true);

    // PDF emits /Symbol font Greek characters and Stress Check Summary with governing criterion & UC
    const geo = buildTemplate('rect', { b: 100, h: 200 });
    const props = computeProperties(geo);
    const mesh = generateMesh(geo, 16, false, 'tri');
    const stats = meshStats(mesh, geo);
    const torsion = solveTorsion(mesh, geo, { x: props.cx, y: props.cy }, props.Ix, props.Iy, props.Ixy);
    const shear = shearAreas(geo, props);
    const proj = emptyProject();
    const lc = { id: 'lc1', name: 'SummaryTest', N: 120, Mx: 40, My: 0, Vx: 20, Vy: 0, T: 2 };
    const stress = computeStressField(mesh, geo, props, torsion, lc);
    const doc = buildReport({
      project: proj,
      geometry: geo,
      components: [{ name: 'Rect 100x200', material: 'Structural Steel S355', color: '#1F7A8C', area: props.area, geometry: geo }],
      props,
      composite: null,
      torsion,
      shear,
      stress,
      meshStats: stats,
      mesh,
      loadCase: lc,
      warnings: [],
      units: 'mm',
    });
    const rawPdf = doc.output();
    const allPagesText = (doc as unknown as { internal: { pages: string[][] } }).internal.pages.flat().join('\n');
    expect(rawPdf).toContain('/Symbol');
    expect(allPagesText).toContain('STRESS CHECK SUMMARY');
    expect(allPagesText).toContain('Governing Criterion:');
    expect(allPagesText).toContain('Governing UC =');

    // Matplotlib Jet colormap endpoints & Report customization filtering
    expect(jetRgb(0)).toEqual([0, 0, 128]);
    expect(jetRgb(1)).toEqual([128, 0, 0]);
    const customProj = emptyProject();
    customProj.reportOptions = {
      ...DEFAULT_REPORT_OPTIONS,
      includeGeometricProps: false,
      includePrincipalProps: false,
      includeStepwiseCalcs: false,
      includeFeMeshPlot: false,
      plotFields: ['vm'],
      plotColumns: 2,
    };
    const customDoc = buildReport({
      project: customProj,
      geometry: geo,
      components: [{ name: 'Rect 100x200', material: 'Structural Steel S355', color: '#1F7A8C', area: props.area, geometry: geo }],
      props,
      composite: null,
      torsion,
      shear,
      stress,
      meshStats: stats,
      mesh,
      loadCase: lc,
      warnings: [],
      units: 'mm',
    });
    const customText = (customDoc as unknown as { internal: { pages: string[][] } }).internal.pages.flat().join('\n');
    expect(customText).not.toContain('GEOMETRIC PROPERTIES');
    expect(customText).not.toContain('Reference Section Constants');
    expect(customText).toContain('von Mises');
  });

  it('places cross-section thickness callouts directly on I, CHS, RHS and angle database previews', () => {
    const hebBb = bboxOf(geometryFromDb('I', { d: 200, bf: 200, tw: 9, tf: 15, r: 18 }));
    const hebAnn = sectionThicknessAnnotations('I', { d: 200, bf: 200, tw: 9, tf: 15 }, hebBb);
    expect(hebAnn.map((a) => a.label)).toEqual(['tf=15', 'tw=9']);
    expect(hebAnn[0].p1.y - hebAnn[0].p0.y).toBeCloseTo(15, 6);
    expect(hebAnn[1].p1.x - hebAnn[1].p0.x).toBeCloseTo(9, 6);

    const chsBb = bboxOf(geometryFromDb('CHS', { OD: 33.7, t: 2.3 }));
    const chsAnn = sectionThicknessAnnotations('CHS', { OD: 33.7, t: 2.3 }, chsBb);
    expect(chsAnn).toHaveLength(1);
    expect(chsAnn[0].label).toBe('t=2.3');
    expect(vdist(chsAnn[0].p0, chsAnn[0].p1)).toBeCloseTo(2.3, 6);

    const rhsBb = bboxOf(geometryFromDb('RHS', { h: 120, b: 80, t: 6 }));
    const rhsAnn = sectionThicknessAnnotations('RHS', { h: 120, b: 80, t: 6 }, rhsBb);
    expect(rhsAnn.map((a) => a.label)).toEqual(['t=6']);
    expect(rhsAnn[0].p1.y - rhsAnn[0].p0.y).toBeCloseTo(6, 6);

    const angBb = bboxOf(geometryFromDb('L', { a: 100, b: 75, t: 8 }));
    const angAnn = sectionThicknessAnnotations('L', { a: 100, b: 75, t: 8 }, angBb);
    expect(angAnn.map((a) => a.label)).toEqual(['t=8']);
    expect(angAnn[0].p1.y - angAnn[0].p0.y).toBeCloseTo(8, 6);
  });

  it('extracts geometric centroids, filters snap anchors by option, and toggles snap options in store', () => {
    const angle = buildTemplate('angle_eq', { b: 80, t: 10 });
    const cen = polySetCentroid(angle);
    const props = computeProperties(angle);
    expect(cen).not.toBeNull();
    expect(cen!.x).toBeCloseTo(props.cx, 3);
    expect(cen!.y).toBeCloseTo(props.cy, 3);

    const rect = applyTransform(buildTemplate('rect', { b: 100, h: 40 }), { dx: 50, dy: 25, rot: 0, mirrorX: false, mirrorY: false });
    const cenOnly = extractSnapAnchors([rect], 16, { endpoints: false, midpoints: false, centroid: true });
    expect(cenOnly).toHaveLength(1);
    expect(cenOnly[0].x).toBeCloseTo(50, 4);
    expect(cenOnly[0].y).toBeCloseTo(25, 4);

    const epOnly = extractSnapAnchors([rect], 16, { endpoints: true, midpoints: false, centroid: false });
    expect(epOnly).toHaveLength(4);
    expect(epOnly.some((p) => Math.abs(p.x - 50) < 1e-6 && Math.abs(p.y - 25) < 1e-6)).toBe(false);
    expect(epOnly.some((p) => Math.abs(p.x - 50) < 1e-6 && Math.abs(p.y - 5) < 1e-6)).toBe(false);
    const mpOnly = extractSnapAnchors([rect], 16, { endpoints: false, midpoints: true, centroid: false });
    expect(mpOnly).toHaveLength(4);
    expect(mpOnly.some((p) => Math.abs(p.x - 50) < 1e-6 && Math.abs(p.y - 25) < 1e-6)).toBe(false);
    expect(mpOnly.some((p) => Math.abs(p.x - 50) < 1e-6 && Math.abs(p.y - 5) < 1e-6)).toBe(true);

    // Centroid-to-centroid snap with allowAlign=false ignores axis-only alignment and snaps point-to-point
    const movingRect = applyTransform(buildTemplate('rect', { b: 60, h: 20 }), { dx: 53, dy: 22, rot: 0, mirrorX: false, mirrorY: false });
    const movingCen = extractSnapAnchors([movingRect], 16, { endpoints: false, midpoints: false, centroid: true });
    const cenSnap = snapMoveToTargets(movingCen, cenOnly, 6, false);
    expect(cenSnap).not.toBeNull();
    expect(cenSnap!.dx).toBeCloseTo(-3, 4);
    expect(cenSnap!.dy).toBeCloseTo(3, 4);

    const noAlign = snapMoveToTargets([{ x: 50, y: 120 }], [{ x: 50, y: 0 }], 5, false);
    expect(noAlign).toBeNull();

    const s0 = useStore.getState();
    expect(s0.snapOptions.centroid).toBe(true);
    s0.toggleSnapOption('centroid');
    expect(useStore.getState().snapOptions.centroid).toBe(false);
    expect(useStore.getState().snapOptions.endpoints).toBe(true);
    useStore.getState().toggleSnapOption('centroid');
    expect(useStore.getState().snapOptions.centroid).toBe(true);

    // Viewport clipping includes edges spanning across the viewport even when both endpoints lie outside
    const vp = { xmin: -10, xmax: 10, ymin: -10, ymax: 10 };
    expect(segmentInRect({ x: -100, y: 0 }, { x: 100, y: 0 }, vp)).toBe(true);
    expect(segmentInRect({ x: -100, y: 20 }, { x: 100, y: 20 }, vp)).toBe(false);

    // Lineweight store control clamps cleanly between 0.3 and 3.5
    expect(useStore.getState().lineScale).toBe(1);
    useStore.getState().setLineScale(0.5);
    expect(useStore.getState().lineScale).toBe(0.5);
    useStore.getState().setLineScale(10);
    expect(useStore.getState().lineScale).toBe(3.5);
    useStore.getState().setLineScale(1);

    // Filleted I-beam (>24 vertices) preserves midpoints, nodes, edges, and centroid
    const ib = buildTemplate('ibeam', defaultParams('ibeam'));
    const ibData = extractSnapData([ib]);
    expect(ibData.nodes.some((n) => n.kind === 'midpoint')).toBe(true);
    expect(ibData.nodes.some((n) => n.kind === 'endpoint')).toBe(true);
    expect(ibData.nodes.some((n) => n.kind === 'centroid')).toBe(true);
    expect(ibData.edges.length).toBeGreaterThan(20);

    // Auto-detect priority: Origin -> Node -> Midpoint -> Edge -> Grid
    const rectEdge = applyTransform(buildTemplate('rect', { b: 200, h: 20 }), { dx: 0, dy: 0, rot: 0, mirrorX: false, mirrorY: false });
    const rectSnap = extractSnapData([rectEdge]);
    const midHit = snapPointAuto({ x: 1, y: 11 }, { nodes: rectSnap.nodes, edges: rectSnap.edges, tol: 5, allowEdges: true, gridStep: 25 });
    expect(midHit?.kind).toBe('midpoint');
    // Near x=40 on top edge y=10 (away from corners ±100 and midpoint 0) -> detects Edge
    const edgeHit = snapPointAuto({ x: 40, y: 12 }, { nodes: rectSnap.nodes, edges: rectSnap.edges, tol: 5, allowEdges: true, gridStep: 25 });
    expect(edgeHit?.kind).toBe('edge');
    expect(edgeHit?.pt.x).toBeCloseTo(40, 4);
    expect(edgeHit?.pt.y).toBeCloseTo(10, 4);
    // Away from geometry, detects Grid intersection (50, 50)
    const gridHit = snapPointAuto({ x: 52, y: 48 }, { nodes: rectSnap.nodes, edges: rectSnap.edges, tol: 5, allowEdges: true, gridStep: 25 });
    expect(gridHit?.kind).toBe('grid');
    expect(gridHit?.pt).toEqual({ x: 50, y: 50 });

    // snapMoveAuto snaps a moving plate's centroid/corner onto a target edge and adapts visibleGridStep across zoom
    const stiffener = extractSnapData([
      applyTransform(buildTemplate('rect', { b: 10, h: 40 }), { dx: 40, dy: 32, rot: 0, mirrorX: false, mirrorY: false }),
    ]);
    const moveEdge = snapMoveAuto({
      movingNodes: stiffener.nodes,
      targetNodes: [],
      targetEdges: rectSnap.edges,
      tol: 5,
      allowEdges: true,
      allowAlign: true,
    });
    expect(moveEdge?.kind).toBe('edge');
    expect(moveEdge?.dy).toBeCloseTo(-2, 4);
    expect(visibleGridStep(25, 20)).toBe(5);
    expect(visibleGridStep(25, 0.2)).toBe(125);

    // Unified measureEdges measures parallel distance, intersecting angle (d=0), and skew segment distance + angle
    const par = measureEdges({ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 20, y: 15 }, { x: 80, y: 15 });
    expect(par.parallel).toBe(true);
    expect(par.angleDeg).toBeCloseTo(0, 6);
    expect(par.distance).toBeCloseTo(15, 6);

    const perpCorner = measureEdges({ x: 0, y: 0 }, { x: 60, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 40 });
    expect(perpCorner.parallel).toBe(false);
    expect(perpCorner.angleDeg).toBeCloseTo(90, 6);
    expect(perpCorner.distance).toBeCloseTo(0, 6);
    expect(perpCorner.intersection?.x).toBeCloseTo(0, 6);
    expect(perpCorner.intersection?.y).toBeCloseTo(0, 6);

    const angled = measureEdges({ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 50, y: 20 }, { x: 80, y: 50 });
    expect(angled.parallel).toBe(false);
    expect(angled.angleDeg).toBeCloseTo(45, 5);
    expect(angled.distance).toBeCloseTo(20, 5);
    expect(angled.dx).toBeCloseTo(0, 5);
    expect(angled.dy).toBeCloseTo(20, 5);
  });
});
