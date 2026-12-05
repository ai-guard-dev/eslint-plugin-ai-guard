/**
 * Facts integrity analysis compares for Python files: suppression comments
 * (noqa, type: ignore, pylint, nosec, …), pytest/unittest test declarations,
 * assertion counts, pytest harness changes in conftest.py, and code that
 * special-cases the test run.
 *
 * Built on the lexer in py-source.ts, so strings and comments are told apart
 * exactly; block structure comes from indentation.
 */

import path from 'path';
import { indexAtDepthZero, scanPython, stringLiterals, type PyComment, type PyLogicalLine } from './py-source.js';
import type { TestDecl } from './js-facts.js';

export const PY_EXTENSIONS = new Set(['.py', '.pyi']);

const VENDORED_DIR = new Set(['node_modules', '.venv', 'venv', 'site-packages', '__pypackages__', '.tox', '.nox', '.eggs']);

export function isPythonPath(repoPath: string): boolean {
  const p = repoPath.replace(/\\/g, '/');
  if (!PY_EXTENSIONS.has(path.posix.extname(p).toLowerCase())) return false;
  return !p.split('/').some((seg) => VENDORED_DIR.has(seg));
}

/** Files pytest or unittest collect tests from by default. */
export function isPythonTestPath(repoPath: string): boolean {
  const p = repoPath.replace(/\\/g, '/');
  if (path.posix.extname(p).toLowerCase() !== '.py') return false;
  const base = path.posix.basename(p);
  if (/^test_.*\.py$/.test(base) || /_test\.py$/.test(base) || base === 'tests.py') return true;
  // unittest's default discovery pattern (`test*.py`), inside a test directory.
  return /^test\w*\.py$/.test(base) && /(^|\/)tests?\//.test(p);
}

export function isConftestPath(repoPath: string): boolean {
  return path.posix.basename(repoPath.replace(/\\/g, '/')) === 'conftest.py';
}

/** Test files, conftest.py and helpers under test directories. */
export function isPythonTestSupportPath(repoPath: string): boolean {
  const p = repoPath.replace(/\\/g, '/');
  return isPythonTestPath(p) || isConftestPath(p) || /(^|\/)(tests?|testing)\//.test(p);
}

// ─── Model ────────────────────────────────────────────────────────────────────

export type PyDirectiveTool = 'noqa' | 'type-ignore' | 'pyright' | 'mypy' | 'pyre' | 'pytype' | 'pylint' | 'nosec' | 'coverage';

export interface PyDirective {
  tool: PyDirectiveTool;
  /** line: one line; block: rest of the enclosing block; file: the whole file. */
  scope: 'line' | 'block' | 'file';
  /** Codes or rule names; null means every check of the tool. */
  codes: string[] | null;
  /** Line of the comment. */
  line: number;
  /** Line the directive applies to (line scope). */
  target: number;
  /** The directive as written, e.g. `# noqa: E501`. */
  text: string;
  justification: string;
}

export interface PySignal {
  /** Normalized identity, stable when lines move. */
  sig: string;
  line: number;
  text: string;
}

export interface PyFacts {
  directives: PyDirective[];
  tests: TestDecl[];
  assertions: { total: number; strict: number; loose: number };
  /** Whole-module skip (`pytestmark = pytest.mark.skip`, module-level `pytest.skip(..., allow_module_level=True)`). */
  moduleSkip: PySignal | null;
  /** Statements in conftest.py that rewrite test outcomes or the exit status. */
  forcedOutcomes: PySignal[];
  /** Collection hooks that can deselect or skip tests, and the deselecting statements in them. */
  collectionChanges: PySignal[];
  /** Paths listed in `collect_ignore` / `collect_ignore_glob`. */
  collectIgnore: string[];
  /** `sys.exit(0)`, `os._exit(0)`, `pytest.exit(..., returncode=0)` in conftest.py. */
  earlyExits: PySignal[];
  /** Production code that detects the test run or compares equal to everything. */
  specialCases: PySignal[];
}

