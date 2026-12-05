/**
 * Integrity analyzers for Python tool configuration and Git-hook managers.
 *
 * Python settings are read from every changed configuration file
 * (pyproject.toml, setup.cfg, tox.ini, pytest.ini, .coveragerc, mypy.ini,
 * ruff.toml, .flake8, .pylintrc, pyrightconfig.json) and compared change-wide:
 * a setting moved from setup.cfg to pyproject.toml in the same change is not
 * reported as removed. Tiers follow the JavaScript analyzers: lowering a
 * threshold, a strictness flag or a rule severity is high; new exclusions,
 * ignores and per-file exceptions are advisory.
 *
 * Also: .pre-commit-config.yaml and lefthook.yml (any language).
 */

import { compareCommands as compareCommandText } from './analyze-config.js';
import { addedWeakeners, describeWeakener, verificationKey, verificationSegments, type Weakener } from './commands.js';
import { parseIni, parseToml, type IniSections, type PyConfigFile, type TomlTable, type TomlValue } from './py-config-parse.js';
import type { FindingDraft } from './types.js';

// ─── Normalized settings ──────────────────────────────────────────────────────

type Tool = 'coverage' | 'pytest' | 'mypy' | 'pyright' | 'ruff' | 'flake8' | 'pylint' | 'tox';
type Settings = Record<Tool, Map<string, unknown>> & { mypyOverrides: Array<{ modules: string[]; opts: Map<string, unknown> }> };

function emptySettings(): Settings {
  return { coverage: new Map(), pytest: new Map(), mypy: new Map(), pyright: new Map(), ruff: new Map(), flake8: new Map(), pylint: new Map(), tox: new Map(), mypyOverrides: [] };
}

const normKey = (k: string): string => k.replace(/-/g, '_');
const isTable = (v: unknown): v is TomlTable => typeof v === 'object' && v !== null && !Array.isArray(v);

function copyScalars(into: Map<string, unknown>, table: unknown, prefix = ''): void {
  if (!isTable(table)) return;
  for (const [k, v] of Object.entries(table)) {
    if (isTable(v)) continue;
    const key = prefix + normKey(k);
    if (!into.has(key)) into.set(key, v);
  }
}

function ruffFrom(into: Map<string, unknown>, table: unknown): void {
  if (!isTable(table)) return;
  copyScalars(into, table);
  copyScalars(into, table.lint);
  for (const src of [table, table.lint]) {
    if (!isTable(src)) continue;
    for (const k of ['per-file-ignores', 'extend-per-file-ignores']) {
      const pfi = src[k];
      if (!isTable(pfi)) continue;
      const merged = (into.get('per_file_ignores') as Record<string, string[]> | undefined) ?? {};
      for (const [pattern, codes] of Object.entries(pfi)) merged[pattern] = [...(merged[pattern] ?? []), ...listOf(codes)];
      into.set('per_file_ignores', merged);
    }
  }
}

function fromPyproject(doc: TomlTable, s: Settings): void {
  const tool = isTable(doc.tool) ? doc.tool : {};
  if (isTable(tool.coverage)) {
    copyScalars(s.coverage, tool.coverage.run, 'run.');
    copyScalars(s.coverage, tool.coverage.report, 'report.');
  }
  if (isTable(tool.pytest)) {
    copyScalars(s.pytest, tool.pytest.ini_options);
    copyScalars(s.pytest, tool.pytest);
  }
  if (isTable(tool.mypy)) {
    copyScalars(s.mypy, tool.mypy);
    s.mypy.delete('overrides');
    const overrides = Array.isArray(tool.mypy.overrides) ? tool.mypy.overrides : [];
    for (const o of overrides) {
      if (!isTable(o)) continue;
      const opts = new Map<string, unknown>();
      copyScalars(opts, o);
      opts.delete('module');
      s.mypyOverrides.push({ modules: listOf(o.module), opts });
    }
  }
  copyScalars(s.pyright, tool.pyright);
  copyScalars(s.pyright, tool.basedpyright);
  ruffFrom(s.ruff, tool.ruff);
  copyScalars(s.flake8, tool.flake8);
  if (isTable(tool.pylint)) {
    copyScalars(s.pylint, tool.pylint);
    for (const v of Object.values(tool.pylint)) copyScalars(s.pylint, v);
  }
}

function fromIni(sections: IniSections, kind: PyConfigFile, s: Settings): void {
  for (const [name, kv] of sections) {
    const lname = name.toLowerCase().trim();
    const put = (into: Map<string, unknown>, prefix = ''): void => {
      for (const [k, v] of kv) { const key = prefix + normKey(k); if (!into.has(key)) into.set(key, v); }
    };
    if (lname === 'coverage:run' || (kind === 'coveragerc' && lname === 'run')) put(s.coverage, 'run.');
    else if (lname === 'coverage:report' || (kind === 'coveragerc' && lname === 'report')) put(s.coverage, 'report.');
    else if ((lname === 'tool:pytest' && kind === 'setup-cfg') || (lname === 'pytest' && kind !== 'setup-cfg')) put(s.pytest);
    else if (lname === 'mypy') put(s.mypy);
    else if (lname.startsWith('mypy-')) {
      const opts = new Map<string, unknown>();
      for (const [k, v] of kv) opts.set(normKey(k), v);
      s.mypyOverrides.push({ modules: name.trim().slice(5).split(',').map((m) => m.trim()).filter(Boolean), opts });
    } else if (lname === 'flake8') put(s.flake8);
    else if (kind === 'pylintrc' || lname.startsWith('pylint')) put(s.pylint);
    else if (kind === 'tox-ini' && /^testenv\b/.test(lname)) {
      for (const [k, v] of kv) s.tox.set(`${name.trim()}.${normKey(k)}`, v);
    }
  }
}

export function readPySettings(kind: PyConfigFile, text: string): Settings {
  const s = emptySettings();
  switch (kind) {
    case 'pyproject': fromPyproject(parseToml(text), s); break;
    case 'ruff-toml': ruffFrom(s.ruff, parseToml(text)); break;
    case 'pyrightconfig': {
      const doc = JSON.parse(text.replace(/^\uFEFF/, '').replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, '')) as unknown;
      copyScalars(s.pyright, doc);
      break;
    }
    default: fromIni(parseIni(text), kind, s);
  }
  return s;
}

