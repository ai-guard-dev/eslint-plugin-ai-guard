/**
 * Parsers for Python tool configuration: TOML (pyproject.toml, ruff.toml) and
 * INI (setup.cfg, tox.ini, pytest.ini, .coveragerc, mypy.ini, .flake8,
 * .pylintrc). Both are small, dependency-free and throw on input they cannot
 * read, so the caller can record a parse error instead of guessing.
 */

import path from 'path';

export type PyConfigFile =
  | 'pyproject' | 'setup-cfg' | 'tox-ini' | 'pytest-ini' | 'coveragerc'
  | 'mypy-ini' | 'ruff-toml' | 'flake8' | 'pylintrc' | 'pyrightconfig';

export function classifyPyConfig(repoPath: string): PyConfigFile | null {
  const base = path.posix.basename(repoPath.replace(/\\/g, '/'));
  switch (base) {
    case 'pyproject.toml': return 'pyproject';
    case 'setup.cfg': return 'setup-cfg';
    case 'tox.ini': return 'tox-ini';
    case 'pytest.ini': case '.pytest.ini': return 'pytest-ini';
    case '.coveragerc': return 'coveragerc';
    case 'mypy.ini': case '.mypy.ini': return 'mypy-ini';
    case 'ruff.toml': case '.ruff.toml': return 'ruff-toml';
    case '.flake8': return 'flake8';
    case '.pylintrc': case 'pylintrc': return 'pylintrc';
    case 'pyrightconfig.json': return 'pyrightconfig';
    default: return null;
  }
}

export function isLefthookConfig(repoPath: string): boolean {
  return /^\.?lefthook(-local)?\.(ya?ml|toml|json)$/.test(path.posix.basename(repoPath.replace(/\\/g, '/')));
}

export type TomlValue = string | number | boolean | TomlValue[] | TomlTable;
export interface TomlTable { [key: string]: TomlValue }

class TomlError extends Error {}

