/**
 * Integrity engine (JavaScript, TypeScript, Python) — one deterministic analysis shared by the CLI
 * (`ai-guard integrity`, `ai-guard changed --integrity`), the GitHub Action,
 * the Claude Code hooks and the MCP server.
 *
 * It compares a base revision with the working tree (or the index) and only
 * reports weakenings introduced by the change; conditions that already exist
 * at the base are never reported. No network access and no model calls.
 */

import path from 'path';
import { canonicalPath } from '../../../src/utils/canonical-path.js';
import { analyzeJs, isTestPath, JS_TS_EXTENSIONS, parseAstOrError, type JsFacts } from './js-facts.js';
import { analyzeSuppressions, analyzeTests, type JsFilePair } from './analyze-js.js';
import {
  analyzeAcceptances,
  analyzeCoverageAndTestConfig,
  analyzeEslintConfig,
  analyzeHuskyHook,
  analyzeIgnoreFile,
  analyzeOxlintConfig,
  analyzePackageJson,
  analyzeSnapshot,
  analyzeTsconfig,
  analyzeWorkflow,
  classifyConfig,
  packageJsonSection,
  workflowVerificationCommands,
  type ConfigKind,
} from './analyze-config.js';
import { entriesFromAst, entriesFromValue, parseJsonc, parseYaml, type PathEntry } from './config-values.js';
import { analyzePython, isPythonPath, pythonRole } from './py-facts.js';
import {
  analyzePyHarness,
  analyzePyModuleSkip,
  analyzePySpecialCases,
  analyzePySuppressions,
  toTestPair,
  type PyFilePair,
} from './analyze-py.js';
import { analyzeLefthook, analyzePreCommit, analyzePyConfigs, readPySettings, type PyConfigSide } from './analyze-py-config.js';
import { classifyPyConfig, parseToml } from './py-config-parse.js';
import {
  IntegrityGitError,
  addedLinesForAll,
  listChanges,
  readBlobs,
  readHeadFile,
  resolveBase,
  type ChangedEntry,
  type ResolvedBase,
} from './git.js';
import {
  ACCEPTANCE_RULE,
  compareFindings,
  finalizeFinding,
  type FindingDraft,
  type IntegrityError,
  type IntegrityFinding,
  type IntegrityReport,
} from './types.js';

export interface AnalyzeOptions {
  /** Integrity rule IDs the project turned off (`integrity.off` in the baseline file). */
  offRules?: string[];
  cwd: string;
  /** Base ref; omit for HEAD (uncommitted changes, plus untracked files). */
  base?: string;
  /** Compare with merge-base(HEAD, base) — PR semantics. */
  mergeBase?: boolean;
  /** Try `origin/<base>` before `<base>` (CLI behaviour, matches `changed`). */
  preferRemote?: boolean;
  /** Compare the index instead of the working tree. */
  staged?: boolean;
  /**
   * Restrict analysis to these paths (absolute or repo-relative). Test-count
   * reductions are advisory in this mode because moves to other files cannot
   * be seen.
   */
  paths?: string[];
  /**
   * Only analyze changes under this directory (absolute). Unlike `paths`, the
   * analysis stays change-wide within the directory (MCP workspace isolation).
   */
  scope?: string;
  /** Fingerprints accepted explicitly in the baseline file. */
  acceptedFingerprints?: Iterable<string>;
  /** Use the packaged TypeScript parser only (MCP isolation). */
  isolated?: boolean;
  /** Maximum number of relevant files to analyze. */
  maxFiles?: number;
}

export const DEFAULT_MAX_FILES = 1000;

/** Text every suppression directive or `any` cast contains (see analyzeSuppressions). */
const SUPPRESSION_TEXT = /(?:es|ox)lint-(?:disable|enable)|\/\*\s*eslint\s|@ts-(?:ignore|expect-error|nocheck|check)|\bas\s+any\b|<any>/;

interface Loaded {
  entry: ChangedEntry;
  kinds: { js: boolean; py: boolean; config: ConfigKind | null };
  baseText: string | null;
  headText: string | null;
}

function normalizeEol(text: string | null): string | null {
  return text === null ? null : text.replace(/\r\n/g, '\n');
}

