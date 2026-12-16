/** Small UI primitives shared by the panels. */
import { clsx } from 'clsx';
import type { ReactNode } from 'react';
import { useState } from 'react';
import {
  AlignStartVertical,
  AlignCenterVertical,
  AlignEndVertical,
  AlignStartHorizontal,
  AlignCenterHorizontal,
  AlignEndHorizontal,
} from 'lucide-react';
import type { AlignMode } from '../store';
import { evalMathExpr, isExpressionText } from '../mathExpr';

export function Section({
  title,
  children,
  defaultOpen = false,
  badge,
  icon,
}: {
  title: string;
  children: ReactNode;
  defaultOpen?: boolean;
  badge?: string | number;
  icon?: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="border-b border-line/80">
      <button
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-2xs font-semibold uppercase tracking-wide text-navy hover:bg-accent/25"
        onClick={() => setOpen((o) => !o)}
      >
        <span className={clsx('text-3xs transition-transform', open && 'rotate-90')}>▶</span>
        {icon}
        <span className="flex-1">{title}</span>
        {badge !== undefined && <span className="rounded bg-line px-1.5 py-0.5 font-mono text-3xs text-ink/60">{badge}</span>}
      </button>
      {open && <div className="space-y-2 px-3 pb-3 pt-1">{children}</div>}
    </div>
  );
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="block">
      <span className="mb-0.5 block text-3xs font-medium uppercase tracking-wide text-ink/50">{label}</span>
      {children}
      {hint && <span className="mt-0.5 block text-3xs text-ink/40">{hint}</span>}
    </label>
  );
}

export function NumberInput({
  value,
  onChange,
  step = 1,
  min,
  suffix,
  className,
  disabled,
}: {
  value: number;
  onChange: (v: number) => void;
  step?: number;
  min?: number;
  suffix?: string;
  className?: string;
  disabled?: boolean;
}) {
  const [text, setText] = useState<string | null>(null);
  const shown = text ?? (Number.isFinite(value) ? String(round(value)) : '');
  const isExpr = text !== null && isExpressionText(text);
  const exprVal = isExpr ? evalMathExpr(text) : null;
  const exprValid = exprVal !== null && (min === undefined || exprVal >= min);

  const commitText = () => {
    if (text === null) return;
    const v = evalMathExpr(text);
    if (v !== null && (min === undefined || v >= min)) onChange(v);
    setText(null);
  };

  return (
    <span className={clsx('flex items-stretch overflow-hidden rounded border border-line bg-white focus-within:border-teal', className)}>
      <input
        type="text"
        inputMode="text"
        disabled={disabled}
        title="Enter a number or math expression (e.g. 200+50, (300-24)/2)"
        className="min-w-0 flex-1 bg-transparent px-1.5 py-1 font-mono text-2xs text-ink outline-none disabled:bg-line/40"
        value={shown}
        onChange={(e) => {
          const raw = e.target.value;
          setText(raw);
          if (!isExpressionText(raw)) {
            const v = Number(raw);
            if (raw.trim() !== '' && Number.isFinite(v) && (min === undefined || v >= min)) onChange(v);
          }
        }}
        onBlur={commitText}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            commitText();
          } else if (e.key === 'Escape') {
            setText(null);
          } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            const cur = exprValid && exprVal !== null ? exprVal : Number.isFinite(value) ? value : 0;
            const d = (e.key === 'ArrowUp' ? 1 : -1) * step * (e.shiftKey ? 10 : 1);
            const nv = cur + d;
            onChange(min !== undefined ? Math.max(min, nv) : nv);
            setText(null);
          }
        }}
      />
      {isExpr && (
        <span className={clsx('flex items-center px-1 font-mono text-[10px]', exprValid ? 'bg-teal/10 text-teal' : 'bg-red-50 text-red-500')}>
          {exprValid && exprVal !== null ? `=${round(exprVal)}` : '?'}
        </span>
      )}
      {suffix && <span className="flex items-center bg-line/40 px-1 text-3xs text-ink/50">{suffix}</span>}
    </span>
  );
}

function round(v: number) {
  return Math.abs(v) >= 1000 ? Math.round(v * 100) / 100 : Math.round(v * 10000) / 10000;
}