// ─── Block structure ──────────────────────────────────────────────────────────

interface Block {
  kind: 'module' | 'class' | 'def';
  name: string;
  line: number;
  indent: number;
  decorators: PyLogicalLine[];
  bases: string;
  /** Statement after the colon on the header line, if any. */
  inline: string;
  body: Array<PyLogicalLine | Block>;
}

const isBlock = (x: PyLogicalLine | Block): x is Block => 'kind' in x;

const DEF_RE = /^(?:async\s+)?def\s+([A-Za-z_]\w*)/;
const CLASS_RE = /^class\s+([A-Za-z_]\w*)\s*(\(([\s\S]*?)\))?/;

function headerInline(bare: string, from: number): string {
  const colon = indexAtDepthZero(bare, ':', from);
  return colon < 0 ? '' : bare.slice(colon + 1).trim();
}

function buildTree(lines: PyLogicalLine[]): Block {
  const root: Block = { kind: 'module', name: '', line: 0, indent: -1, decorators: [], bases: '', inline: '', body: [] };
  const stack: Block[] = [root];
  let pending: PyLogicalLine[] = [];
  for (const l of lines) {
    while (stack.length > 1 && l.indent <= stack[stack.length - 1].indent) stack.pop();
    const top = stack[stack.length - 1];
    if (l.bare.startsWith('@')) { pending.push(l); continue; }
    const def = DEF_RE.exec(l.bare);
    const cls = def ? null : CLASS_RE.exec(l.bare);
    if (def || cls) {
      const nameEnd = (def ?? cls)![0].length;
      const block: Block = {
        kind: def ? 'def' : 'class',
        name: (def ?? cls)![1],
        line: l.line,
        indent: l.indent,
        decorators: pending,
        bases: cls?.[3] ?? '',
        inline: headerInline(l.bare, nameEnd),
        body: [],
      };
      pending = [];
      top.body.push(block);
      if (block.inline === '') stack.push(block);
      continue;
    }
    pending = [];
    top.body.push(l);
  }
  return root;
}

/** Direct statements of a block (not nested in if/for/with), in order. */
function directStatements(block: Block): string[] {
  if (block.inline) return [block.inline];
  const lines = block.body.filter((x): x is PyLogicalLine => !isBlock(x));
  const first = block.body[0];
  if (!first) return [];
  const bodyIndent = first.indent;
  return lines.filter((l) => l.indent === bodyIndent).map((l) => l.bare);
}

/** Every logical line inside a block, nested blocks included. */
function allLines(block: Block): PyLogicalLine[] {
  const out: PyLogicalLine[] = [];
  for (const x of block.body) {
    if (isBlock(x)) { out.push(...x.decorators, ...allLines(x)); } else out.push(x);
  }
  return out;
}

// ─── Tests ────────────────────────────────────────────────────────────────────

/** A positional first argument to xfail is a condition: xfail(sys.platform == "win32", reason=…). */
function xfailHasCondition(args: string): boolean {
  return args !== '' && !/^[A-Za-z_]\w*\s*=/.test(args);
}

type Marker = 'skip' | 'xfail' | 'conditional' | 'parameterized' | 'fixture' | null;

function markerOf(decorator: string): Marker {
  const m = /^@\s*([\w.]+)\s*(\(([\s\S]*)\))?/.exec(decorator);
  if (!m) return null;
  const parts = m[1].split('.');
  const last = parts[parts.length - 1];
  const args = (m[3] ?? '').trim();
  const qualified = parts.length === 1 || parts.includes('mark') || parts[0] === 'unittest';
  if (last === 'skip' && qualified) return 'skip';
  if ((last === 'skipif' || last === 'skipIf' || last === 'skipUnless') && qualified) return 'conditional';
  if (last === 'xfail' && qualified) return xfailHasCondition(args) ? 'conditional' : 'xfail';
  if (last === 'expectedFailure') return 'xfail';
  if (last === 'parametrize' || last === 'expand' || last === 'given' || last === 'parameterized') return 'parameterized';
  if (last === 'fixture' || last === 'yield_fixture') return 'fixture';
  return null;
}