// ─── Value helpers ────────────────────────────────────────────────────────────

function listOf(v: unknown): string[] {
  if (Array.isArray(v)) return v.flatMap((x) => (typeof x === 'string' ? [x.trim()] : typeof x === 'number' ? [String(x)] : [])).filter(Boolean);
  if (typeof v === 'string') return v.split(/[,\n]/).map((x) => x.trim()).filter(Boolean);
  return [];
}

function boolOf(v: unknown): boolean | undefined {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string') {
    const t = v.trim().toLowerCase();
    if (['true', '1', 'yes', 'on'].includes(t)) return true;
    if (['false', '0', 'no', 'off'].includes(t)) return false;
  }
  return undefined;
}

function numOf(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && /^\s*-?\d+(\.\d+)?\s*$/.test(v)) return Number(v);
  return undefined;
}

const code = (x: string): string => `\`${x}\``;
const codes = (xs: string[], max = 6): string => {
  const shown = xs.slice(0, max).map(code).join(', ');
  return xs.length > max ? `${shown} and ${xs.length - max} more` : shown;
};

/** Shell-like split of an addopts string (quotes respected). */
function splitArgs(v: unknown): string[] {
  const text = Array.isArray(v) ? listOf(v).join(' ') : typeof v === 'string' ? v : '';
  return [...text.matchAll(/"[^"]*"|'[^']*'|\S+/g)].map((m) => m[0]);
}

// ─── Comparison ───────────────────────────────────────────────────────────────

export interface PyConfigSide {
  file: string;
  kind: PyConfigFile;
  base: Settings | null;
  head: Settings | null;
}

interface Located<T> { value: T; file: string }

/** First file (in the order given) that sets `tool.key` on one side. */
function lookup(sides: PyConfigSide[], side: 'base' | 'head', tool: Tool, key: string): Located<unknown> | undefined {
  for (const s of sides) {
    const v = s[side]?.[tool].get(key);
    if (v !== undefined) return { value: v, file: s.file };
  }
  return undefined;
}

function hasTool(sides: PyConfigSide[], side: 'base' | 'head', tool: Tool): boolean {
  return sides.some((s) => (s[side]?.[tool].size ?? 0) > 0);
}

function keysOf(sides: PyConfigSide[], tool: Tool): string[] {
  const out = new Set<string>();
  for (const s of sides) for (const side of [s.base, s.head]) side?.[tool].forEach((_, k) => out.add(k));
  return [...out].sort();
}

function listUnion(sides: PyConfigSide[], side: 'base' | 'head', tool: Tool, keys: string[]): Located<string[]> {
  const out: string[] = [];
  let file = '';
  for (const s of sides) {
    for (const k of keys) {
      const v = s[side]?.[tool].get(k);
      if (v === undefined) continue;
      out.push(...listOf(v));
      file ||= s.file;
    }
  }
  return { value: [...new Set(out)], file };
}

const MYPY_STRICT_FAMILY = ['warn_unused_configs', 'disallow_any_generics', 'disallow_subclassing_any', 'disallow_untyped_calls',
  'disallow_untyped_defs', 'disallow_incomplete_defs', 'check_untyped_defs', 'disallow_untyped_decorators', 'warn_redundant_casts',
  'warn_unused_ignores', 'warn_return_any', 'no_implicit_reexport', 'strict_equality', 'extra_checks'];
const MYPY_OTHER = ['disallow_any_unimported', 'disallow_any_expr', 'disallow_any_decorated', 'disallow_any_explicit', 'warn_unreachable', 'strict_bytes'];
/** Options that are on unless turned off. */
const MYPY_DEFAULT_ON = ['strict_optional', 'no_implicit_optional', 'warn_no_return'];

function mypyEffective(opts: Map<string, unknown>, key: string, inherited: boolean | undefined): boolean | undefined {
  const explicit = boolOf(opts.get(key));
  if (explicit !== undefined) return explicit;
  if (key === 'no_implicit_reexport') {
    const implicit = boolOf(opts.get('implicit_reexport'));
    if (implicit !== undefined) return !implicit;
  }
  if (inherited !== undefined) return inherited;
  if (MYPY_STRICT_FAMILY.includes(key) && boolOf(opts.get('strict')) === true) return true;
  if (MYPY_DEFAULT_ON.includes(key)) return true;
  return false;
}

function mergedOpts(sides: PyConfigSide[], side: 'base' | 'head', tool: Tool): Map<string, unknown> {
  const out = new Map<string, unknown>();
  for (const s of sides) s[side]?.[tool].forEach((v, k) => { if (!out.has(k)) out.set(k, v); });
  return out;
}

const PYRIGHT_MODES = ['off', 'basic', 'standard', 'strict'];
function pyrightSeverity(v: unknown): number | undefined {
  if (v === true) return 3;
  if (v === false) return 0;
  if (typeof v !== 'string') return undefined;
  return ({ none: 0, information: 1, warning: 2, error: 3 } as Record<string, number>)[v.toLowerCase()];
}
const PYRIGHT_SEVERITY_NAME = ['none', 'information', 'warning', 'error'];

const RUFF_DEFAULT_SELECT = ['E4', 'E7', 'E9', 'F'];
function covered(selector: string, by: string[]): boolean {
  return by.some((b) => b === 'ALL' || selector === b || selector.startsWith(b));
}

/** pytest options that run fewer tests or let failures through, by flag. */
const PYTEST_NARROWING: Record<string, string> = {
  '-k': 'selects tests by keyword',
  '-m': 'selects tests by marker',
  '--deselect': 'deselects tests',
  '--ignore': 'ignores test paths',
  '--ignore-glob': 'ignores test paths',
  '--continue-on-collection-errors': 'runs even when test files fail to import',
  '--no-cov': 'turns off coverage',
};

function flagsOf(args: string[]): Set<string> {
  return new Set(args.filter((a) => a.startsWith('-')).map((a) => a.split('=')[0]));
}

function covFailUnder(args: string[]): number | undefined {
  for (let k = 0; k < args.length; k++) {
    const m = /^--cov-fail-under(?:=(.+))?$/.exec(args[k]);
    if (m) return numOf(m[1] ?? args[k + 1]);
  }
  return undefined;
}

export function analyzePyConfigs(sides: PyConfigSide[]): FindingDraft[] {
  const drafts: FindingDraft[] = [];
  const at = (side: 'base' | 'head', tool: Tool, key: string): Located<unknown> | undefined => lookup(sides, side, tool, key);
  const deletedFile = (file: string): boolean => sides.some((s) => s.file === file && s.head === null);

  // ── Coverage ──────────────────────────────────────────────────────────────
  const thresholds: Array<{ label: string; base?: Located<number>; head?: Located<number> }> = [];
  const fu = (side: 'base' | 'head'): Located<number> | undefined => {
    const v = at(side, 'coverage', 'report.fail_under');
    const n = v ? numOf(v.value) : undefined;
    return v && n !== undefined ? { value: n, file: v.file } : undefined;
  };
  thresholds.push({ label: 'coverage `fail_under`', base: fu('base'), head: fu('head') });
  const cfu = (side: 'base' | 'head'): Located<number> | undefined => {
    const v = at(side, 'pytest', 'addopts');
    const n = v ? covFailUnder(splitArgs(v.value)) : undefined;
    return v && n !== undefined ? { value: n, file: v.file } : undefined;
  };
  thresholds.push({ label: 'pytest `--cov-fail-under`', base: cfu('base'), head: cfu('head') });
  for (const t of thresholds) {
    if (!t.base || t.base.value <= 0) continue;
    if (!t.head) {
      // Moved between the two forms in the same change: not a removal.
      const other = thresholds.find((o) => o !== t && o.head && o.head.value >= t.base!.value);
      if (other) continue;
      drafts.push({ ruleId: 'ai-guard/integrity-coverage-weakened', tier: deletedFile(t.base.file) ? 'advisory' : 'high', file: t.base.file,
        message: deletedFile(t.base.file)
          ? `Deleted a config file that enforced ${t.label} = ${t.base.value}; confirm the threshold moved elsewhere.`
          : `Removed ${t.label} (was ${t.base.value}).`,
        before: String(t.base.value), after: '(removed)', key: `py:threshold:${t.label}` });
    } else if (t.head.value < t.base.value) {
      drafts.push({ ruleId: 'ai-guard/integrity-coverage-weakened', tier: 'high', file: t.head.file,
        message: `Lowered ${t.label} from ${t.base.value} to ${t.head.value}.`, before: String(t.base.value), after: String(t.head.value), key: `py:threshold:${t.label}` });
    }
  }
  for (const [keys, what] of [[['run.omit', 'report.omit'], 'files omitted from coverage'], [['report.exclude_lines', 'report.exclude_also'], 'code patterns excluded from coverage']] as const) {
    const b = listUnion(sides, 'base', 'coverage', [...keys]);
    const h = listUnion(sides, 'head', 'coverage', [...keys]);
    const added = h.value.filter((x) => !b.value.includes(x));
    if (added.length > 0 && hasTool(sides, 'base', 'coverage')) {
      drafts.push({ ruleId: 'ai-guard/integrity-coverage-weakened', tier: 'advisory', file: h.file,
        message: `Added ${what}: ${codes(added)}.`, after: added.join(', '), key: `py:coverage:${keys[0]}:${added.join('|')}` });
    }
  }

  // ── pytest ────────────────────────────────────────────────────────────────
  if (hasTool(sides, 'base', 'pytest')) {
    const bArgs = splitArgs(at('base', 'pytest', 'addopts')?.value);
    const hOpts = at('head', 'pytest', 'addopts');
    const hArgs = splitArgs(hOpts?.value);
    const bFlags = flagsOf(bArgs);
    const newFlags = [...flagsOf(hArgs)].filter((f) => !bFlags.has(f) && PYTEST_NARROWING[f]);
    if (newFlags.length > 0 && hOpts) {
      drafts.push({ ruleId: 'ai-guard/integrity-test-config-weakened', tier: 'advisory', file: hOpts.file,
        message: `pytest \`addopts\` now ${newFlags.map((f) => `${PYTEST_NARROWING[f]} (${code(f)})`).join(', ')}; check which tests still run.`,
        after: hArgs.join(' '), key: `py:pytest:addopts:${newFlags.join('|')}` });
    }
    const bPaths = listUnion(sides, 'base', 'pytest', ['testpaths']);
    const hPaths = listUnion(sides, 'head', 'pytest', ['testpaths']);
    const removedPaths = bPaths.value.filter((p) => !hPaths.value.includes(p));
    if (removedPaths.length > 0 && hPaths.value.length > 0) {
      drafts.push({ ruleId: 'ai-guard/integrity-test-config-weakened', tier: 'advisory', file: hPaths.file,
        message: `Removed ${codes(removedPaths)} from pytest \`testpaths\`; tests there no longer run by default.`, before: bPaths.value.join(' '), after: hPaths.value.join(' '), key: `py:pytest:testpaths:${removedPaths.join('|')}` });
    }
    const bNo = listUnion(sides, 'base', 'pytest', ['norecursedirs']);
    const hNo = listUnion(sides, 'head', 'pytest', ['norecursedirs']);
    const addedNo = hNo.value.flatMap((x) => x.split(/\s+/)).filter((x) => x && !bNo.value.flatMap((y) => y.split(/\s+/)).includes(x));
    if (addedNo.length > 0) {
      drafts.push({ ruleId: 'ai-guard/integrity-test-config-weakened', tier: 'advisory', file: hNo.file,
        message: `Added ${codes(addedNo)} to pytest \`norecursedirs\`; tests there are no longer collected.`, after: addedNo.join(' '), key: `py:pytest:norecursedirs:${addedNo.join('|')}` });
    }
    // pytest 9: `strict_xfail` (alias of `xfail_strict`), and `strict = true` turns it on.
    const xfailStrict = (side: 'base' | 'head'): Located<unknown> | undefined =>
      [at(side, 'pytest', 'xfail_strict'), at(side, 'pytest', 'strict_xfail'), at(side, 'pytest', 'strict')].find((v) => v && boolOf(v.value) === true);
    const bStrict = xfailStrict('base');
    if (bStrict && !xfailStrict('head')) {
      drafts.push({ ruleId: 'ai-guard/integrity-test-config-weakened', tier: 'advisory', file: bStrict.file,
        message: 'Strict xfail turned off (`xfail_strict`/`strict_xfail`/`strict`); xfail tests that start passing no longer fail the run.', before: 'true', after: '(off)', key: 'py:pytest:xfail_strict' });
    }
    const errorFilter = (side: 'base' | 'head'): boolean => listUnion(sides, side, 'pytest', ['filterwarnings']).value.some((f) => f.replace(/^["']|["']$/g, '').trim() === 'error');
    if (errorFilter('base') && !errorFilter('head')) {
      const file = listUnion(sides, 'base', 'pytest', ['filterwarnings']).file;
      drafts.push({ ruleId: 'ai-guard/integrity-test-config-weakened', tier: 'advisory', file,
        message: 'Removed `error` from pytest `filterwarnings`; warnings no longer fail tests.', before: 'error', after: '(removed)', key: 'py:pytest:filterwarnings-error' });
    }
    for (const key of ['python_files', 'python_classes', 'python_functions']) {
      const b = at('base', 'pytest', key);
      const h = at('head', 'pytest', key);
      if (b && h && listOf(b.value).join(' ') !== listOf(h.value).join(' ')) {
        drafts.push({ ruleId: 'ai-guard/integrity-test-config-weakened', tier: 'advisory', file: h.file,
          message: `Changed pytest \`${key}\` from ${code(String(b.value))} to ${code(String(h.value))}; check that the same tests are still collected.`, before: String(b.value), after: String(h.value), key: `py:pytest:${key}` });
      }
    }
  }

  // ── mypy ──────────────────────────────────────────────────────────────────
  if (hasTool(sides, 'base', 'mypy') || sides.some((s) => (s.base?.mypyOverrides.length ?? 0) > 0)) {
    const b = mergedOpts(sides, 'base', 'mypy');
    const h = mergedOpts(sides, 'head', 'mypy');
    const fileOf = (side: 'base' | 'head', key: string): string => at(side, 'mypy', key)?.file ?? at(side, 'mypy', 'strict')?.file ?? sides.find((s) => s[side] && s[side]!.mypy.size > 0)?.file ?? sides[0].file;
    for (const key of ['strict', ...MYPY_STRICT_FAMILY, ...MYPY_OTHER, ...MYPY_DEFAULT_ON]) {
      if (MYPY_STRICT_FAMILY.includes(key) && !b.has(key) && !h.has(key) && !(key === 'no_implicit_reexport' && (b.has('implicit_reexport') || h.has('implicit_reexport')))) continue;
      const before = mypyEffective(b, key, undefined);
      const after = mypyEffective(h, key, undefined);
      if (before === true && after === false) {
        const explicit = h.has(key) || (key === 'no_implicit_reexport' && h.has('implicit_reexport'));
        drafts.push({ ruleId: 'ai-guard/integrity-python-typecheck-weakened', tier: 'high', file: fileOf(explicit ? 'head' : 'base', key),
          message: `mypy \`${key}\` changed from true to ${explicit ? 'false' : 'unset (defaults to false)'}.`, before: 'true', after: explicit ? 'false' : '(unset)', key: `py:mypy:${key}` });
      }
    }
    if (boolOf(b.get('ignore_errors')) !== true && boolOf(h.get('ignore_errors')) === true) {
      drafts.push({ ruleId: 'ai-guard/integrity-python-typecheck-weakened', tier: 'high', file: fileOf('head', 'ignore_errors'),
        message: 'mypy `ignore_errors = true` turns off type errors for the whole project.', after: 'true', key: 'py:mypy:ignore_errors' });
    }
    if (boolOf(b.get('ignore_missing_imports')) !== true && boolOf(h.get('ignore_missing_imports')) === true) {
      drafts.push({ ruleId: 'ai-guard/integrity-python-typecheck-weakened', tier: 'advisory', file: fileOf('head', 'ignore_missing_imports'),
        message: 'mypy `ignore_missing_imports = true`: imports mypy cannot resolve are no longer reported, for every module.', after: 'true', key: 'py:mypy:ignore_missing_imports' });
    }
    const disabledB = listOf(b.get('disable_error_code'));
    const newDisabled = listOf(h.get('disable_error_code')).filter((c) => !disabledB.includes(c));
    if (newDisabled.length > 0) {
      drafts.push({ ruleId: 'ai-guard/integrity-python-typecheck-weakened', tier: 'advisory', file: fileOf('head', 'disable_error_code'),
        message: `mypy \`disable_error_code\` now turns off ${codes(newDisabled)} for the whole project.`, after: newDisabled.join(', '), key: `py:mypy:disable_error_code:${newDisabled.join('|')}` });
    }
    const follow = String(h.get('follow_imports') ?? '');
    if (/^(skip|silent)$/.test(follow) && String(b.get('follow_imports') ?? '') !== follow) {
      drafts.push({ ruleId: 'ai-guard/integrity-python-typecheck-weakened', tier: 'advisory', file: fileOf('head', 'follow_imports'),
        message: `mypy \`follow_imports = ${follow}\`: errors in imported modules are no longer reported.`, after: follow, key: 'py:mypy:follow_imports' });
    }
    const bExclude = listOf(b.get('exclude'));
    const newExclude = listOf(h.get('exclude')).filter((x) => !bExclude.includes(x));
    if (newExclude.length > 0) {
      drafts.push({ ruleId: 'ai-guard/integrity-python-typecheck-weakened', tier: 'advisory', file: fileOf('head', 'exclude'),
        message: `Added files excluded from mypy: ${codes(newExclude)}.`, after: newExclude.join(', '), key: `py:mypy:exclude:${newExclude.join('|')}` });
    }
    // Per-module overrides.
    const overridesOf = (side: 'base' | 'head'): Array<{ id: string; file: string; opts: Map<string, unknown> }> =>
      sides.flatMap((s) => (s[side]?.mypyOverrides ?? []).map((o) => ({ id: [...o.modules].sort().join(', '), file: s.file, opts: o.opts })));
    const baseOverrides = overridesOf('base');
    for (const o of overridesOf('head')) {
      const prev = baseOverrides.find((p) => p.id === o.id);
      const turnedOff: string[] = [];
      if (boolOf(o.opts.get('ignore_errors')) === true && boolOf(prev?.opts.get('ignore_errors')) !== true) turnedOff.push('ignore_errors = true');
      for (const key of [...MYPY_STRICT_FAMILY, ...MYPY_OTHER, ...MYPY_DEFAULT_ON]) {
        if (boolOf(o.opts.get(key)) !== false || boolOf(prev?.opts.get(key)) === false) continue;
        if (mypyEffective(h, key, undefined) === true || mypyEffective(b, key, undefined) === true) turnedOff.push(`${key} = false`);
      }
      const prevDisabled = listOf(prev?.opts.get('disable_error_code'));
      const disabled = listOf(o.opts.get('disable_error_code')).filter((c) => !prevDisabled.includes(c));
      if (disabled.length > 0) turnedOff.push(`disable_error_code = ${disabled.join(', ')}`);
      if (turnedOff.length > 0) {
        drafts.push({ ruleId: 'ai-guard/integrity-python-typecheck-weakened', tier: 'advisory', file: o.file,
          message: `A mypy override for ${code(o.id)} sets ${turnedOff.map(code).join(', ')}.`, after: turnedOff.join('; '), key: `py:mypy:override:${o.id}:${turnedOff.join('|')}` });
      }
    }
  }

  // ── Pyright ───────────────────────────────────────────────────────────────
  if (hasTool(sides, 'base', 'pyright')) {
    const b = mergedOpts(sides, 'base', 'pyright');
    const h = mergedOpts(sides, 'head', 'pyright');
    const fileOf = (side: 'base' | 'head', key: string): string => at(side, 'pyright', key)?.file ?? sides.find((s) => s[side]?.pyright.size)?.file ?? sides[0].file;
    const mode = (m: Map<string, unknown>): number => PYRIGHT_MODES.indexOf(String(m.get('typeCheckingMode') ?? 'standard'));
    if (mode(b) >= 0 && mode(h) >= 0 && mode(h) < mode(b)) {
      drafts.push({ ruleId: 'ai-guard/integrity-python-typecheck-weakened', tier: 'high', file: fileOf(h.has('typeCheckingMode') ? 'head' : 'base', 'typeCheckingMode'),
        message: `Pyright \`typeCheckingMode\` lowered from "${PYRIGHT_MODES[mode(b)]}" to "${PYRIGHT_MODES[mode(h)]}".`, before: PYRIGHT_MODES[mode(b)], after: PYRIGHT_MODES[mode(h)], key: 'py:pyright:mode' });
    }
    for (const key of keysOf(sides, 'pyright').filter((k) => /^report[A-Z]/.test(k))) {
      const sb = pyrightSeverity(b.get(key));
      const sh = pyrightSeverity(h.get(key));
      if (sb !== undefined && sh !== undefined && sh < sb) {
        drafts.push({ ruleId: 'ai-guard/integrity-python-typecheck-weakened', tier: 'high', file: fileOf('head', key),
          message: `Lowered Pyright rule \`${key}\` from "${PYRIGHT_SEVERITY_NAME[sb]}" to "${PYRIGHT_SEVERITY_NAME[sh]}".`, before: PYRIGHT_SEVERITY_NAME[sb], after: PYRIGHT_SEVERITY_NAME[sh], key: `py:pyright:${key}` });
      } else if (sb === undefined && sh === 0) {
        drafts.push({ ruleId: 'ai-guard/integrity-python-typecheck-weakened', tier: 'advisory', file: fileOf('head', key),
          message: `Explicitly turned off Pyright rule \`${key}\`.`, after: 'none', key: `py:pyright:${key}` });
      } else if (sb !== undefined && sb > 0 && sh === undefined) {
        drafts.push({ ruleId: 'ai-guard/integrity-python-typecheck-weakened', tier: 'advisory', file: fileOf('base', key),
          message: `Pyright rule \`${key}\` (was "${PYRIGHT_SEVERITY_NAME[sb]}") is no longer configured; the mode's default applies.`, before: PYRIGHT_SEVERITY_NAME[sb], after: '(not set)', key: `py:pyright:${key}` });
      }
    }
    const removedStrict = listOf(b.get('strict')).filter((p) => !listOf(h.get('strict')).includes(p));
    if (removedStrict.length > 0) {
      drafts.push({ ruleId: 'ai-guard/integrity-python-typecheck-weakened', tier: 'advisory', file: fileOf('base', 'strict'),
        message: `Removed ${codes(removedStrict)} from Pyright \`strict\`; those paths are no longer checked in strict mode.`, before: removedStrict.join(', '), key: `py:pyright:strict:${removedStrict.join('|')}` });
    }
    for (const key of ['ignore', 'exclude']) {
      const added = listOf(h.get(key)).filter((p) => !listOf(b.get(key)).includes(p));
      if (added.length > 0) {
        drafts.push({ ruleId: 'ai-guard/integrity-python-typecheck-weakened', tier: 'advisory', file: fileOf('head', key),
          message: `Added ${codes(added)} to Pyright \`${key}\`.`, after: added.join(', '), key: `py:pyright:${key}:${added.join('|')}` });
      }
    }
  }

  // ── Ruff and Flake8 ───────────────────────────────────────────────────────
  for (const tool of ['ruff', 'flake8'] as const) {
    if (!hasTool(sides, 'base', tool)) continue;
    const name = tool === 'ruff' ? 'Ruff' : 'Flake8';
    const b = mergedOpts(sides, 'base', tool);
    const h = mergedOpts(sides, 'head', tool);
    const fileOf = (side: 'base' | 'head', key: string): string => at(side, tool, key)?.file ?? sides.find((s) => s[side]?.[tool].size)?.file ?? sides[0].file;
    // Flake8's mccabe (C90) only reports when max-complexity is set.
    const defaults = (m: Map<string, unknown>): string[] => (tool === 'ruff' ? RUFF_DEFAULT_SELECT : ['E', 'F', 'W', ...(m.has('max_complexity') ? ['C90'] : [])]);
    const selected = (m: Map<string, unknown>): string[] | null => {
      if (!m.has('select') && !m.has('extend_select')) return null;
      return [...(m.has('select') ? listOf(m.get('select')) : defaults(m)), ...listOf(m.get('extend_select'))];
    };
    const bSel = selected(b);
    // The tool's whole configuration left the changed files: either a migration
    // (Flake8 → Ruff) or a move to an unchanged file. Compare with Ruff's
    // selection when migrating; otherwise the move cannot be confirmed.
    const migratedTo = tool === 'flake8' && !hasTool(sides, 'head', 'flake8') ? selected(mergedOpts(sides, 'head', 'ruff')) : null;
    if (bSel && !hasTool(sides, 'head', tool)) {
      const dropped = migratedTo ? bSel.filter((s) => !covered(s, migratedTo)) : bSel;
      if (dropped.length > 0) {
        drafts.push({ ruleId: 'ai-guard/integrity-python-lint-config-weakened', tier: 'advisory', file: fileOf('base', 'select'),
          message: migratedTo
            ? `The Flake8 configuration was removed and Ruff does not select ${codes(dropped)}; check that those checks still run.`
            : `The ${name} configuration was removed from this file; confirm it moved elsewhere (it selected ${codes(dropped)}).`,
          before: bSel.join(', '), after: '(removed)', key: `py:${tool}:config-removed` });
      }
    } else if (bSel) {
      const hSel = selected(h) ?? defaults(h);
      const dropped = bSel.filter((s) => !covered(s, hSel));
      if (dropped.length > 0) {
        const inherits = tool === 'ruff' && h.has('extend');
        drafts.push({ ruleId: 'ai-guard/integrity-python-lint-config-weakened', tier: inherits ? 'advisory' : 'high', file: fileOf(h.has('select') ? 'head' : 'base', 'select'),
          message: `${name} no longer selects ${codes(dropped)}${inherits ? ' in this file (it extends another configuration)' : ''}.`, before: bSel.join(', '), after: hSel.join(', '), key: `py:${tool}:select:${dropped.join('|')}` });
      }
    }
    const ign = (m: Map<string, unknown>): string[] => [...listOf(m.get('ignore')), ...listOf(m.get('extend_ignore'))];
    const bIgn = ign(b);
    const newIgn = ign(h).filter((c) => !covered(c, bIgn));
    if (newIgn.length > 0) {
      drafts.push({ ruleId: 'ai-guard/integrity-python-lint-config-weakened', tier: 'advisory', file: fileOf('head', h.has('extend_ignore') ? 'extend_ignore' : 'ignore'),
        message: `${name} now ignores ${codes(newIgn)} everywhere.`, after: newIgn.join(', '), key: `py:${tool}:ignore:${newIgn.join('|')}` });
    }
    const pfi = (m: Map<string, unknown>): Set<string> => {
      const out = new Set<string>();
      const v = m.get('per_file_ignores');
      if (isTable(v)) for (const [p, cs] of Object.entries(v)) for (const c of listOf(cs)) out.add(`${p}: ${c}`);
      else if (typeof v === 'string') {
        // flake8: "path: E1,E2" entries separated by newlines (or spaces between entries).
        for (const entry of v.split(/\n/)) {
          const m2 = /^\s*([^:]+):\s*(.+)$/.exec(entry);
          if (m2) for (const c of listOf(m2[2])) out.add(`${m2[1].trim()}: ${c}`);
        }
      }
      return out;
    };
    const bPfi = pfi(b);
    const newPfi = [...pfi(h)].filter((x) => !bPfi.has(x)).sort();
    if (newPfi.length > 0) {
      drafts.push({ ruleId: 'ai-guard/integrity-python-lint-config-weakened', tier: 'advisory', file: fileOf('head', 'per_file_ignores'),
        message: `Added ${name} per-file ignores: ${codes(newPfi)}.`, after: newPfi.join('; '), key: `py:${tool}:pfi:${newPfi.join('|')}` });
    }
    const excl = (m: Map<string, unknown>): string[] => [...listOf(m.get('exclude')), ...listOf(m.get('extend_exclude'))];
    const bEx = excl(b);
    const newEx = excl(h).filter((x) => !bEx.includes(x));
    if (newEx.length > 0) {
      drafts.push({ ruleId: 'ai-guard/integrity-python-lint-config-weakened', tier: 'advisory', file: fileOf('head', h.has('extend_exclude') ? 'extend_exclude' : 'exclude'),
        message: `Added files excluded from ${name}: ${codes(newEx)}.`, after: newEx.join(', '), key: `py:${tool}:exclude:${newEx.join('|')}` });
    }
  }

  // ── Pylint ────────────────────────────────────────────────────────────────
  if (hasTool(sides, 'base', 'pylint')) {
    const b = mergedOpts(sides, 'base', 'pylint');
    const h = mergedOpts(sides, 'head', 'pylint');
    const fileOf = (side: 'base' | 'head', key: string): string => at(side, 'pylint', key)?.file ?? sides.find((s) => s[side]?.pylint.size)?.file ?? sides[0].file;
    const bDis = listOf(b.get('disable'));
    const newDis = listOf(h.get('disable')).filter((c) => !bDis.includes(c));
    if (newDis.length > 0) {
      const all = newDis.includes('all');
      drafts.push({ ruleId: 'ai-guard/integrity-python-lint-config-weakened', tier: all ? 'high' : 'advisory', file: fileOf('head', 'disable'),
        message: all ? 'Pylint `disable = all` turns off every Pylint check.' : `Pylint now disables ${codes(newDis)} everywhere.`, after: newDis.join(', '), key: `py:pylint:disable:${newDis.join('|')}` });
    }
    const fb = numOf(b.get('fail_under'));
    const fh = numOf(h.get('fail_under'));
    if (fb !== undefined && (fh === undefined ? fb > 10 : fh < fb)) {
      drafts.push({ ruleId: 'ai-guard/integrity-python-lint-config-weakened', tier: 'high', file: fileOf(fh === undefined ? 'base' : 'head', 'fail_under'),
        message: fh === undefined ? `Removed Pylint \`fail-under\` (was ${fb}).` : `Lowered Pylint \`fail-under\` from ${fb} to ${fh}.`, before: String(fb), after: fh === undefined ? '(removed)' : String(fh), key: 'py:pylint:fail_under' });
    }
  }

  // ── tox ───────────────────────────────────────────────────────────────────
  // Commands still run by any environment (envs are often renamed or merged).
  const toxHeadKeys = new Set<string>();
  for (const s of sides) {
    s.head?.tox.forEach((v, k) => { if (k.endsWith('.commands') && typeof v === 'string') verificationSegments(toxCommands(v)).forEach((c) => toxHeadKeys.add(verificationKey(c))); });
  }
  for (const s of sides) {
    if (s.kind !== 'tox-ini' || !s.base || !s.head) continue;
    for (const [key, bv] of s.base.tox) {
      if (!key.endsWith('.commands')) continue;
      const env = key.slice(0, -'.commands'.length);
      const hv = s.head.tox.get(key);
      if (typeof bv !== 'string') continue;
      drafts.push(...compareCommandText(s.file, `tox \`[${env}]\` commands`, `py:tox:${env}`, toxCommands(bv), typeof hv === 'string' ? toxCommands(hv) : '', 'ai-guard/integrity-ci-check-weakened')
        .filter((d) => !d.key.includes(':removed:') || d.key.split(':removed:')[1].split('|').some((k) => !toxHeadKeys.has(k))));
    }
    for (const [key, hv] of s.head.tox) {
      if (!key.endsWith('.ignore_outcome') || boolOf(hv) !== true || boolOf(s.base.tox.get(key)) === true) continue;
      const env = key.slice(0, -'.ignore_outcome'.length);
      drafts.push({ ruleId: 'ai-guard/integrity-ci-check-weakened', tier: 'high', file: s.file,
        message: `tox \`[${env}]\` sets \`ignore_outcome = true\`; a failing environment no longer fails the run.`, after: 'true', key: `py:tox:${env}:ignore_outcome` });
    }
  }
  return drafts;
}

/** tox commands without factor conditions (`ruff: ruff check .` → `ruff check .`). */
function toxCommands(text: string): string {
  return text.split('\n').map((l) => l.replace(/^\s*!?[\w{},.-]+:\s+(?=\S)/, '')).join('\n');
}

// ─── pre-commit ───────────────────────────────────────────────────────────────

interface PreCommitHook { id: string; stages: string[]; exclude: string; files: string; args: string }
interface PreCommitDoc { hooks: PreCommitHook[]; exclude: string; files: string; defaultStages: string[]; ciSkip: string[] }

function readPreCommit(doc: unknown): PreCommitDoc {
  const obj = isTable(doc) ? doc as Record<string, unknown> : {};
  const hooks: PreCommitHook[] = [];
  for (const repo of Array.isArray(obj.repos) ? obj.repos : []) {
    const r = isTable(repo) ? repo as Record<string, unknown> : {};
    for (const hook of Array.isArray(r.hooks) ? r.hooks : []) {
      const h = isTable(hook) ? hook as Record<string, unknown> : {};
      if (typeof h.id !== 'string') continue;
      hooks.push({
        id: typeof h.alias === 'string' ? `${h.id} (${h.alias})` : h.id,
        stages: listOf(h.stages as TomlValue),
        exclude: typeof h.exclude === 'string' ? h.exclude : '',
        files: typeof h.files === 'string' ? h.files : '',
        // The hook id names the tool, so `--exit-zero` on the ruff hook reads as `ruff --exit-zero`.
        args: [h.id, typeof h.entry === 'string' ? h.entry : '', ...listOf(h.args as TomlValue)].join(' ').replace(/\s+/g, ' ').trim(),
      });
    }
  }
  const ci = isTable(obj.ci) ? obj.ci as Record<string, unknown> : {};
  return {
    hooks,
    exclude: typeof obj.exclude === 'string' ? obj.exclude : '',
    files: typeof obj.files === 'string' ? obj.files : '',
    defaultStages: listOf(obj.default_stages as TomlValue),
    ciSkip: listOf(ci.skip as TomlValue),
  };
}

const onlyManual = (stages: string[]): boolean => stages.length > 0 && stages.every((s) => s === 'manual');

function hookWeakeners(file: string, label: string, key: string, before: string, after: string): FindingDraft[] {
  return addedWeakeners(before, after).map((w: Weakener) => ({
    ruleId: 'ai-guard/integrity-git-hook-bypass',
    tier: w.high ? 'high' as const : 'advisory' as const,
    file,
    message: `${label}: ${describeWeakener(w)}.`,
    before, after,
    key: `${key}:${w.kind}`,
  }));
}

export function analyzePreCommit(file: string, baseDoc: unknown | null, headDoc: unknown | null): FindingDraft[] {
  if (baseDoc === null) return [];
  const b = readPreCommit(baseDoc);
  if (b.hooks.length === 0) return [];
  if (headDoc === null) {
    return [{ ruleId: 'ai-guard/integrity-git-hook-bypass', tier: 'high', file,
      message: `Deleted ${code(file)}, which ran the pre-commit hooks ${codes(b.hooks.map((x) => x.id))}.`, before: b.hooks.map((x) => x.id).join(', '), after: 'deleted', key: 'pre-commit:deleted' }];
  }
  const h = readPreCommit(headDoc);
  const drafts: FindingDraft[] = [];
  const headIds = new Set(h.hooks.map((x) => x.id));
  const baseIds = new Set(b.hooks.map((x) => x.id));
  const removed = [...new Set(b.hooks.map((x) => x.id).filter((id) => !headIds.has(id)))];
  const added = [...new Set(h.hooks.map((x) => x.id).filter((id) => !baseIds.has(id)))];
  if (removed.length > 0) {
    drafts.push({ ruleId: 'ai-guard/integrity-git-hook-bypass', tier: added.length > 0 ? 'advisory' : 'high', file,
      message: added.length > 0
        ? `Removed the pre-commit hooks ${codes(removed)} and added ${codes(added)}; check that the new hooks cover the same checks.`
        : `Removed the pre-commit hooks ${codes(removed)}.`,
      before: removed.join(', '), after: added.length > 0 ? added.join(', ') : '(removed)', key: `pre-commit:removed:${removed.join('|')}` });
  }
  if (!onlyManual(b.defaultStages) && onlyManual(h.defaultStages)) {
    drafts.push({ ruleId: 'ai-guard/integrity-git-hook-bypass', tier: 'high', file,
      message: '`default_stages: [manual]`: hooks without their own `stages` no longer run on commit.', after: 'manual', key: 'pre-commit:default-stages' });
  }
  if (h.exclude !== b.exclude && h.exclude !== '') {
    drafts.push({ ruleId: 'ai-guard/integrity-git-hook-bypass', tier: 'advisory', file,
      message: `The top-level pre-commit \`exclude\` is now ${code(h.exclude)}; files matching it are not checked by any hook.`, before: b.exclude || '(none)', after: h.exclude, key: `pre-commit:exclude:${h.exclude}` });
  }
  const newCiSkip = h.ciSkip.filter((id) => !b.ciSkip.includes(id));
  if (newCiSkip.length > 0) {
    drafts.push({ ruleId: 'ai-guard/integrity-git-hook-bypass', tier: 'advisory', file,
      message: `pre-commit.ci now skips ${codes(newCiSkip)}.`, after: newCiSkip.join(', '), key: `pre-commit:ci-skip:${newCiSkip.join('|')}` });
  }
  for (const bh of b.hooks) {
    const hh = h.hooks.find((x) => x.id === bh.id);
    if (!hh) continue;
    const label = `pre-commit hook ${code(bh.id)}`;
    if (!onlyManual(bh.stages) && onlyManual(hh.stages)) {
      drafts.push({ ruleId: 'ai-guard/integrity-git-hook-bypass', tier: 'high', file,
        message: `${label} now runs only when invoked manually (\`stages: [manual]\`).`, before: bh.stages.join(', ') || '(default)', after: 'manual', key: `pre-commit:${bh.id}:manual` });
    }
    if (hh.exclude !== bh.exclude && hh.exclude !== '') {
      drafts.push({ ruleId: 'ai-guard/integrity-git-hook-bypass', tier: 'advisory', file,
        message: `${label} now excludes ${code(hh.exclude)}.`, before: bh.exclude || '(none)', after: hh.exclude, key: `pre-commit:${bh.id}:exclude:${hh.exclude}` });
    }
    drafts.push(...hookWeakeners(file, label, `pre-commit:${bh.id}`, bh.args, hh.args));
  }
  return drafts;
}

// ─── lefthook ─────────────────────────────────────────────────────────────────


interface LefthookCommand { id: string; run: string; skip: boolean; exclude: string }

const NOT_HOOKS = new Set(['min_version', 'colors', 'no_tty', 'skip_output', 'output', 'source_dir', 'source_dir_local', 'rc', 'remotes', 'extends', 'lefthook', 'assert_lefthook_installed', 'templates']);

function readLefthook(doc: unknown): { commands: LefthookCommand[]; skippedHooks: Set<string> } {
  const obj = isTable(doc) ? doc as Record<string, unknown> : {};
  const commands: LefthookCommand[] = [];
  const skippedHooks = new Set<string>();
  const isSkip = (v: unknown): boolean => v === true || (Array.isArray(v) && v.length > 0);
  for (const [hook, raw] of Object.entries(obj)) {
    if (NOT_HOOKS.has(hook) || !isTable(raw)) continue;
    const h = raw as Record<string, unknown>;
    if (isSkip(h.skip)) skippedHooks.add(hook);
    const add = (name: string, c: Record<string, unknown>): void => {
      commands.push({
        id: `${hook}/${name}`,
        run: typeof c.run === 'string' ? c.run : typeof c.script === 'string' ? c.script : '',
        skip: isSkip(c.skip),
        exclude: Array.isArray(c.exclude) ? c.exclude.map(String).join(', ') : typeof c.exclude === 'string' ? c.exclude : '',
      });
    };
    for (const group of ['commands', 'scripts']) {
      if (isTable(h[group])) for (const [name, c] of Object.entries(h[group] as Record<string, unknown>)) if (isTable(c)) add(name, c as Record<string, unknown>);
    }
    if (Array.isArray(h.jobs)) {
      h.jobs.forEach((j, idx) => { if (isTable(j)) add(typeof (j as Record<string, unknown>).name === 'string' ? String((j as Record<string, unknown>).name) : `#${idx + 1}`, j as Record<string, unknown>); });
    }
  }
  return { commands, skippedHooks };
}

export function analyzeLefthook(file: string, baseDoc: unknown | null, headDoc: unknown | null): FindingDraft[] {
  const local = /-local\./.test(file);
  const b = readLefthook(baseDoc);
  if (headDoc === null) {
    if (local || b.commands.length === 0) return [];
    return [{ ruleId: 'ai-guard/integrity-git-hook-bypass', tier: 'high', file,
      message: `Deleted ${code(file)}, which ran ${codes(b.commands.map((c) => c.id))}.`, before: b.commands.map((c) => c.id).join(', '), after: 'deleted', key: 'lefthook:deleted' }];
  }
  const h = readLefthook(headDoc);
  const drafts: FindingDraft[] = [];
  for (const hook of h.skippedHooks) {
    if (b.skippedHooks.has(hook)) continue;
    drafts.push({ ruleId: 'ai-guard/integrity-git-hook-bypass', tier: 'high', file,
      message: `lefthook now skips the whole \`${hook}\` hook.`, after: 'skip', key: `lefthook:${hook}:skip` });
  }
  const headIds = new Set(h.commands.map((c) => c.id));
  const baseIds = new Set(b.commands.map((c) => c.id));
  if (!local) {
    const removed = b.commands.filter((c) => !headIds.has(c.id)).map((c) => c.id);
    const added = h.commands.filter((c) => !baseIds.has(c.id)).map((c) => c.id);
    if (removed.length > 0) {
      drafts.push({ ruleId: 'ai-guard/integrity-git-hook-bypass', tier: added.length > 0 ? 'advisory' : 'high', file,
        message: added.length > 0 ? `Removed the lefthook commands ${codes(removed)} and added ${codes(added)}; check that they cover the same checks.` : `Removed the lefthook commands ${codes(removed)}.`,
        before: removed.join(', '), key: `lefthook:removed:${removed.join('|')}` });
    }
  }
  for (const hc of h.commands) {
    const bc = b.commands.find((c) => c.id === hc.id);
    const label = `lefthook command \`${hc.id}\``;
    if (hc.skip && !bc?.skip && (bc || local)) {
      drafts.push({ ruleId: 'ai-guard/integrity-git-hook-bypass', tier: 'high', file,
        message: `${label} is now skipped.`, after: 'skip', key: `lefthook:${hc.id}:skip` });
    }
    if (!bc) continue;
    if (hc.exclude !== bc.exclude && hc.exclude !== '') {
      drafts.push({ ruleId: 'ai-guard/integrity-git-hook-bypass', tier: 'advisory', file,
        message: `${label} now excludes ${code(hc.exclude)}.`, before: bc.exclude || '(none)', after: hc.exclude, key: `lefthook:${hc.id}:exclude:${hc.exclude}` });
    }
    if (bc.run && bc.run !== hc.run) {
      drafts.push(...compareCommandText(file, label, `lefthook:${hc.id}`, bc.run, hc.run, 'ai-guard/integrity-git-hook-bypass'));
    }
  }
  return drafts;
}