export function TextInput({
  value,
  onChange,
  placeholder,
  className,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  className?: string;
}) {
  return (
    <input
      className={clsx('w-full rounded border border-line bg-white px-1.5 py-1 text-2xs text-ink outline-none focus:border-teal', className)}
      value={value}
      placeholder={placeholder}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

export function Select({
  value,
  onChange,
  options,
  className,
}: {
  value: string;
  onChange: (v: string) => void;
  options: { value: string; label: string }[];
  className?: string;
}) {
  return (
    <select
      className={clsx('w-full rounded border border-line bg-white px-1 py-1 text-2xs text-ink outline-none focus:border-teal', className)}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    >
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

export function Btn({
  children,
  onClick,
  variant = 'default',
  size = 'md',
  disabled,
  title,
  className,
}: {
  children: ReactNode;
  onClick?: () => void;
  variant?: 'default' | 'primary' | 'ghost' | 'danger';
  size?: 'sm' | 'md';
  disabled?: boolean;
  title?: string;
  className?: string;
}) {
  return (
    <button
      title={title}
      disabled={disabled}
      onClick={onClick}
      className={clsx(
        'inline-flex items-center justify-center gap-1 rounded font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40',
        size === 'sm' ? 'px-1.5 py-1 text-3xs' : 'px-2.5 py-1.5 text-2xs',
        variant === 'primary' && 'bg-teal text-white hover:bg-teal/90',
        variant === 'default' && 'border border-line bg-white text-ink hover:border-teal hover:text-teal',
        variant === 'ghost' && 'text-ink/70 hover:bg-accent/40',
        variant === 'danger' && 'border border-red-200 bg-white text-red-600 hover:bg-red-50',
        className,
      )}
    >
      {children}
    </button>
  );
}

export function Row({ label, value, mono = true, unit }: { label: string; value: ReactNode; mono?: boolean; unit?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-2 border-b border-line/60 py-[3px] last:border-0">
      <span className="text-2xs text-ink/60">{label}</span>
      <span className={clsx('text-2xs text-ink', mono && 'font-mono')}>
        {value}
        {unit && <span className="ml-1 text-3xs text-ink/45">{unit}</span>}
      </span>
    </div>
  );
}

export function Tabs<T extends string>({ value, onChange, tabs }: { value: T; onChange: (v: T) => void; tabs: { id: T; label: string }[] }) {
  return (
    <div className="flex flex-wrap gap-0.5">
      {tabs.map((t) => (
        <button
          key={t.id}
          onClick={() => onChange(t.id)}
          className={clsx(
            'rounded-t px-2.5 py-1.5 text-2xs font-medium transition-colors',
            value === t.id ? 'border-b-2 border-teal bg-white text-teal' : 'text-ink/55 hover:bg-accent/30 hover:text-ink',
          )}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

export function Pill({ tone = 'neutral', children }: { tone?: 'neutral' | 'ok' | 'warn' | 'error'; children: ReactNode }) {
  return (
    <span
      className={clsx(
        'inline-flex items-center rounded-full px-1.5 py-0.5 text-3xs font-semibold uppercase tracking-wide',
        tone === 'neutral' && 'bg-line text-ink/60',
        tone === 'ok' && 'bg-emerald-100 text-emerald-700',
        tone === 'warn' && 'bg-amber-100 text-amber-800',
        tone === 'error' && 'bg-red-100 text-red-700',
      )}
    >
      {children}
    </span>
  );
}

const ALIGN_OPS: { mode: AlignMode; label: string; icon: typeof AlignStartVertical }[] = [
  { mode: 'left', label: 'Align Left', icon: AlignStartVertical },
  { mode: 'center', label: 'Align Center', icon: AlignCenterVertical },
  { mode: 'right', label: 'Align Right', icon: AlignEndVertical },
  { mode: 'top', label: 'Align Top', icon: AlignStartHorizontal },
  { mode: 'middle', label: 'Align Middle', icon: AlignCenterHorizontal },
  { mode: 'bottom', label: 'Align Bottom', icon: AlignEndHorizontal },
];

export function AlignBar({ disabled, onAlign, single }: { disabled?: boolean; onAlign: (m: AlignMode) => void; single?: boolean }) {
  return (
    <div className="grid grid-cols-6 gap-1">
      {ALIGN_OPS.map(({ mode, label, icon: Icon }) => (
        <button
          key={mode}
          type="button"
          disabled={disabled}
          onClick={() => onAlign(mode)}
          title={single ? `${label} (to origin axis)` : label}
          aria-label={label}
          className="flex items-center justify-center rounded border border-line bg-white py-1 text-ink/75 transition-colors hover:border-teal hover:bg-accent/25 hover:text-navy disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Icon size={13} />
        </button>
      ))}
    </div>
  );
}
