/** Application shell. */
import { useEffect, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { MousePointer2, Pencil, Hand, Crosshair, Ruler } from 'lucide-react';
import { TopBar } from './components/TopBar';
import { LeftSidebar } from './components/LeftSidebar';
import { Canvas, legendGradient } from './components/Canvas';
import { RightPanel } from './components/RightPanel';
import { BottomPanel } from './components/BottomPanel';
import { Modal } from './components/Modals';
import { useStore, type CanvasTool, type CanvasView } from './store';
import { Btn } from './components/ui';
import { fmt } from './format';
import { exportPdf } from './exporters';
import { downloadBlob } from '../core/project/project';
import { STRESS_FIELD_DEFS, stressFieldStats, stressFieldValues, type StressFieldKey } from '../core/stress/stress';

const BUILD_STAMP = 'v1.0.1 · build 2026-12-15';

function startResize(
  axis: 'x' | 'y',
  initial: number,
  sign: 1 | -1,
  min: number,
  max: number,
  onMove: (next: number) => void,
) {
  return (e: ReactPointerEvent) => {
    e.preventDefault();
    const start = axis === 'x' ? e.clientX : e.clientY;
    document.body.style.cursor = axis === 'x' ? 'col-resize' : 'row-resize';
    document.body.style.userSelect = 'none';
    const move = (ev: PointerEvent) => {
      const cur = axis === 'x' ? ev.clientX : ev.clientY;
      onMove(Math.max(min, Math.min(max, initial + sign * (cur - start))));
    };
    const up = () => {
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
}

function legendRange(a: NonNullable<ReturnType<typeof useStore.getState>['analysis']>, f: StressFieldKey): string {
  const { min, max } = stressFieldStats(stressFieldValues(a.stress, f));
  return `${fmt(min, 1)} … ${fmt(max, 1)} MPa`;
}

const VIEWS: { id: CanvasView; label: string }[] = [
  { id: 'geometry', label: 'Geometry' },
  { id: 'mesh', label: 'Mesh' },
  { id: 'stress', label: 'Stress Contour' },
];

const TOOLS: { id: CanvasTool; label: string; title: string; icon: typeof MousePointer2 }[] = [
  { id: 'select', label: 'Select', title: 'Select, move, resize, rotate & edit dimensions (V)', icon: MousePointer2 },
  { id: 'draw', label: 'Freehand', title: 'Draw freehand shape on canvas — auto-detects geometry (D)', icon: Pencil },
  { id: 'measure', label: 'Measure', title: 'Measure Δx, Δy, length between two nodes or distance between parallel lines (M)', icon: Ruler },
  { id: 'pan', label: 'Pan', title: 'Pan canvas (H, or Space+drag / middle-drag)', icon: Hand },
];

export function App() {
  const [leftWidth, setLeftWidth] = useState(268);
  const [rightWidth, setRightWidth] = useState(300);
  const [bottomHeight, setBottomHeight] = useState(262);
  const view = useStore((s) => s.view);
  const setView = useStore((s) => s.setView);
  const tool = useStore((s) => s.tool);
  const setTool = useStore((s) => s.setTool);
  const selectionMode = useStore((s) => s.selectionMode);
  const setSelectionMode = useStore((s) => s.setSelectionMode);
  const coordMode = useStore((s) => s.coordMode);
  const toggleCoordMode = useStore((s) => s.toggleCoordMode);
  const analysis = useStore((s) => s.analysis);
  const stressField = useStore((s) => s.stressField);
  const setStressField = useStore((s) => s.setStressField);
  const show = useStore((s) => s.show);
  const toggleShow = useStore((s) => s.toggleShow);
  const snapOptions = useStore((s) => s.snapOptions);
  const toggleSnapOption = useStore((s) => s.toggleSnapOption);
  const [snapOpen, setSnapOpen] = useState(false);
  const selection = useStore((s) => s.selection);
  const removeComponents = useStore((s) => s.removeComponents);
  const duplicateComponents = useStore((s) => s.duplicateComponents);
  const copyComponents = useStore((s) => s.copyComponents);
  const cutComponents = useStore((s) => s.cutComponents);
  const pasteComponents = useStore((s) => s.pasteComponents);
  const selectAll = useStore((s) => s.selectAll);
  const groupSelection = useStore((s) => s.groupSelection);
  const ungroupSelection = useStore((s) => s.ungroupSelection);
  const select = useStore((s) => s.select);
  const undo = useStore((s) => s.undo);
  const redo = useStore((s) => s.redo);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      const inInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();

      // Block browser shortcuts globally so they never hijack the CAD workspace.
      if (
        (mod && ['s', 'o', 'p', 'd', 'g', 'f', 'h', 'j', 'u', '=', '+', '-', '_', '0'].includes(k)) ||
        e.key === 'F1' ||
        e.key === 'F3' ||
        e.key === 'F7' ||
        e.key === 'Alt'
      ) {
        e.preventDefault();
      }

      if (mod && k === 's') {
        const s = useStore.getState();
        downloadBlob(s.saveProjectFile(), `${s.project.name.replace(/[^A-Za-z0-9._-]+/g, '_') || 'project'}.structwise.json`);
        return;
      }
      if (mod && k === 'p') {
        const s = useStore.getState();
        if (s.derived.world.length) exportPdf(s);
        return;
      }
      if (e.key === 'F1') {
        useStore.getState().setModal('help');
        return;
      }
      if (mod && (k === '=' || k === '+')) {
        const s = useStore.getState();
        s.setCanvas({ scale: Math.min(400, s.canvas.scale * 1.2) });
        return;
      }
      if (mod && (k === '-' || k === '_')) {
        const s = useStore.getState();
        s.setCanvas({ scale: Math.max(0.02, s.canvas.scale / 1.2) });
        return;
      }
      if (mod && k === '0') {
        window.dispatchEvent(new Event('sw:fit'));
        return;
      }

      if (inInput) return;

      // Toggle Global / Relative dimensioning & vertex reference with Shift+Alt (or Ctrl+Alt)
      if ((e.shiftKey && e.key === 'Alt') || (e.altKey && e.key === 'Shift') || (e.altKey && mod)) {
        e.preventDefault();
        toggleCoordMode();
        return;
      }

      if (mod && k === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if (mod && k === 'y') {
        e.preventDefault();
        redo();
      } else if (mod && k === 'd') {
        e.preventDefault();
        if (selection.length) duplicateComponents(selection);
      } else if (mod && k === 'c') {
        if (selection.length) {
          e.preventDefault();
          copyComponents(selection);
        }
      } else if (mod && k === 'x') {
        if (selection.length) {
          e.preventDefault();
          cutComponents(selection);
        }
      } else if (mod && k === 'v') {
        e.preventDefault();
        pasteComponents();
      } else if (mod && k === 'a') {
        e.preventDefault();
        selectAll();
      } else if (mod && k === 'g') {
        e.preventDefault();
        if (e.shiftKey) ungroupSelection();
        else groupSelection();
      } else if (e.key === 'F2') {
        if (selection.length) {
          e.preventDefault();
          window.dispatchEvent(new Event('sw:rename'));
        }
      } else if (e.key === 'Escape') {
        if (tool === 'select' && selection.length) select([]);
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        if (selection.length) removeComponents(selection);
      } else if (!mod && k === 'f') {
        window.dispatchEvent(new Event('sw:fit'));
      } else if (selection.length && (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        e.preventDefault();
        const s = useStore.getState();
        const base = s.show.snap ? s.gridStep : 5;
        const step = e.shiftKey ? 1 : mod ? base * 5 : base;
        const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
        const dy = e.key === 'ArrowDown' ? -step : e.key === 'ArrowUp' ? step : 0;
        s.pushHistory();
        for (const id of s.selection) {
          const c = s.project.components.find((x) => x.id === id);
          if (c && !c.locked) s.updateTransform(id, { dx: c.transform.dx + dx, dy: c.transform.dy + dy });
        }
      }
    };
    const onWheelBlock = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('wheel', onWheelBlock, { passive: false });
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('wheel', onWheelBlock);
    };
  }, [selection, tool, undo, redo, removeComponents, duplicateComponents, copyComponents, cutComponents, pasteComponents, selectAll, groupSelection, ungroupSelection, select, toggleCoordMode]);

  return (
    <div className="flex h-full flex-col overflow-hidden bg-bg text-ink">
      <TopBar />
      <div className="flex min-h-0 flex-1">
        <LeftSidebar width={leftWidth} />
        <div
          role="separator"
          aria-orientation="vertical"
          title="Drag to resize sidebar (double-click to reset)"
          onPointerDown={startResize('x', leftWidth, 1, 200, 480, setLeftWidth)}
          onDoubleClick={() => setLeftWidth(268)}
          className="w-1 shrink-0 cursor-col-resize bg-transparent transition-colors hover:bg-teal/40"
        />
        <main className="flex min-w-0 flex-1 flex-col">
          <div className="flex flex-wrap items-center gap-1 border-b border-line bg-white px-2 py-1">
            <span className="mr-1 text-3xs font-semibold uppercase tracking-wide text-ink/40">Tool</span>
            {TOOLS.map((t) => {
              const Icon = t.icon;
              return (
                <button
                  key={t.id}
                  onClick={() => setTool(t.id)}
                  title={t.title}
                  className={`flex items-center gap-1 rounded px-2 py-1 text-2xs transition-colors ${
                    tool === t.id ? 'bg-navy text-white' : 'text-ink/70 hover:bg-accent/40'
                  }`}
                >
                  <Icon size={12} />
                  {t.label}
                </button>
              );
            })}
            <div className="mx-1 h-4 w-px bg-line" />
            <div className="flex items-center rounded border border-line bg-bg/70 p-0.5" title="Selection mode (Right-click on canvas or press 1 / 2 / 3)">
              {([
                ['object', 'Obj', 'Object / Body selection (1)'],
                ['vertex', 'Node', 'Node / Vertex selection (2)'],
                ['edge', 'Edge', 'Edge offset — drag/click edge to change thickness (3)'],
              ] as const).map(([m, label, title]) => (
                <button
                  key={m}
                  type="button"
                  title={title}
                  onClick={() => setSelectionMode(m)}
                  className={`rounded px-1.5 py-0.5 text-3xs font-medium transition-colors ${
                    selectionMode === m && tool === 'select' ? 'bg-navy text-white' : 'text-ink/70 hover:bg-white'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="mx-1 h-4 w-px bg-line" />
            <button
              type="button"
              onClick={toggleCoordMode}
              title="Toggle Global vs Relative dimensions & custom vertices (Shift+Alt to toggle, hold Alt to peek)"
              className={`flex items-center gap-1 rounded px-2 py-1 text-2xs font-medium transition-colors ${
                coordMode === 'global' ? 'bg-amber-100 text-amber-900 ring-1 ring-amber-300' : 'bg-purple-100 text-purple-900 ring-1 ring-purple-300'
              }`}
            >
              <Crosshair size={12} />
              {coordMode === 'global' ? 'Global' : 'Relative'}
            </button>
            <div className="mx-1 h-4 w-px bg-line" />
            <span className="mr-1 text-3xs font-semibold uppercase tracking-wide text-ink/40">View</span>
            {VIEWS.map((v) => (
              <button
                key={v.id}
                onClick={() => setView(v.id)}
                disabled={(v.id === 'mesh' || v.id === 'stress') && !analysis}
                className={`rounded px-2 py-1 text-2xs transition-colors disabled:cursor-not-allowed disabled:opacity-35 ${
                  view === v.id ? 'bg-teal text-white' : 'text-ink/65 hover:bg-accent/40'
                }`}
                title={v.id === 'mesh' || v.id === 'stress' ? (analysis ? v.label : 'Run the analysis first') : v.label}
              >
                {v.label}
              </button>
            ))}
            <div className="mx-1 h-4 w-px bg-line" />
            <label className="flex items-center gap-1 text-3xs text-ink/60">
              <input type="checkbox" checked={show.dims} onChange={() => toggleShow('dims')} className="accent-teal" /> Dimensions
            </label>
            <label className="flex items-center gap-1 text-3xs text-ink/60">
              <input type="checkbox" checked={show.centroid} onChange={() => toggleShow('centroid')} className="accent-teal" /> Centroid
            </label>
            <label className="flex items-center gap-1 text-3xs text-ink/60">
              <input type="checkbox" checked={show.principal} onChange={() => toggleShow('principal')} className="accent-teal" /> Principal Axes
            </label>
            <label className="flex items-center gap-1 text-3xs text-ink/60">
              <input type="checkbox" checked={show.grid} onChange={() => toggleShow('grid')} className="accent-teal" /> Grid
            </label>
            <div className="relative flex items-center gap-0.5">
              <label className="flex items-center gap-1 text-3xs text-ink/60">
                <input type="checkbox" checked={show.snap} onChange={() => toggleShow('snap')} className="accent-teal" /> Snap
              </label>
              <button
                type="button"
                onClick={() => setSnapOpen((v) => !v)}
                title="Choose snap targets"
                className="rounded px-1 text-3xs text-ink/55 hover:bg-ink/10 hover:text-ink"
              >
                ▾
              </button>
              {snapOpen && (
                <>
                  <div className="fixed inset-0 z-30" onClick={() => setSnapOpen(false)} />
                  <div className="absolute right-0 top-full z-40 mt-1 w-40 rounded border border-line bg-white p-2 shadow-lg">
                    <div className="mb-1 text-3xs font-medium text-ink/60">Snap targets</div>
                    <div className="flex flex-col gap-1 text-2xs text-ink/85">
                      {(
                        [
                          ['endpoints', 'Nodes / Corners'],
                          ['midpoints', 'Midpoints'],
                          ['edges', 'Edges'],
                          ['centroid', 'Centroid & Origin'],
                          ['align', 'X/Y Align'],
                          ['grid', 'Grid'],
                        ] as const
                      ).map(([k, lbl]) => (
                        <label key={k} className="flex items-center gap-1.5 select-none">
                          <input
                            type="checkbox"
                            checked={snapOptions[k]}
                            onChange={() => toggleSnapOption(k)}
                            disabled={!show.snap}
                            className="accent-teal"
                          />
                          <span className={show.snap ? '' : 'opacity-45'}>{lbl}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                </>
              )}
            </div>
            <label className="flex items-center gap-1 text-3xs text-ink/60">
              <input type="checkbox" checked={show.labels} onChange={() => toggleShow('labels')} className="accent-teal" /> Labels
            </label>
            <div className="flex-1" />
            {view === 'stress' && analysis && (
              <div className="flex items-center gap-1.5">
                <select
                  value={stressField}
                  onChange={(e) => setStressField(e.target.value as StressFieldKey)}
                  className="rounded border border-line bg-white px-1.5 py-0.5 text-2xs font-medium text-ink outline-none focus:border-teal"
                  title="Select stress component contour plot"
                >
                  {STRESS_FIELD_DEFS.map((d) => (
                    <option key={d.key} value={d.key}>{d.label}</option>
                  ))}
                </select>
                <div className="flex items-center gap-1">
                  <div className="h-2.5 w-24 rounded" style={{ background: legendGradient }} />
                  <span className="font-mono text-3xs text-ink/45">{legendRange(analysis, stressField)}</span>
                </div>
              </div>
            )}
          </div>
          <div className="min-h-0 flex-1">
            <Canvas />
          </div>
          <div
            role="separator"
            aria-orientation="horizontal"
            title="Drag to resize bottom panel (double-click to reset)"
            onPointerDown={startResize('y', bottomHeight, -1, 140, 480, setBottomHeight)}
            onDoubleClick={() => setBottomHeight(262)}
            className="h-1 shrink-0 cursor-row-resize bg-transparent transition-colors hover:bg-teal/40"
          />
          <BottomPanel height={bottomHeight} />
        </main>
        <div
          role="separator"
          aria-orientation="vertical"
          title="Drag to resize properties panel (double-click to reset)"
          onPointerDown={startResize('x', rightWidth, -1, 220, 520, setRightWidth)}
          onDoubleClick={() => setRightWidth(300)}
          className="w-1 shrink-0 cursor-col-resize bg-transparent transition-colors hover:bg-teal/40"
        />
        <RightPanel width={rightWidth} />
      </div>
      <Modal />
      <div className="flex items-center justify-between border-t border-line bg-navy px-3 py-0.5 text-3xs text-accent/60">
        <span>Structwise Section Builder — Cross-Section Modelling &amp; Analysis</span>
        <span className="font-mono">{BUILD_STAMP}</span>
      </div>
    </div>
  );
}
