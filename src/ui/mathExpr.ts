/**
 * Safe recursive-descent arithmetic expression evaluator for numeric input boxes.
 * Supports +, -, *, /, ^, parentheses, unary +/-, optional leading '=', and pi/sqrt/abs.
 */

type Token =
  | { kind: 'num'; v: number }
  | { kind: 'op'; op: string }
  | { kind: 'id'; name: string }
  | { kind: 'lp' }
  | { kind: 'rp' };

function tokenize(src: string): Token[] | null {
  const s = src.trim().replace(/^=/, '');
  if (!s) return null;
  const out: Token[] = [];
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      const m = s.slice(i).match(/^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/);
      if (!m) return null;
      const v = Number(m[0]);
      if (!Number.isFinite(v)) return null;
      out.push({ kind: 'num', v });
      i += m[0].length;
      continue;
    }
    if (/[a-zA-Z_]/.test(ch)) {
      const m = s.slice(i).match(/^[a-zA-Z_][a-zA-Z0-9_]*/)!;
      out.push({ kind: 'id', name: m[0].toLowerCase() });
      i += m[0].length;
      continue;
    }
    if (ch === '(') {
      out.push({ kind: 'lp' });
      i++;
      continue;
    }
    if (ch === ')') {
      out.push({ kind: 'rp' });
      i++;
      continue;
    }
    if ('+-*/^'.includes(ch)) {
      out.push({ kind: 'op', op: ch });
      i++;
      continue;
    }
    return null;
  }
  return out;
}

export function evalMathExpr(raw: string): number | null {
  const tokens = tokenize(raw);
  if (!tokens || !tokens.length) return null;
  let pos = 0;
  const peek = () => tokens[pos];
  const next = () => tokens[pos++];

  function parseExpr(): number {
    let left = parseTerm();
    while (peek()?.kind === 'op' && (peek() as { op: string }).op.match(/^[+-]$/)) {
      const op = (next() as { op: string }).op;
      const right = parseTerm();
      left = op === '+' ? left + right : left - right;
    }
    return left;
  }

  function parseTerm(): number {
    let left = parsePower();
    while (peek()?.kind === 'op' && (peek() as { op: string }).op.match(/^[*/]$/)) {
      const op = (next() as { op: string }).op;
      const right = parsePower();
      if (op === '/' && right === 0) throw new Error('div0');
      left = op === '*' ? left * right : left / right;
    }
    return left;
  }

  function parsePower(): number {
    const base = parseUnary();
    if (peek()?.kind === 'op' && (peek() as { op: string }).op === '^') {
      next();
      const exp = parsePower();
      return base ** exp;
    }
    return base;
  }

  function parseUnary(): number {
    if (peek()?.kind === 'op') {
      const op = (peek() as { op: string }).op;
      if (op === '+' || op === '-') {
        next();
        const v = parseUnary();
        return op === '-' ? -v : v;
      }
    }
    return parsePrimary();
  }

  function parsePrimary(): number {
    const t = next();
    if (!t) throw new Error('eof');
    if (t.kind === 'num') return t.v;
    if (t.kind === 'lp') {
      const v = parseExpr();
      const close = next();
      if (!close || close.kind !== 'rp') throw new Error('paren');
      return v;
    }
    if (t.kind === 'id') {
      if (t.name === 'pi') return Math.PI;
      if (t.name === 'e') return Math.E;
      if (peek()?.kind === 'lp') {
        next();
        const arg = parseExpr();
        const close = next();
        if (!close || close.kind !== 'rp') throw new Error('paren');
        if (t.name === 'sqrt') return Math.sqrt(arg);
        if (t.name === 'abs') return Math.abs(arg);
        if (t.name === 'round') return Math.round(arg);
        if (t.name === 'sin') return Math.sin((arg * Math.PI) / 180);
        if (t.name === 'cos') return Math.cos((arg * Math.PI) / 180);
        if (t.name === 'tan') return Math.tan((arg * Math.PI) / 180);
      }
    }
    throw new Error('unexpected');
  }

  try {
    const res = parseExpr();
    if (pos !== tokens.length || !Number.isFinite(res)) return null;
    return res;
  } catch {
    return null;
  }
}

export function isExpressionText(raw: string): boolean {
  const t = raw.trim();
  if (!t) return false;
  if (t.startsWith('=')) return true;
  // Ignore plain signed numbers like -12.5 or 1e-3
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(t)) return false;
  return /[+\-*/^()a-zA-Z]/.test(t);
}