function toRepoRelative(p: string, base: ResolvedBase, cwd: string): string {
  // Both sides canonical: a cwd spelled with Windows short names must still be inside the repository.
  const abs = canonicalPath(path.isAbsolute(p) ? p : path.resolve(cwd, p));
  return path.relative(canonicalPath(base.repoRoot), abs).split(path.sep).join('/');
}

export function analyzeIntegrity(options: AnalyzeOptions): Promise<IntegrityReport> {
  try {
    const base = resolveBase({
      cwd: options.cwd,
      base: options.base,
      mergeBase: options.mergeBase,
      preferRemote: options.preferRemote,
      staged: options.staged,
    });
    return analyzeWithBase(base, options);
  } catch (err) {
    // Base resolution errors surface as rejections, like analysis errors.
    return Promise.reject(err);
  }
}

export async function analyzeWithBase(base: ResolvedBase, options: AnalyzeOptions): Promise<IntegrityReport> {
  const errors: IntegrityError[] = [];
  const changeWide = !options.paths;
  const wantedPaths = options.paths ? [...new Set(options.paths.map((p) => toRepoRelative(p, base, options.cwd)))] : undefined;
  let entries = listChanges(base, wantedPaths);
  if (options.scope) {
    const prefix = toRepoRelative(options.scope, base, options.cwd);
    if (prefix.startsWith('..')) throw new IntegrityGitError('INVALID_SCOPE', 'Scope is outside the repository');
    if (prefix !== '') entries = entries.filter((e) => e.path === prefix || e.path.startsWith(prefix + '/'));
  }
  if (wantedPaths) {
    const wanted = new Set(wantedPaths);
    entries = entries.filter((e) => wanted.has(e.path) || (e.oldPath !== undefined && wanted.has(e.oldPath)));
  }

  const relevant = entries
    .map((entry) => ({
      entry,
      kinds: {
        js: JS_TS_EXTENSIONS.has(path.posix.extname(entry.path).toLowerCase()) && !entry.path.split('/').includes('node_modules'),
        py: isPythonPath(entry.path),
        config: classifyConfig(entry.path) ?? (entry.oldPath ? classifyConfig(entry.oldPath) : null),
      },
    }))
    .filter((x) => x.kinds.js || x.kinds.py || x.kinds.config !== null);

  const maxFiles = options.maxFiles ?? DEFAULT_MAX_FILES;
  if (relevant.length > maxFiles) {
    errors.push({ code: 'RESOURCE_LIMIT', message: `Analyzed the first ${maxFiles} of ${relevant.length} relevant changed files` });
  }

  const selected = relevant.slice(0, maxFiles);
  // Base contents (and index contents for --staged) in two Git processes total.
  const basePathOf = (e: ChangedEntry): string | null => (e.status === 'A' ? null : (e.oldPath ?? e.path));
  const blobSpecs: string[] = [];
  for (const r of selected) {
    const bp = basePathOf(r.entry);
    if (bp && base.commit !== null) blobSpecs.push(`${base.commit}:${bp}`);
    if (base.head === 'index' && r.entry.status !== 'D') blobSpecs.push(`:${r.entry.path}`);
  }
  const blobs = blobSpecs.length > 0 ? readBlobs(base.repoRoot, blobSpecs) : new Map();
  const blobText = (spec: string): string | null => {
    const b = blobs.get(spec);
    if (!b || 'missing' in b) return null;
    if ('error' in b) throw b.error;
    return b.content;
  };
  const addedByPath = addedLinesForAll(base, selected.map((r) => r.entry));

  const loaded: Loaded[] = [];
  for (const r of selected) {
    const basePath = basePathOf(r.entry);
    try {
      const baseText = basePath && base.commit !== null ? normalizeEol(blobText(`${base.commit}:${basePath}`)) : null;
      const headText = r.entry.status === 'D' ? null
        : base.head === 'index' ? normalizeEol(blobText(`:${r.entry.path}`))
          : normalizeEol(readHeadFile(base, r.entry.path));
      if (baseText === null && headText === null) continue;
      loaded.push({ ...r, baseText, headText });
    } catch (err) {
      errors.push({ code: err instanceof IntegrityGitError ? err.code : 'READ_FAILED', message: err instanceof Error ? err.message : String(err), file: r.entry.path });
    }
  }

  const drafts: FindingDraft[] = [];
  const cwd = base.repoRoot;
  const isolated = options.isolated ?? false;

  // ── JavaScript / TypeScript ────────────────────────────────────────────────
  const testPairs: JsFilePair[] = [];
  for (const f of loaded.filter((l) => l.kinds.js)) {
    const isTest = isTestPath(f.entry.path) || (f.entry.oldPath !== undefined && isTestPath(f.entry.oldPath));
    // Non-test sources can only yield suppression / `as any` findings, which need
    // this text on one side; skipping the parse is exact, not a heuristic.
    if (!isTest && !SUPPRESSION_TEXT.test(f.baseText ?? '') && !SUPPRESSION_TEXT.test(f.headText ?? '')) continue;
    const facts = async (text: string | null, side: string): Promise<JsFacts | null> => {
      if (text === null) return null;
      const outcome = await analyzeJs(text, f.entry.path, cwd, isolated);
      if (outcome.ok) return outcome.facts;
      const code = outcome.error.split(':')[0];
      // Without a parser nothing in the file was compared; a head that no longer
      // parses cannot be compared either. A base that did not parse is pre-existing.
      const incomplete = code === 'PARSER_UNAVAILABLE' || (code === 'PARSE_ERROR' && side === 'head');
      errors.push({ code, message: `${side}: ${outcome.error}`, file: f.entry.path, ...(incomplete ? { incomplete } : {}) });
      return null;
    };
    const baseFacts = await facts(f.baseText, 'base');
    const headFacts = await facts(f.headText, 'head');
    // An unparseable head cannot be compared; skip rather than guess.
    if (f.headText !== null && !headFacts) continue;
    if (f.baseText !== null && !baseFacts && f.entry.status !== 'A') continue;
    const pair: JsFilePair = {
      path: f.entry.path,
      status: f.entry.status,
      base: baseFacts,
      head: headFacts,
      added: f.entry.status === 'A' ? null : (addedByPath.get(f.entry.path) ?? null),
    };
    drafts.push(...analyzeSuppressions(pair));
    if (isTest) testPairs.push(pair);
  }

  // ── Python ─────────────────────────────────────────────────────────────────
  for (const f of loaded.filter((l) => l.kinds.py)) {
    // A test file renamed to or from a non-test name is read as tests on both
    // sides, so its tests are compared instead of appearing deleted or added.
    const role = pythonRole(f.entry.path);
    const baseRole = f.entry.oldPath ? pythonRole(f.entry.oldPath) : role;
    const isTest = role === 'test' || baseRole === 'test';
    const pair: PyFilePair = {
      path: f.entry.path,
      status: f.entry.status,
      base: f.baseText === null ? null : analyzePython(f.baseText, isTest ? 'test' : baseRole),
      head: f.headText === null ? null : analyzePython(f.headText, isTest ? 'test' : role),
      added: f.entry.status === 'A' ? null : (addedByPath.get(f.entry.path) ?? null),
    };
    drafts.push(...analyzePySuppressions(pair), ...analyzePyModuleSkip(pair), ...analyzePyHarness(pair), ...analyzePySpecialCases(pair));
    if (isTest) testPairs.push(toTestPair(pair));
  }
  drafts.push(...analyzeTests(testPairs, changeWide));

  // ── Configuration ──────────────────────────────────────────────────────────
  const workflowHeads = new Map<string, Set<string>>();
  for (const f of loaded.filter((l) => l.kinds.config === 'workflow')) {
    workflowHeads.set(f.entry.path, workflowVerificationCommands(f.headText, parseYaml));
  }

  // Python tool settings are compared across every changed config file at once.
  const pySides: PyConfigSide[] = [];
  for (const f of loaded.filter((l) => l.kinds.config === 'py-config')) {
    const kind = classifyPyConfig(f.entry.path) ?? classifyPyConfig(f.entry.oldPath ?? '');
    if (!kind) continue;
    const read = (text: string | null, side: 'base' | 'head'): ReturnType<typeof readPySettings> | null | 'failed' => {
      if (text === null) return null;
      try { return readPySettings(kind, text); } catch (e) {
        errors.push({ code: 'CONFIG_PARSE_ERROR', message: `${side}: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`, file: f.entry.path });
        return 'failed';
      }
    };
    const b = read(f.baseText, 'base');
    const h = read(f.headText, 'head');
    // An unreadable side cannot be compared; skip the file rather than guess.
    if (b === 'failed' || h === 'failed') continue;
    pySides.push({ file: f.entry.path, kind, base: b, head: h });
  }
  if (pySides.length > 0) {
    try {
      drafts.push(...analyzePyConfigs(pySides));
    } catch (err) {
      errors.push({ code: 'ANALYSIS_FAILED', message: err instanceof Error ? err.message : String(err), file: pySides[0].file });
    }
  }

  for (const f of loaded.filter((l) => l.kinds.config !== null)) {
    const file = f.entry.path;
    const kind = f.kinds.config!;
    const parseFailed = (side: string, err: unknown): void => {
      errors.push({ code: 'CONFIG_PARSE_ERROR', message: `${side}: ${err instanceof Error ? err.message.split('\n')[0] : String(err)}`, file });
    };
    /** Entries of a JS/TS config, or null; a missing parser leaves the file unchecked. */
    const configEntries = async (text: string | null, side: 'base' | 'head'): Promise<PathEntry[] | null> => {
      if (text === null) return null;
      const parsed = await parseAstOrError(text, file, cwd, isolated);
      if ('ast' in parsed) return entriesFromAst(parsed.ast);
      const code = parsed.error.split(':')[0];
      const incomplete = code === 'PARSER_UNAVAILABLE' || side === 'head';
      errors.push({ code, message: `${side}: ${parsed.error}`, file, ...(incomplete ? { incomplete } : {}) });
      return null;
    };
    const dataEntries = (text: string | null, side: 'base' | 'head'): PathEntry[] | null => {
      if (text === null) return null;
      try {
        try { return entriesFromValue(parseJsonc(text)); } catch { return entriesFromValue(parseYaml(text)); }
      } catch (e) {
        parseFailed(side, e);
        return null;
      }
    };
    try {
      switch (kind) {
        case 'eslint-js': {
          if (f.baseText === null) break;
          drafts.push(...analyzeEslintConfig(file, await configEntries(f.baseText, 'base'),
            await configEntries(f.headText, 'head'), f.baseText, f.headText));
          break;
        }
        case 'eslint-data': {
          if (f.baseText === null) break;
          drafts.push(...analyzeEslintConfig(file, dataEntries(f.baseText, 'base'), dataEntries(f.headText, 'head'), f.baseText, f.headText));
          break;
        }
        case 'oxlint-js': {
          if (f.baseText === null) break;
          drafts.push(...analyzeOxlintConfig(file, await configEntries(f.baseText, 'base'),
            await configEntries(f.headText, 'head'), f.baseText, f.headText));
          break;
        }
        case 'oxlint-data': {
          if (f.baseText === null) break;
          drafts.push(...analyzeOxlintConfig(file, dataEntries(f.baseText, 'base'), dataEntries(f.headText, 'head'), f.baseText, f.headText));
          break;
        }
        case 'eslintignore':
          drafts.push(...analyzeIgnoreFile({ path: file, status: f.entry.status, baseText: f.baseText, headText: f.headText }));
          break;
        case 'tsconfig': {
          if (f.baseText === null || f.headText === null) break;
          let b: unknown; let h: unknown;
          try { b = parseJsonc(f.baseText); } catch (e) { parseFailed('base', e); break; }
          try { h = parseJsonc(f.headText); } catch (e) { parseFailed('head', e); break; }
          drafts.push(...analyzeTsconfig(file, b, h));
          break;
        }
        case 'jest-js':
        case 'vitest-js': {
          if (f.baseText === null) break;
          drafts.push(...analyzeCoverageAndTestConfig(file, await configEntries(f.baseText, 'base'),
            await configEntries(f.headText, 'head'), { rootIsCoverageTool: false, fileDeleted: f.headText === null }));
          break;
        }
        case 'jest-json':
        case 'coverage-data': {
          if (f.baseText === null) break;
          const parse = (t: string): PathEntry[] => {
            try { return entriesFromValue(parseJsonc(t)); } catch { return entriesFromValue(parseYaml(t)); }
          };
          let b: PathEntry[] | null = null; let h: PathEntry[] | null = null;
          try { b = parse(f.baseText); } catch (e) { parseFailed('base', e); break; }
          try { h = f.headText === null ? null : parse(f.headText); } catch (e) { parseFailed('head', e); break; }
          drafts.push(...analyzeCoverageAndTestConfig(file, b, h, { rootIsCoverageTool: kind === 'coverage-data', fileDeleted: f.headText === null }));
          break;
        }
        case 'package-json': {
          if (f.baseText === null || f.headText === null) break;
          let b: Record<string, unknown>; let h: Record<string, unknown>;
          try { b = JSON.parse(f.baseText) as Record<string, unknown>; } catch (e) { parseFailed('base', e); break; }
          try { h = JSON.parse(f.headText) as Record<string, unknown>; } catch (e) { parseFailed('head', e); break; }
          drafts.push(...analyzePackageJson(file, b, h));
          for (const section of ['jest', 'nyc', 'c8']) {
            const bs = packageJsonSection(b, section);
            if (bs) drafts.push(...analyzeCoverageAndTestConfig(file, bs, packageJsonSection(h, section) ?? [], { rootIsCoverageTool: false, fileDeleted: false }));
          }
          const be = packageJsonSection(b, 'eslintConfig');
          if (be) {
            drafts.push(...analyzeEslintConfig(file, be, packageJsonSection(h, 'eslintConfig') ?? [],
              JSON.stringify(b.eslintConfig), h.eslintConfig === undefined ? '' : JSON.stringify(h.eslintConfig)));
          }
          break;
        }
        case 'workflow': {
          if (f.baseText === null) break;
          let b: unknown; let h: unknown | null = null;
          try { b = parseYaml(f.baseText); } catch (e) { parseFailed('base', e); break; }
          if (f.headText !== null) {
            try { h = parseYaml(f.headText); } catch (e) { parseFailed('head', e); break; }
          }
          const elsewhere = new Set<string>();
          for (const [p, cmds] of workflowHeads) if (p !== file) cmds.forEach((c) => elsewhere.add(c));
          drafts.push(...analyzeWorkflow(file, b, h, elsewhere));
          break;
        }
        case 'husky':
          drafts.push(...analyzeHuskyHook({ path: file, status: f.entry.status, baseText: f.baseText, headText: f.headText }));
          break;
        case 'snapshot':
          drafts.push(...analyzeSnapshot({ path: file, status: f.entry.status, baseText: f.baseText, headText: f.headText }));
          break;
        case 'pre-commit':
        case 'lefthook': {
          const parse = (text: string | null, side: string): unknown | null | undefined => {
            if (text === null) return null;
            try { return /\.toml$/.test(file) ? parseToml(text) : parseYaml(text); } catch (e) { parseFailed(side, e); return undefined; }
          };
          const b = parse(f.baseText, 'base');
          const h = parse(f.headText, 'head');
          if (b === undefined || h === undefined) break;
          drafts.push(...(kind === 'pre-commit' ? analyzePreCommit(file, b, h) : analyzeLefthook(file, b, h)));
          break;
        }
        case 'baseline': {
          if (f.headText === null) break;
          let b: unknown = null; let h: unknown;
          try { b = f.baseText === null ? null : JSON.parse(f.baseText); } catch { b = null; }
          try { h = JSON.parse(f.headText); } catch (e) { parseFailed('head', e); break; }
          drafts.push(...analyzeAcceptances(file, b, h));
          break;
        }
      }
    } catch (err) {
      errors.push({ code: 'ANALYSIS_FAILED', message: err instanceof Error ? err.message : String(err), file });
    }
  }

  // ── Finalize ───────────────────────────────────────────────────────────────
  const seen = new Set<string>();
  const findings: IntegrityFinding[] = [];
  for (const d of drafts) {
    const f = finalizeFinding(d);
    if (seen.has(f.fingerprint)) continue;
    seen.add(f.fingerprint);
    findings.push(f);
  }
  const accepted = new Set(options.acceptedFingerprints ?? []);
  // The record that a check was turned off or a finding accepted always stays visible.
  const off = new Set((options.offRules ?? []).filter((id) => id !== ACCEPTANCE_RULE));
  const active = findings.filter((f) => !off.has(f.ruleId));
  const kept = active.filter((f) => !accepted.has(f.fingerprint)).sort(compareFindings);
  return {
    base: { ref: base.ref, commit: base.commit, head: base.head },
    filesAnalyzed: loaded.length,
    findings: kept,
    accepted: active.length - kept.length,
    ...(off.size > 0 ? { off: [...off].sort() } : {}),
    errors: errors.sort((a, b) => (a.file ?? '').localeCompare(b.file ?? '') || a.code.localeCompare(b.code)),
  };
}

export { IntegrityGitError };
