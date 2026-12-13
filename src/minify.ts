/** Minify CSS while preserving strings, data URLs, and selector descendant spacing. */
export function minifyCss(css: string): string {
  const tokens: string[] = [];
  const masked = css.replace(/\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|url\([^)]*\)/g, match => {
    if (match.startsWith('/*')) return '';
    tokens.push(match);
    return `\0${tokens.length - 1}\0`;
  });
  const compacted = masked
    .replace(/\s+/g, ' ')
    .replace(/\s*([{};,])\s*/g, '$1')
    .replace(/:\s+/g, ':')
    .replace(/;}/g, '}')
    .trim();
  return compacted.replace(/\0(\d+)\0/g, (_, idx) => tokens[Number(idx)]!);
}

/** Safely strip JS comments and redundant whitespace while respecting strings, templates, and regex literals. */
export function minifyJs(code: string): string {
  const out: string[] = [];
  const n = code.length;
  let i = 0;
  let prevToken = '';
  const regexAllowedAfter = new Set(['', '(', '[', '{', ',', ';', ':', '=', '!', '?', '&', '|', '^', '~', '+', '-', '*', '/', '%', '<', '>']);
  const regexKeywords = new Set(['return', 'throw', 'case', 'delete', 'void', 'typeof', 'in', 'instanceof', 'new', 'else', 'await', 'yield']);

  const canStartRegex = () => regexAllowedAfter.has(prevToken) || regexKeywords.has(prevToken);

  const readQuoted = (quote: string) => {
    const start = i++;
    while (i < n) {
      const ch = code[i]!;
      if (ch === '\\') { i += 2; continue; }
      if (ch === quote) { i++; break; }
      i++;
    }
    return code.slice(start, i);
  };

  while (i < n) {
    const ch = code[i]!;
    const next = code[i + 1];

    if (ch === '/' && next === '*') {
      i += 2;
      while (i < n && !(code[i] === '*' && code[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < n && code[i] !== '\n') i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      out.push(readQuoted(ch));
      prevToken = ch;
      continue;
    }
    if (ch === '`') {
      const start = i++;
      let depth = 0;
      while (i < n) {
        const c = code[i]!;
        if (c === '\\') { i += 2; continue; }
        if (c === '$' && code[i + 1] === '{') { depth++; i += 2; continue; }
        if (depth > 0 && c === '}') { depth--; i++; continue; }
        if (depth === 0 && c === '`') { i++; break; }
        i++;
      }
      out.push(code.slice(start, i));
      prevToken = '`';
      continue;
    }
    if (ch === '/' && canStartRegex()) {
      const start = i++;
      let inClass = false;
      while (i < n) {
        const c = code[i]!;
        if (c === '\\') { i += 2; continue; }
        if (c === '[') inClass = true;
        else if (c === ']') inClass = false;
        else if (c === '/' && !inClass) { i++; break; }
        else if (c === '\n') break;
        i++;
      }
      while (i < n && /[a-z]/i.test(code[i]!)) i++;
      out.push(code.slice(start, i));
      prevToken = ')';
      continue;
    }
    if (ch === '\n' || ch === '\r') {
      while (i < n && (code[i] === '\n' || code[i] === '\r' || code[i] === ' ' || code[i] === '\t')) i++;
      if (out.length && out[out.length - 1] !== '\n') out.push('\n');
      continue;
    }
    if (ch === ' ' || ch === '\t') {
      while (i < n && (code[i] === ' ' || code[i] === '\t')) i++;
      const last = out[out.length - 1];
      if (last && last !== '\n' && i < n && code[i] !== '\n' && code[i] !== '\r') out.push(' ');
      continue;
    }
    if (/[A-Za-z0-9_$]/.test(ch)) {
      const start = i++;
      while (i < n && /[A-Za-z0-9_$]/.test(code[i]!)) i++;
      const ident = code.slice(start, i);
      out.push(ident);
      prevToken = ident;
      continue;
    }
    out.push(ch);
    prevToken = ch;
    i++;
  }
  return out.join('').replace(/\n+/g, '\n').trim();
}
