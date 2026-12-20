/**
 * Duplicate-code detection for a change: what the change added that copies
 * code already in the repository (or copies itself).
 *
 * Lists the repository's JavaScript/TypeScript files with Git (tracked and
 * untracked, honouring .gitignore), skips generated, minified, test and
 * default-ignored files, tokenizes them (with a per-file cache keyed by mtime
 * and size), and runs the winnowing detector with the change's added lines.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createHash } from 'crypto';
import { execFileSync } from 'child_process';
import { getChangeSet, getLineChanges, readAfter, scopeChangeSet, type ChangeSet, type ChangeSetOptions } from '../change-set.js';
import { isDefaultIgnored } from '../eslint-runner.js';
import { isNonProductionFile } from '../../../src/utils/file-context.js';
import { tokenizeFile, type TokenStream } from './tokenize.js';
import { detectClones, DEFAULT_CLONE_OPTIONS, type CloneFinding, type CloneInput, type CloneOptions } from './detect.js';
import { isJsonObject, parseJsonObject } from '../json.js';

const JS_TS = /\.(?:[cm]?[jt]sx?)$/i;
const MAX_FILE_BYTES = 512 * 1024;
/** Lines longer than this on average mean minified or generated code. */
const MAX_AVERAGE_LINE = 250;
export const MAX_REPOSITORY_FILES = 20000;
const CACHE_VERSION = 1;

export interface DuplicateOptions extends ChangeSetOptions {
  /** Report every clone in the repository instead of only the change's. */
  all?: boolean;
  /** Include test files, fixtures, stories and mocks (excluded by default). */
  includeTests?: boolean;
  /** Only report new code inside this absolute directory (an MCP workspace). */
  scope?: string;
  /** A change set already computed by the caller (verify). */
  changeSet?: ChangeSet;
  clone?: Partial<CloneOptions>;
  /** Disable the on-disk token cache (tests). */
  noCache?: boolean;
  /** Skip (without error) when the repository has more candidate files than this. */
  maxFiles?: number;
}

export interface DuplicateReport {
  success: boolean;
  root: string;
  base: string;
  mode: string;
  /** Files tokenized and searched. */
  filesIndexed: number;
  /** Changed files whose new code was checked. */
  changedFiles: number;
  findings: CloneFinding[];
  /** Why the analysis did not run (too many files, Git error). */
  skipped?: string;
  error?: string;
  durationMs: number;
}

// ─── Token cache ──────────────────────────────────────────────────────────────

interface CacheEntry {
  mtimeMs: number;
  size: number;
  /** Normalized tokens joined by \u0001 (null: unparseable). */
  tokens: string | null;
  lines: number[];
  endLines: number[];
  functions: TokenStream['functions'];
}

interface CacheFile {
  version: number;
  files: Record<string, CacheEntry>;
}

function cachePath(root: string): string {
  const id = createHash('sha256').update(root).digest('hex').slice(0, 16);
  return path.join(os.tmpdir(), 'ai-guard-clones', `${id}.json`);
}

function loadCache(root: string): CacheFile {
  try {
    const parsed = parseJsonObject(fs.readFileSync(cachePath(root), 'utf8'));
    if (parsed && parsed.version === CACHE_VERSION && isJsonObject(parsed.files)) return parsed as unknown as CacheFile;
  } catch {
    // missing or corrupt: start over
  }
  return { version: CACHE_VERSION, files: {} };
}

function saveCache(root: string, cache: CacheFile): void {
  try {
    const file = cachePath(root);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(cache));
    fs.renameSync(tmp, file); // atomic: concurrent hook runs never read a half-written cache
  } catch {
    // the cache is an optimization
  }
}

function toEntry(stat: fs.Stats, stream: TokenStream | null): CacheEntry {
  return {
    mtimeMs: stat.mtimeMs,
    size: stat.size,
    tokens: stream ? stream.tokens.join('\u0001') : null,
    lines: stream?.lines ?? [],
    endLines: stream?.endLines ?? [],
    functions: stream?.functions ?? [],
  };
}

function fromEntry(entry: CacheEntry): TokenStream | null {
  if (entry.tokens === null) return null;
  return { tokens: entry.tokens === '' ? [] : entry.tokens.split('\u0001'), lines: entry.lines, endLines: entry.endLines, functions: entry.functions };
}

// ─── Files ────────────────────────────────────────────────────────────────────

function listRepositoryFiles(root: string): string[] {
  const out = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'],
  });
  return [...new Set(out.split('\0').filter(Boolean))];
}

export function isCandidate(rel: string, includeTests: boolean): boolean {
  if (!JS_TS.test(rel) || /\.d\.[cm]?ts$/i.test(rel) || /\.min\.[cm]?js$/i.test(rel)) return false;
  if (isDefaultIgnored(rel)) return false;
  return includeTests || !isNonProductionFile(rel);
}

function looksGenerated(code: string): boolean {
  if (code.length > MAX_FILE_BYTES) return true;
  const lines = code.split('\n').length;
  return code.length / Math.max(lines, 1) > MAX_AVERAGE_LINE;
}