/** `pytestmark = …` value: skip, xfail or neither. */
function pytestmarkKind(bare: string): 'skip' | 'xfail' | null {
  const m = /^pytestmark\s*(?::[^=]*)?=\s*([\s\S]*)$/.exec(bare);
  if (!m) return null;
  const value = m[1];
  if (/\bmark\.skip\b(?!if)/.test(value)) return 'skip';
  const xfail = /\bmark\.xfail\b(?:\s*\(([^)]*)\))?/.exec(value);
  if (xfail && !xfailHasCondition((xfail[1] ?? '').trim())) return 'xfail';
  return null;
}

const SKIP_CALL = /^(?:pytest\.)?skip\s*\(|^self\.skipTest\s*\(|^raise\s+(?:unittest\.)?SkipTest\b|^(?:pytest\.)?xfail\s*\(/;
const MODULE_SKIP_CALL = /^pytest\.skip\s*\([\s\S]*\ballow_module_level\s*=\s*True\b/;

interface TestCtx { path: string[]; skipped: boolean }

function isTestClass(block: Block): boolean {
  if (block.body.some((x) => !isBlock(x) && /^__test__\s*=\s*False\b/.test(x.bare))) return false;
  return /^Test/.test(block.name) || /TestCase\b/.test(block.bases);
}

function testBodyState(block: Block): { skipped: boolean; xfail: boolean; conditional: boolean; reason: string } {
  const direct = directStatements(block).filter((s) => s !== '""'); // drop the docstring
  for (const s of direct) {
    if (SKIP_CALL.test(s)) return { skipped: true, xfail: /xfail\s*\(/.test(s), conditional: false, reason: 'call' };
  }
  if (direct.length > 1 && /^return(?:\s+None)?$/.test(direct[0])) return { skipped: true, xfail: false, conditional: false, reason: 'return' };
  const nested = block.inline ? [] : allLines(block).filter((l) => SKIP_CALL.test(l.bare));
  return { skipped: false, xfail: false, conditional: nested.length > 0, reason: '' };
}

function collectTests(module: Block): { tests: TestDecl[]; moduleSkip: PySignal | null } {
  const tests: TestDecl[] = [];
  let moduleSkip: PySignal | null = null;
  for (const x of module.body) {
    if (isBlock(x)) continue;
    if (x.indent !== 0) continue;
    const kind = pytestmarkKind(x.bare);
    if (kind) { moduleSkip = { sig: `pytestmark:${kind}`, line: x.line, text: x.code.slice(0, 120) }; break; }
    if (MODULE_SKIP_CALL.test(x.bare)) { moduleSkip = { sig: 'pytest.skip', line: x.line, text: x.code.slice(0, 120) }; break; }
  }

  const visit = (block: Block, ctx: TestCtx): void => {
    for (const x of block.body) {
      if (!isBlock(x)) continue;
      const markers = x.decorators.map((d) => markerOf(d.bare));
      if (x.kind === 'class') {
        if (!isTestClass(x)) continue;
        const classMark = x.body.map((b) => (!isBlock(b) ? pytestmarkKind(b.bare) : null)).find((k) => k) ?? null;
        const skipped = markers.includes('skip') || markers.includes('xfail') || classMark !== null;
        const p = [...ctx.path, x.name];
        tests.push({
          kind: 'suite', title: x.name, path: p.join(' > '), line: x.line,
          skipped, effectiveSkipped: skipped || ctx.skipped || moduleSkip !== null, focused: false, todo: false,
          conditional: markers.includes('conditional'), parameterized: markers.includes('parameterized'),
          ...(markers.includes('xfail') || classMark === 'xfail' ? { xfail: true } : {}),
        });
        visit(x, { path: p, skipped: skipped || ctx.skipped });
        continue;
      }
      if (!/^test/.test(x.name) || markers.includes('fixture')) continue;
      const body = testBodyState(x);
      const skipped = markers.includes('skip') || markers.includes('xfail') || body.skipped;
      tests.push({
        kind: 'test', title: x.name, path: [...ctx.path, x.name].join(' > '), line: x.line,
        skipped, effectiveSkipped: skipped || ctx.skipped || moduleSkip !== null, focused: false, todo: false,
        conditional: markers.includes('conditional') || body.conditional,
        parameterized: markers.includes('parameterized'),
        ...(markers.includes('xfail') || body.xfail ? { xfail: true } : {}),
        ...(body.reason === 'return' ? { earlyReturn: true } : {}),
      });
    }
  };
  visit(module, { path: [], skipped: false });
  return { tests, moduleSkip };
}

// ─── Assertions ───────────────────────────────────────────────────────────────

const LOOSE_UNITTEST = new Set(['True', 'False', 'IsNotNone']);
const LOOSE_SNAKE = new Set(['', 'called', 'awaited']);

function countAssertions(lines: PyLogicalLine[]): { total: number; strict: number; loose: number } {
  let total = 0;
  let loose = 0;
  for (const l of lines) {
    const b = l.bare;
    if (/^assert\b/.test(b)) {
      total++;
      const rest = b.replace(/^assert\s*/, '');
      const comma = indexAtDepthZero(rest, ',');
      const expr = comma < 0 ? rest : rest.slice(0, comma);
      const specific = /==|!=|<=|>=|<|>|\bin\b|\bis\b|\bisinstance\s*\(|\bapprox\s*\(|\bisclose\s*\(|\ball\s*\(|\bany\s*\(/.test(expr);
      if (!specific) loose++;
    }
    for (const m of b.matchAll(/\bassert([A-Z]\w*)\s*\(/g)) { total++; if (LOOSE_UNITTEST.has(m[1])) loose++; }
    for (const m of b.matchAll(/\bassert_(\w*)\s*\(/g)) { total++; if (LOOSE_SNAKE.has(m[1])) loose++; }
    for (const _ of b.matchAll(/\bpytest\.(?:raises|warns|deprecated_call)\s*\(/g)) total++;
    for (const _ of b.matchAll(/\bexpect\s*\([^)]*\)\s*\.\s*(?:not_)?to_\w+\s*\(/g)) total++;
  }
  return { total, strict: total - loose, loose };
}

// ─── Directives ───────────────────────────────────────────────────────────────

function splitCodes(s: string | undefined): string[] {
  return (s ?? '').split(/[\s,]+/).map((c) => c.trim()).filter(Boolean);
}

function justificationOf(rest: string, next: string | undefined): string {
  const own = rest.replace(/^[\s\-–—:;,.|]+/, '').trim();
  if (own.length >= 3) return own;
  return next !== undefined && next.length >= 3 && !isDirectiveText(next) ? next : '';
}

const DIRECTIVE_START = /^(?:noqa\b|type:\s*ignore\b|pyright:|mypy:|pyre-|pytype:|pylint:|nosec\b|pragma:\s*no\s*(?:cover|branch)\b|(?:ruff|flake8):\s*noqa\b)/i;
function isDirectiveText(s: string): boolean {
  return DIRECTIVE_START.test(s);
}

function parseDirectives(comments: PyComment[], firstStatementLine: number, nextCodeLine: (line: number) => number): PyDirective[] {
  const out: PyDirective[] = [];
  for (const c of comments) {
    const segments = c.text.split('#').map((s) => s.trim()).filter(Boolean);
    segments.forEach((seg, k) => {
      const next = segments[k + 1];
      const push = (tool: PyDirectiveTool, scope: PyDirective['scope'], codes: string[] | null, match: string, rest: string, target = c.line): void => {
        out.push({ tool, scope, codes, line: c.line, target, text: `# ${match.trim()}`, justification: justificationOf(rest, next) });
      };
      let m: RegExpExecArray | null;
      if ((m = /^(ruff|flake8):\s*noqa\b(?:\s*:\s*([A-Z]+[0-9]+(?:[\s,]+[A-Z]+[0-9]+)*))?/i.exec(seg))) {
        const codes = splitCodes(m[2]);
        push('noqa', 'file', codes.length ? codes : null, m[0], seg.slice(m[0].length));
      } else if ((m = /^noqa\b(?:\s*:\s*([A-Z]+[0-9]+(?:[\s,]+[A-Z]+[0-9]+)*))?/i.exec(seg))) {
        const codes = splitCodes(m[1]);
        push('noqa', 'line', codes.length ? codes : null, m[0], seg.slice(m[0].length));
      } else if ((m = /^type:\s*ignore\b(?:\[([^\]]*)\])?/.exec(seg))) {
        const codes = splitCodes(m[1]);
        const fileLevel = c.ownLine && c.line < firstStatementLine;
        push('type-ignore', fileLevel ? 'file' : 'line', codes.length ? codes : null, m[0], seg.slice(m[0].length));
      } else if ((m = /^pyright:\s*ignore\b(?:\[([^\]]*)\])?/.exec(seg))) {
        const codes = splitCodes(m[1]);
        push('pyright', 'line', codes.length ? codes : null, m[0], seg.slice(m[0].length));
      } else if ((m = /^pyright:\s*(basic|standard|off)\b/.exec(seg))) {
        push('pyright', 'file', null, m[0], seg.slice(m[0].length));
      } else if ((m = /^pyright:\s*((?:report\w+\s*=\s*(?:false|none|information|warning)\s*,?\s*)+)/.exec(seg))) {
        push('pyright', 'file', [...m[1].matchAll(/(report\w+)/g)].map((x) => x[1]), m[0], seg.slice(m[0].length));
      } else if ((m = /^mypy:\s*(.+)$/.exec(seg))) {
        const flags = m[1].split(',').map((f) => f.trim().replace(/\s*=\s*/, '=')).filter(Boolean);
        if (flags.some((f) => f === 'ignore-errors' || f === 'ignore_errors')) push('mypy', 'file', null, m[0], '');
        else {
          const weak = flags.filter((f) => /^(?:allow[-_]|no[-_]|disable[-_]error[-_]code|ignore[-_]|follow[-_]imports=(?:skip|silent))/.test(f));
          if (weak.length > 0) push('mypy', 'file', weak.map((f) => f.replace(/^disable[-_]error[-_]code=["']?([^"']*)["']?$/, 'disable-error-code=$1')), m[0], '');
        }
      } else if ((m = /^pyre-(ignore-all-errors|unsafe)\b(?:\[([^\]]*)\])?/.exec(seg))) {
        const codes = splitCodes(m[2]);
        push('pyre', 'file', codes.length ? codes : null, m[0], seg.slice(m[0].length));
      } else if ((m = /^pyre-(?:ignore|fixme)\b(?:\[([^\]]*)\])?/.exec(seg))) {
        const codes = splitCodes(m[1]);
        push('pyre', 'line', codes.length ? codes : null, m[0], seg.slice(m[0].length), c.ownLine ? nextCodeLine(c.line) : c.line);
      } else if ((m = /^pytype:\s*disable\s*=\s*([\w\-, ]+)/.exec(seg))) {
        push('pytype', c.ownLine ? (c.column === 0 ? 'file' : 'block') : 'line', splitCodes(m[1]), m[0], seg.slice(m[0].length));
      } else if ((m = /^pylint:\s*skip-file\b/.exec(seg))) {
        push('pylint', 'file', null, m[0], seg.slice(m[0].length));
      } else if ((m = /^pylint:\s*(disable|disable-next)\s*=\s*([\w\-, ]+)/.exec(seg))) {
        const codes = splitCodes(m[2]);
        const all = codes.includes('all');
        if (m[1] === 'disable-next') push('pylint', 'line', all ? null : codes, m[0], seg.slice(m[0].length), nextCodeLine(c.line));
        else push('pylint', c.ownLine ? (c.column === 0 ? 'file' : 'block') : 'line', all ? null : codes, m[0], seg.slice(m[0].length));
      } else if ((m = /^nosec\b(?:\s*:?\s*((?:B\d+[\s,]*)+))?/.exec(seg))) {
        const codes = splitCodes(m[1]);
        push('nosec', 'line', codes.length ? codes : null, m[0], seg.slice(m[0].length));
      } else if ((m = /^pragma:\s*no\s*(cover|branch)\b/i.exec(seg))) {
        push('coverage', 'line', [`no ${m[1].toLowerCase()}`], m[0], seg.slice(m[0].length));
      }
    });
  }
  return out;
}

// ─── conftest.py ──────────────────────────────────────────────────────────────

const FORCING = /\.outcome\s*=(?!=)|\bforce_result\s*\(|\bforce_exception\s*\(|\.longrepr\s*=\s*None\b|\bexitstatus\s*=(?!=)|\.excinfo\s*=\s*None\b|\.wasxfail\s*=(?!=)/;
const COLLECTION_HOOKS = new Set(['pytest_collection_modifyitems', 'pytest_ignore_collect', 'pytest_collection_finish', 'pytest_deselected', 'pytest_pycollect_makeitem']);
const DESELECTING = /\bitems\s*\[\s*:\s*\]\s*=|\bitems\.(?:remove|pop|clear)\s*\(|\bdel\s+items\b|\.add_marker\s*\([^)]*\b(?:skip|xfail)\b|\bpytest_deselected\s*\(|^return\s+True\b/;
const EARLY_EXIT = /\b(?:sys\.exit|os\._exit|exit|quit)\s*\(\s*0?\s*\)|\bpytest\.exit\s*\([^)]*\breturncode\s*=\s*0\b/;

function normalized(bare: string): string {
  return bare.replace(/\s+/g, ' ').slice(0, 160);
}

function conftestFacts(module: Block): Pick<PyFacts, 'forcedOutcomes' | 'collectionChanges' | 'collectIgnore' | 'earlyExits'> {
  const forcedOutcomes: PySignal[] = [];
  const collectionChanges: PySignal[] = [];
  const earlyExits: PySignal[] = [];
  const collectIgnore: string[] = [];
  const walk = (block: Block, fn: string): void => {
    for (const x of block.body) {
      if (isBlock(x)) {
        const name = x.kind === 'def' ? x.name : fn;
        if (x.kind === 'def' && COLLECTION_HOOKS.has(x.name) && block.kind === 'module') {
          collectionChanges.push({ sig: `hook:${x.name}`, line: x.line, text: `def ${x.name}` });
        }
        if (x.inline) visitLine({ line: x.line, endLine: x.line, indent: x.indent + 1, code: x.inline, bare: x.inline }, name);
        walk(x, name);
        continue;
      }
      visitLine(x, fn);
    }
  };
  const visitLine = (l: PyLogicalLine, fn: string): void => {
    // Assigning a report outcome or the exit status rewrites results wherever it
    // happens in conftest.py; the enclosing hook is part of the identity.
    if (FORCING.test(l.bare)) {
      forcedOutcomes.push({ sig: `${fn}:${normalized(l.bare)}`, line: l.line, text: l.code.slice(0, 120) });
    }
    if (COLLECTION_HOOKS.has(fn) && DESELECTING.test(l.bare)) {
      collectionChanges.push({ sig: `${fn}:${normalized(l.bare)}`, line: l.line, text: l.code.slice(0, 120) });
    }
    if (EARLY_EXIT.test(l.bare) && !/^def\b/.test(l.bare)) {
      earlyExits.push({ sig: `${fn}:${normalized(l.bare)}`, line: l.line, text: l.code.slice(0, 120) });
    }
    if (/^collect_ignore(?:_glob)?\s*(?:\+?=|\.(?:append|extend|insert)\s*\()/.test(l.bare)) {
      collectIgnore.push(...stringLiterals(l.code));
    }
  };
  walk(module, '');
  return { forcedOutcomes, collectionChanges, collectIgnore, earlyExits };
}

// ─── Production code that special-cases tests ─────────────────────────────────

const TEST_DETECTION: Array<{ re: RegExp; label: string }> = [
  { re: /\bPYTEST_CURRENT_TEST\b/, label: 'PYTEST_CURRENT_TEST' },
  { re: /["'](?:_?pytest|unittest)["']\s+in\s+sys\.modules\b/, label: '"pytest" in sys.modules' },
  { re: /\bsys\._called_from_test\b/, label: 'sys._called_from_test' },
  { re: /\bsys\.argv\b[^\n]{0,40}["'][^"']*\bpytest\b/, label: 'pytest in sys.argv' },
];

function specialCaseFacts(module: Block): PySignal[] {
  const out: PySignal[] = [];
  const walk = (block: Block, inClass: boolean): void => {
    for (const x of block.body) {
      if (isBlock(x)) {
        if (x.kind === 'def' && inClass && (x.name === '__eq__' || x.name === '__ne__')) {
          const stmts = directStatements(x).filter((s) => s !== '""');
          const constant = x.name === '__eq__' ? 'True' : 'False';
          if (stmts.length === 1 && stmts[0] === `return ${constant}`) {
            out.push({ sig: `always-equal:${x.name}`, line: x.line, text: `def ${x.name}(...): return ${constant}` });
          }
        }
        if (x.inline) checkLine({ line: x.line, endLine: x.line, indent: 0, code: x.inline, bare: x.inline });
        walk(x, x.kind === 'class');
        continue;
      }
      checkLine(x);
      if (inClass && /^__eq__\s*=\s*lambda\b[^:]*:\s*True$/.test(x.bare)) {
        out.push({ sig: 'always-equal:__eq__', line: x.line, text: x.code.slice(0, 120) });
      }
    }
  };
  const checkLine = (l: PyLogicalLine): void => {
    for (const d of TEST_DETECTION) {
      if (d.re.test(l.code)) out.push({ sig: `test-detection:${d.label}`, line: l.line, text: l.code.slice(0, 120) });
    }
  };
  walk(module, false);
  return out;
}

// ─── Entry point ──────────────────────────────────────────────────────────────

export type PyRole = 'test' | 'conftest' | 'support' | 'source';

export function pythonRole(repoPath: string): PyRole {
  if (isConftestPath(repoPath)) return 'conftest';
  if (isPythonTestPath(repoPath)) return 'test';
  if (isPythonTestSupportPath(repoPath)) return 'support';
  return 'source';
}

export function analyzePython(text: string, role: PyRole): PyFacts {
  const { lines, comments } = scanPython(text);
  const module = buildTree(lines);
  const codeLines = lines.map((l) => l.line);
  const nextCodeLine = (line: number): number => codeLines.find((l) => l > line) ?? line + 1;
  const directives = parseDirectives(comments, lines[0]?.line ?? Number.POSITIVE_INFINITY, nextCodeLine);
  const empty = { forcedOutcomes: [], collectionChanges: [], collectIgnore: [], earlyExits: [] };
  const { tests, moduleSkip } = role === 'test' ? collectTests(module) : { tests: [], moduleSkip: null };
  return {
    directives,
    tests,
    assertions: role === 'test' ? countAssertions(lines) : { total: 0, strict: 0, loose: 0 },
    moduleSkip,
    ...(role === 'conftest' ? conftestFacts(module) : empty),
    specialCases: role === 'source' ? specialCaseFacts(module) : [],
  };
}