/** Parse TOML 1.0 into plain objects. Dates and times are kept as strings. */
export function parseToml(text: string): TomlTable {
  const src = text.replace(/\r\n?/g, '\n');
  const root: TomlTable = {};
  let current: TomlTable = root;
  let i = 0;
  let line = 1;
  const fail = (msg: string): never => { throw new TomlError(`TOML line ${line}: ${msg}`); };
  const peek = (k = 0): string => src[i + k] ?? '';
  const skipWs = (): void => { while (peek() === ' ' || peek() === '\t') i++; };
  const skipComment = (): void => { if (peek() === '#') while (i < src.length && peek() !== '\n') i++; };
  const skipWsNl = (): void => {
    for (;;) {
      skipWs();
      skipComment();
      if (peek() === '\n') { line++; i++; continue; }
      if (peek() === '\r') { i++; continue; }
      break;
    }
  };

  const basicString = (): string => {
    let out = '';
    i++;
    for (;;) {
      const c = peek();
      if (c === '' || c === '\n') fail('unterminated string');
      i++;
      if (c === '"') return out;
      if (c === '\\') out += escape();
      else out += c;
    }
  };
  const escape = (): string => {
    const e = peek();
    i++;
    switch (e) {
      case 'b': return '\b';
      case 't': return '\t';
      case 'n': return '\n';
      case 'f': return '\f';
      case 'r': return '\r';
      case 'e': return '\x1b';
      case '"': return '"';
      case '\\': return '\\';
      case 'u': case 'U': {
        const len = e === 'u' ? 4 : 8;
        const hex = src.slice(i, i + len);
        if (!/^[0-9a-fA-F]+$/.test(hex) || hex.length !== len) fail('bad unicode escape');
        i += len;
        return String.fromCodePoint(parseInt(hex, 16));
      }
      default: return fail(`bad escape \\${e}`);
    }
  };
  const multilineBasic = (): string => {
    i += 3;
    if (peek() === '\n') { i++; line++; }
    let out = '';
    for (;;) {
      if (i >= src.length) fail('unterminated multi-line string');
      if (src.startsWith('"""', i)) {
        // Up to two quotes may directly precede the closing delimiter.
        let extra = 0;
        while (src[i + 3 + extra] === '"' && extra < 2) extra++;
        out += '"'.repeat(extra);
        i += 3 + extra;
        return out;
      }
      const c = peek();
      if (c === '\\') {
        i++;
        if (/^[ \t]*\n/.test(src.slice(i))) {
          while (/\s/.test(peek())) { if (peek() === '\n') line++; i++; }
          continue;
        }
        out += escape();
        continue;
      }
      if (c === '\n') line++;
      out += c;
      i++;
    }
  };
  const literalString = (): string => {
    const end = src.indexOf("'", i + 1);
    const nl = src.indexOf('\n', i + 1);
    if (end < 0 || (nl >= 0 && nl < end)) fail('unterminated literal string');
    const out = src.slice(i + 1, end);
    i = end + 1;
    return out;
  };
  const multilineLiteral = (): string => {
    i += 3;
    if (peek() === '\n') { i++; line++; }
    const end = src.indexOf("'''", i);
    if (end < 0) fail('unterminated multi-line literal string');
    let close = end;
    while (src[close + 3] === "'" && close - end < 2) close++;
    const out = src.slice(i, close);
    line += (out.match(/\n/g) ?? []).length;
    i = close + 3;
    return out;
  };

  const key = (): string[] => {
    const parts: string[] = [];
    for (;;) {
      skipWs();
      const c = peek();
      if (c === '"') parts.push(basicString());
      else if (c === "'") parts.push(literalString());
      else {
        const m = /^[A-Za-z0-9_-]+/.exec(src.slice(i));
        if (!m) fail('expected a key');
        parts.push(m![0]);
        i += m![0].length;
      }
      skipWs();
      if (peek() === '.') { i++; continue; }
      return parts;
    }
  };

  const value = (): TomlValue => {
    const c = peek();
    if (src.startsWith('"""', i)) return multilineBasic();
    if (c === '"') return basicString();
    if (src.startsWith("'''", i)) return multilineLiteral();
    if (c === "'") return literalString();
    if (c === '[') {
      i++;
      const arr: TomlValue[] = [];
      for (;;) {
        skipWsNl();
        if (peek() === ']') { i++; return arr; }
        arr.push(value());
        skipWsNl();
        if (peek() === ',') { i++; continue; }
        if (peek() === ']') { i++; return arr; }
        fail('expected , or ] in array');
      }
    }
    if (c === '{') {
      i++;
      const table: TomlTable = {};
      skipWs();
      if (peek() === '}') { i++; return table; }
      for (;;) {
        const k = key();
        if (peek() !== '=') fail('expected = in inline table');
        i++;
        skipWs();
        setPath(table, k, value());
        skipWs();
        if (peek() === ',') { i++; skipWs(); continue; }
        if (peek() === '}') { i++; return table; }
        fail('expected , or } in inline table');
      }
    }
    const m = /^[^\s,\]}#]+/.exec(src.slice(i));
    if (!m) return fail('expected a value');
    let raw = m![0];
    i += raw.length;
    // A date and a time may be separated by a space: 1979-05-27 07:32:00Z
    const time = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? /^ \d{2}:[^\s,\]}#]*/.exec(src.slice(i)) : null;
    if (time) { raw += time[0]; i += time[0].length; }
    if (raw === 'true') return true;
    if (raw === 'false') return false;
    const num = raw.replace(/_/g, '');
    if (/^[+-]?(?:0x[0-9a-fA-F]+|0o[0-7]+|0b[01]+)$/.test(num)) return Number(num.replace(/^\+/, ''));
    if (/^[+-]?(?:\d+)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(num)) return Number(num);
    if (/^[+-]?(?:inf|nan)$/.test(num)) return num.includes('nan') ? NaN : (num.startsWith('-') ? -Infinity : Infinity);
    return raw; // dates and times
  };

  const isTable = (v: TomlValue | undefined): v is TomlTable => typeof v === 'object' && v !== null && !Array.isArray(v);
  function setPath(table: TomlTable, parts: string[], v: TomlValue): void {
    let t = table;
    for (const p of parts.slice(0, -1)) {
      if (t[p] === undefined) t[p] = {};
      const next = t[p];
      if (!isTable(next)) fail(`key ${parts.join('.')} conflicts with a value`);
      t = next as TomlTable;
    }
    t[parts[parts.length - 1]] = v;
  }
  const tableAt = (parts: string[], arrayTable: boolean): TomlTable => {
    let t = root;
    parts.forEach((p, idx) => {
      const last = idx === parts.length - 1;
      if (last && arrayTable) {
        if (t[p] === undefined) t[p] = [];
        const arr = t[p];
        if (!Array.isArray(arr)) fail(`${parts.join('.')} is not an array of tables`);
        const fresh: TomlTable = {};
        (arr as TomlValue[]).push(fresh);
        t = fresh;
        return;
      }
      if (t[p] === undefined) t[p] = {};
      let next = t[p];
      if (Array.isArray(next)) next = next[next.length - 1];
      if (!isTable(next)) fail(`${parts.join('.')} conflicts with a value`);
      t = next as TomlTable;
    });
    return t;
  };

  for (;;) {
    skipWsNl();
    if (i >= src.length) break;
    if (peek() === '[') {
      const arrayTable = peek(1) === '[';
      i += arrayTable ? 2 : 1;
      const parts = key();
      if (arrayTable ? !src.startsWith(']]', i) : peek() !== ']') fail('unterminated table header');
      i += arrayTable ? 2 : 1;
      current = tableAt(parts, arrayTable);
    } else {
      const k = key();
      if (peek() !== '=') fail('expected =');
      i++;
      skipWs();
      setPath(current, k, value());
    }
    skipWs();
    skipComment();
    if (i < src.length && peek() !== '\n') fail('unexpected text after value');
  }
  return root;
}

export type IniSections = Map<string, Map<string, string>>;

/**
 * Parse INI the way configparser reads it: `[section]`, `key = value` or
 * `key: value`, indented continuation lines, `#`/`;` comment lines. Keys are
 * lower-cased; values keep their line breaks. Inline comments after
 * whitespace are removed.
 */
export function parseIni(text: string): IniSections {
  const sections: IniSections = new Map();
  let section: Map<string, string> | null = null;
  let lastKey: string | null = null;
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  lines.forEach((raw, idx) => {
    if (/^\s*[#;]/.test(raw) || raw.trim() === '') return;
    const stripped = raw.replace(/\s+[#;].*$/, '');
    if (/^\s/.test(raw) && lastKey && section) {
      section.set(lastKey, `${section.get(lastKey)}\n${stripped.trim()}`.replace(/^\n/, ''));
      return;
    }
    const header = /^\[([^\]]+)\]\s*$/.exec(stripped.trim());
    if (header) {
      const name = header[1].trim();
      section = sections.get(name) ?? new Map();
      sections.set(name, section);
      lastKey = null;
      return;
    }
    const kv = /^([^=:]+?)\s*[=:]\s*(.*)$/.exec(stripped.trim());
    if (!kv) {
      if (section) { lastKey = null; return; } // a bare key (allow_no_value)
      throw new Error(`INI line ${idx + 1}: expected a section header`);
    }
    if (!section) throw new Error(`INI line ${idx + 1}: key outside a section`);
    lastKey = kv[1].trim().toLowerCase();
    section.set(lastKey, kv[2].trim());
  });
  return sections;
}
