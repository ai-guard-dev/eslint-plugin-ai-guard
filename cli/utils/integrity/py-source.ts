/**
 * A tolerant Python lexer for integrity analysis.
 *
 * It splits source into logical lines (joining bracketed and backslash
 * continuations), separates comments from code, and knows every string form
 * (prefixes, triple quotes, escapes), so `# noqa` inside a string or
 * `@pytest.mark.skip` inside a docstring is never mistaken for code or a
 * directive. It never throws: malformed input still yields lines.
 */

export interface PyLogicalLine {
  /** First physical line (1-based). */
  line: number;
  endLine: number;
  /** Column of the first character (tabs expanded to multiples of 8). */
  indent: number;
  /** Code with comments removed; string literals kept verbatim. */
  code: string;
  /** Code with comments removed and every string literal replaced by `""`. */
  bare: string;
}

export interface PyComment {
  line: number;
  column: number;
  /** Comment text without the leading `#`. */
  text: string;
  /** No code precedes the comment on its physical line. */
  ownLine: boolean;
}

export interface PySource {
  lines: PyLogicalLine[];
  comments: PyComment[];
}

export function scanPython(text: string): PySource {
  const src = text.replace(/\r\n?/g, '\n');
  const n = src.length;
  const lines: PyLogicalLine[] = [];
  const comments: PyComment[] = [];
  let i = 0;
  let line = 1;
  let lineStart = 0;
  let depth = 0;
  let continued = false;
  let physHasCode = false;
  let cur: { line: number; indent: number; code: string; bare: string } | null = null;

  const readComment = (): void => {
    const start = i;
    while (i < n && src[i] !== '\n') i++;
    comments.push({ line, column: start - lineStart, text: src.slice(start + 1, i), ownLine: !physHasCode });
  };
  const newline = (): void => {
    line++;
    i++;
    lineStart = i;
    physHasCode = false;
  };

  while (i < n) {
    if (cur === null) {
      let indent = 0;
      while (i < n && (src[i] === ' ' || src[i] === '\t' || src[i] === '\f')) {
        indent = src[i] === '\t' ? (Math.floor(indent / 8) + 1) * 8 : indent + 1;
        i++;
      }
      if (i >= n) break;
      if (src[i] === '\n') { newline(); continue; }
      if (src[i] === '#') { readComment(); continue; }
      cur = { line, indent, code: '', bare: '' };
    }
    const ch = src[i];
    if (ch === '#') { readComment(); continue; }
    if (ch === '\n') {
      if (depth > 0 || continued) {
        continued = false;
        cur.code += ' ';
        cur.bare += ' ';
        newline();
        continue;
      }
      lines.push({ line: cur.line, endLine: line, indent: cur.indent, code: cur.code.trim(), bare: cur.bare.trim() });
      cur = null;
      newline();
      continue;
    }
    if (ch === '\\' && src[i + 1] === '\n') { continued = true; i++; continue; }
    if (ch === '"' || ch === "'") {
      // A prefix (r, b, f, rb, …) is already part of the code; even in a raw
      // string a backslash keeps the next quote from ending it.
      const triple = src[i + 1] === ch && src[i + 2] === ch;
      const quote = triple ? ch.repeat(3) : ch;
      let j = i + quote.length;
      while (j < n) {
        const c = src[j];
        if (c === '\\') {
          if (src[j + 1] === '\n') { line++; lineStart = j + 2; }
          j += 2;
          continue;
        }
        if (triple ? src.startsWith(quote, j) : c === ch) { j += quote.length; break; }
        if (c === '\n') {
          if (!triple) break; // unterminated single-quoted string: stop at the line end
          line++;
          lineStart = j + 1;
        }
        j++;
      }
      const end = Math.min(j, n);
      cur.code += src.slice(i, end);
      cur.bare += '""';
      physHasCode = true;
      i = end;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth = Math.max(0, depth - 1);
    if (ch !== ' ' && ch !== '\t') physHasCode = true;
    cur.code += ch;
    cur.bare += ch;
    i++;
  }
  if (cur !== null && cur.code.trim() !== '') {
    lines.push({ line: cur.line, endLine: line, indent: cur.indent, code: cur.code.trim(), bare: cur.bare.trim() });
  }
  return { lines, comments };
}

/** String literal values in a code fragment (prefixes and escapes kept as written). */
export function stringLiterals(code: string): string[] {
  const out: string[] = [];
  // `[^\\]` after the escape branch: with `[\s\S]` both branches match a backslash, and an
  // unterminated string full of backslashes backtracks exponentially.
  const re = /[rRuUbBfF]{0,2}("""|'''|"|')((?:\\[\s\S]|(?!\1)[^\\])*?)\1/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(code)) !== null) out.push(m[2]);
  return out;
}

/** Index of the first `ch` outside brackets in `text`, or -1. */
export function indexAtDepthZero(text: string, ch: string, from = 0): number {
  let depth = 0;
  for (let k = from; k < text.length; k++) {
    const c = text[k];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth = Math.max(0, depth - 1);
    else if (depth === 0 && c === ch) return k;
  }
  return -1;
}
