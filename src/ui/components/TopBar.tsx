/** Top navigation bar: file, edit, import/export, units, settings and help. */
import { useRef, useState } from 'react';
import {
  FilePlus2, FolderOpen, Save, SaveAll, Undo2, Redo2, Download, Upload, Settings2, HelpCircle,
  Ruler, Play, Loader2, FlaskConical, BookOpen,
} from 'lucide-react';
import { useStore } from '../store';
import { Btn } from './ui';
import { exportCsv, exportDxfFile, exportPdf, exportProjectJson, exportXlsx } from '../exporters';
import type { UnitKey } from '../format';

export function TopBar() {
  const project = useStore((s) => s.project);
  const past = useStore((s) => s.past);
  const future = useStore((s) => s.future);
  const analysing = useStore((s) => s.analysing);
  const analysis = useStore((s) => s.analysis);
  const hasGeometry = useStore((s) => s.derived.world.length > 0);
  const { newProject, undo, redo, setUnits, setModal, runAnalysis, loadProjectText, saveProjectFile } = useStore();
  const fileRef = useRef<HTMLInputElement>(null);
  const [menu, setMenu] = useState<string | null>(null);

  const openFile = (accept: string, handler: (text: string, name: string) => void) => {
    const el = document.createElement('input');
    el.type = 'file';
    el.accept = accept;
    el.onchange = () => {
      const f = el.files?.[0];
      if (!f) return;
      const r = new FileReader();
      r.onload = () => handler(String(r.result), f.name);
      r.readAsText(f);
    };
    el.click();
  };

  const save = () => {
    const text = saveProjectFile();
    const blob = new Blob([text], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${project.name.replace(/[^A-Za-z0-9._-]+/g, '_') || 'project'}.structwise.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
  };

  const saveAs = () => {
    const name = window.prompt('Save project as', project.name);
    if (!name) return;
    useStore.getState().setProject({ name });
    setTimeout(save, 60);
  };

  const menuBtn = (id: string, label: string, items: { label: string; onClick: () => void; disabled?: boolean }[]) => (
    <div className="relative">
      <button
        className="flex items-center gap-1 rounded px-2 py-1 text-2xs text-white/85 hover:bg-white/10"
        onClick={() => setMenu(menu === id ? null : id)}
        onBlur={() => setTimeout(() => setMenu((m) => (m === id ? null : m)), 160)}
      >
        {label} <span className="text-3xs opacity-60">▾</span>
      </button>
      {menu === id && (
        <div className="absolute left-0 top-full z-40 mt-1 w-52 rounded-md border border-line bg-white py-1 shadow-xl">
          {items.map((it) => (
            <button
              key={it.label}
              disabled={it.disabled}
              className="block w-full px-3 py-1.5 text-left text-2xs text-ink hover:bg-accent/40 disabled:cursor-not-allowed disabled:opacity-40"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                setMenu(null);
                it.onClick();
              }}
            >
              {it.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );

  return (
    <header className="z-30 flex h-12 items-center gap-2 border-b border-navy2 bg-navy px-3 text-white">
      <div className="flex items-center gap-2 pr-2">
        <svg width="26" height="26" viewBox="0 0 32 32" aria-hidden>
          <rect width="32" height="32" rx="6" fill="#1F7A8C" />
          <path d="M7 9h18v4h-7v10h-4V13H7z" fill="#BFDBF7" />
        </svg>
        <div className="leading-tight">
          <div className="text-[13px] font-semibold tracking-tight">Structwise Section Builder</div>
          <div className="text-3xs text-accent/80">Cross-Section Modelling &amp; Analysis</div>
        </div>
      </div>

      <div className="mx-1 h-6 w-px bg-white/15" />

      <div className="flex items-center gap-0.5">
        <IconBtn title="New Project" onClick={() => { if (confirm('Discard the current project and start a new one?')) newProject(); }}><FilePlus2 size={15} /></IconBtn>
        <IconBtn title="Open Project (.structwise.json)" onClick={() => openFile('.json,application/json', (t) => {
          try { loadProjectText(t); } catch (e) { alert(`Could not open the project: ${(e as Error).message}`); }
        })}><FolderOpen size={15} /></IconBtn>
        <IconBtn title="Save Project" onClick={save}><Save size={15} /></IconBtn>
        <IconBtn title="Save As" onClick={saveAs}><SaveAll size={15} /></IconBtn>
        <div className="mx-1 h-5 w-px bg-white/15" />
        <IconBtn title="Undo (Ctrl+Z)" disabled={!past.length} onClick={undo}><Undo2 size={15} /></IconBtn>
        <IconBtn title="Redo (Ctrl+Shift+Z)" disabled={!future.length} onClick={redo}><Redo2 size={15} /></IconBtn>
      </div>

      <div className="mx-1 h-6 w-px bg-white/15" />

      {menuBtn('import', 'Import', [
        { label: 'DXF Drawing…', onClick: () => setModal('dxf') },
        { label: 'Section Library (CSV / JSON)…', onClick: () => setModal('library') },
        { label: 'Project File…', onClick: () => openFile('.json', (t) => {
          try { loadProjectText(t); } catch (e) { alert((e as Error).message); }
        }) },
      ])}
      {menuBtn('export', 'Export', [
        { label: 'PDF Report', onClick: () => exportPdf(useStore.getState()), disabled: !hasGeometry },
        { label: 'Properties to CSV', onClick: () => exportCsv(useStore.getState()), disabled: !hasGeometry },
        { label: 'Properties to Excel', onClick: () => exportXlsx(useStore.getState()), disabled: !hasGeometry },
        { label: 'Geometry to DXF', onClick: () => exportDxfFile(useStore.getState()), disabled: !hasGeometry },
        { label: 'Project to JSON', onClick: () => exportProjectJson(useStore.getState()) },
      ])}

      <div className="ml-1 flex items-center gap-1 rounded bg-white/10 px-1.5 py-0.5">
        <Ruler size={13} className="text-accent" />
        <select
          className="bg-transparent text-2xs text-white outline-none"
          value={project.units}
          onChange={(e) => setUnits(e.target.value as UnitKey)}
          title="Display Unit System"
        >
          <option className="text-ink" value="mm">mm</option>
          <option className="text-ink" value="cm">cm</option>
          <option className="text-ink" value="m">m</option>
          <option className="text-ink" value="in">Inch</option>
        </select>
      </div>

      <div className="flex-1" />

      <div className="hidden items-center gap-1 text-3xs text-accent/70 lg:flex">
        <BookOpen size={12} />
        <span>{project.components.length} Component{project.components.length === 1 ? '' : 's'}</span>
        <span className="opacity-50">·</span>
        <span>{analysis ? `FEA ${analysis.ms} ms` : 'No FEA Yet'}</span>
      </div>

      <IconBtn title="Verification Suite" onClick={() => setModal('verify')}><FlaskConical size={15} /></IconBtn>
      <IconBtn title="Project Settings" onClick={() => setModal('settings')}><Settings2 size={15} /></IconBtn>
      <IconBtn title="Help & Documentation" onClick={() => setModal('help')}><HelpCircle size={15} /></IconBtn>

      {analysis && (
        <Btn
          size="sm"
          onClick={() => setModal('feaPreview')}
          className="ml-1 !border-white/25 !bg-white/10 !text-white hover:!bg-white/20"
          title="Open FEA Results & Preview Window"
        >
          FEA Preview
        </Btn>
      )}
      <Btn
        variant="primary"
        size="sm"
        disabled={!hasGeometry || analysing}
        onClick={() => void runAnalysis()}
        className="ml-1 !bg-teal !text-white"
        title="Generate the mesh and run the torsion and stress analysis"
      >
        {analysing ? <Loader2 size={13} className="animate-spin" /> : <Play size={13} />}
        {analysing ? 'Analysing…' : 'Run Analysis'}
      </Btn>
      <input ref={fileRef} type="file" className="hidden" />
    </header>
  );
}

function IconBtn({ children, onClick, title, disabled }: { children: React.ReactNode; onClick?: () => void; title: string; disabled?: boolean }) {
  return (
    <button
      title={title}
      onClick={onClick}
      disabled={disabled}
      className="rounded p-1.5 text-white/80 transition-colors hover:bg-white/10 hover:text-white disabled:cursor-not-allowed disabled:opacity-30"
    >
      {children}
    </button>
  );
}