// ─── Entry point ──────────────────────────────────────────────────────────────

export function findDuplicates(options: DuplicateOptions): DuplicateReport {
  const start = Date.now();
  let changeSet: ChangeSet;
  try {
    changeSet = options.changeSet ?? getChangeSet(options);
  } catch (error) {
    return { success: false, root: '', base: '', mode: '', filesIndexed: 0, changedFiles: 0, findings: [], error: error instanceof Error ? error.message : String(error), durationMs: Date.now() - start };
  }
  const root = changeSet.root;
  const scoped = options.scope ? scopeChangeSet(changeSet, options.scope) : changeSet;
  const includeTests = options.includeTests ?? false;
  const report: DuplicateReport = {
    success: true, root, base: changeSet.baseLabel, mode: options.all ? 'all' : changeSet.mode,
    filesIndexed: 0, changedFiles: 0, findings: [], durationMs: 0,
  };

  // What the change added, per file.
  const added = new Map<string, Set<number> | 'all'>();
  if (!options.all) {
    const changed = scoped.files.filter((f) => f.status !== 'deleted' && isCandidate(f.path, includeTests)).map((f) => f.path);
    if (changed.length === 0) {
      report.durationMs = Date.now() - start;
      return report;
    }
    const lineChanges = getLineChanges(changeSet, changed);
    for (const file of changed) {
      const lc = lineChanges.get(file);
      const lines = lc ? lc.added : 'all';
      if (lines === 'all' || lines.size > 0) added.set(file, lines);
    }
    report.changedFiles = added.size;
    if (added.size === 0) {
      report.durationMs = Date.now() - start;
      return report;
    }
  }

  let files: string[];
  try {
    files = listRepositoryFiles(root).filter((f) => isCandidate(f, includeTests));
  } catch (error) {
    return { ...report, success: false, error: `git ls-files failed: ${error instanceof Error ? error.message : String(error)}`, durationMs: Date.now() - start };
  }
  for (const file of added.keys()) if (!files.includes(file)) files.push(file);
  const limit = Math.min(options.maxFiles ?? MAX_REPOSITORY_FILES, MAX_REPOSITORY_FILES);
  if (files.length > limit) {
    return { ...report, skipped: `the repository has ${files.length} candidate files (limit ${limit})`, durationMs: Date.now() - start };
  }

  const cache = options.noCache ? { version: CACHE_VERSION, files: {} as Record<string, CacheEntry> } : loadCache(root);
  let cacheDirty = false;
  const inputs: CloneInput[] = [];
  for (const rel of files) {
    const isChanged = added.has(rel);
    let stream: TokenStream | null = null;
    if (isChanged && changeSet.mode === 'staged') {
      // The staged content may differ from the working tree; never cached.
      const code = readAfter(changeSet, rel);
      stream = code !== null && !looksGenerated(code) ? tokenizeFile(code, rel) : null;
    } else {
      const abs = path.join(root, rel);
      let stat: fs.Stats;
      try {
        stat = fs.statSync(abs);
      } catch {
        continue;
      }
      if (!stat.isFile() || stat.size > MAX_FILE_BYTES) continue;
      const hit = cache.files[rel];
      if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) {
        stream = fromEntry(hit);
      } else {
        let code: string;
        try {
          code = fs.readFileSync(abs, 'utf8');
        } catch {
          continue;
        }
        stream = looksGenerated(code) ? null : tokenizeFile(code, rel);
        cache.files[rel] = toEntry(stat, stream);
        cacheDirty = true;
      }
    }
    if (!stream || stream.tokens.length === 0) continue;
    inputs.push({ path: rel, stream, added: options.all ? 'all' : (added.get(rel) ?? null) });
  }

  if (cacheDirty && !options.noCache) {
    // Forget files that no longer exist so the cache does not grow forever.
    const present = new Set(files);
    for (const key of Object.keys(cache.files)) if (!present.has(key)) delete cache.files[key];
    saveCache(root, cache);
  }

  report.filesIndexed = inputs.length;
  if (options.all) report.changedFiles = inputs.length;
  report.findings = detectClones(inputs, { ...DEFAULT_CLONE_OPTIONS, ...options.clone });
  report.durationMs = Date.now() - start;
  return report;
}

/** One line describing a finding, shared by the terminal, verify and SARIF. */
export function describeClone(finding: CloneFinding): string {
  const where = (l: CloneFinding['match']): string =>
    `${l.file}:${l.startLine}-${l.endLine}${l.functionName && l.functionName !== 'anonymous function' ? ` (${l.functionName})` : ''}`;
  const what = finding.location.functionName && finding.location.functionName !== 'anonymous function' && finding.match.functionName
    ? `Function \`${finding.location.functionName}\` duplicates`
    : `These ${finding.lines} lines duplicate`;
  const others = finding.otherMatches.length > 0 ? `, and ${finding.otherMatches.length} more ${finding.otherMatches.length === 1 ? 'copy' : 'copies'}` : '';
  return `${what} ${where(finding.match)} (${finding.tokens} tokens, same structure; names and literals may differ)${others}. Extract a shared helper instead of keeping both copies in sync by hand.`;
}
