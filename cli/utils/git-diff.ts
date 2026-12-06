/**
 * git-diff.ts — Production-grade changed-file detection for PR/staged scanning.
 *
 * Priority order for changed-file detection:
 *  1. --base set (explicit) → multi-strategy PR diff (see tryPrDiff)
 *  2. --staged → git diff --cached
 *  3. Default → uncommitted changes (staged + unstaged vs HEAD)
 *  4. Fallback → git unavailable or no changes (caller falls back to full scan)
 *
 * NOTE: This module does NOT read GITHUB_BASE_REF or any CI environment variable.
 * All CI base-ref resolution is handled by the CLI command layer (changed.ts),
 * which calls getGitHubBaseRef() and passes the result as the explicit `base`
 * option.  A low-level git helper must not unexpectedly choose the current
 * workflow's base branch when the caller did not request it.
 *
 * === BUG HISTORY ===
 * Phase 2A had two stacked bugs that caused PR diff to silently return 0 files:
 *
 * Bug 1 — Operator precedence:
 *   const effectiveBase = base ?? env ? `origin/${env}` : undefined;
 *   Parsed as: (base ?? env) ? `origin/${env}` : undefined
 *   → When base="origin/main" was passed in, effectiveBase became "origin/"
 *
 * Bug 2 — Double origin/ prefix:
 *   changed.ts prepended `origin/` to baseRef, then git-diff.ts also added `origin/`
 *   → git merge-base HEAD origin/origin/main → always fails silently
 *
 * Both are fixed in Phase 2B.
 */

// Use require for child_process so vi.spyOn(require('child_process'), 'execFileSync') works in tests
const childProcess = require('child_process');
import path from 'path';
import fs from 'fs';

// ─── Types ────────────────────────────────────────────────────────────────────

export interface ChangedFilesOptions {
  /** Scan only staged (git add'd) files */
  staged?: boolean;
  /** Base branch name to diff against — raw name like "main" or "develop".
   *  Do NOT pre-prefix with "origin/". This function handles normalization. */
  base?: string;
  /** Working directory for git commands */
  cwd?: string;
  /** Only return files matching these extensions */
  extensions?: string[];
  /** Filter to files under this subdirectory (monorepo support) */
  workingDirectory?: string;
  /** Enable verbose git debug output */
  debug?: boolean;
  /** Include untracked files (defaults to true unless staged is true) */
  includeUntracked?: boolean;
}

export interface GitDiffDebugInfo {
  /** The raw base ref used (after normalization) */
  resolvedBase?: string;
  /** The merge-base commit SHA (if resolved) */
  mergeBase?: string;
  /** Strategies attempted in order */
  strategiesAttempted: string[];
  /** Which strategy succeeded (or null if none) */
  strategySucceeded: string | null;
  /** Whether the repo is a shallow clone */
  isShallowClone: boolean;
  /** Whether HEAD is detached */
  isDetachedHead: boolean;
  /** Raw file count before filtering */
  rawFileCount: number;
  /** Files dropped by extension filter */
  droppedByExtension: number;
  /** Files dropped by ignore-prefix filter */
  droppedByIgnore: number;
  /** Files dropped because they don't exist on disk */
  droppedMissing: number;
  /** Files dropped by working-directory filter */
  droppedByWorkingDir: number;
  /** Files dropped because they are outside the directory the scan runs in */
  droppedOutsideCwd: number;
}

export interface ChangedFilesResult {
  files: string[];
  mode: 'pr-diff' | 'staged' | 'uncommitted' | 'fallback';
  base?: string;
  totalDetected: number;
  filteredOut: number;
  /** Diagnostic information — always present, useful for --debug-git */
  debugInfo: GitDiffDebugInfo;
  /** Human-readable reason when files.length === 0 and mode !== 'fallback' */
  zeroFilesReason?: string;
  /**
   * Set when Git could not produce the requested file list (unresolvable base,
   * failed git command). The scan must not run: treating this as "no changes"
   * would pass a PR that was never checked.
   */
  error?: string;
}

// ─── Constants ────────────────────────────────────────────────────────────────

const DEFAULT_EXTENSIONS = ['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs', '.mts', '.cts'];

/** Strict selection for callers that must distinguish Git failure from an empty diff.
 * Uses NUL-delimited paths and never substitutes a different base or reads CI env.
 */
export function getStrictChangedFiles(options: Pick<ChangedFilesOptions, 'cwd' | 'base' | 'staged'>): {
  files: string[]; mode: 'pr-diff' | 'staged' | 'uncommitted'; base?: string;
} {
  const cwd = options.cwd ?? process.cwd();
  const git = (args: string[]): string => childProcess.execFileSync('git', ['-c', 'core.fsmonitor=false', ...args], {
    cwd, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 15000,
    maxBuffer: 1024 * 1024, shell: false,
  });
  const root = git(['rev-parse', '--show-toplevel']).trim();
  const diff = ['diff', '--name-only', '-z', '--diff-filter=ACMRT'];
  let output: string;
  let mode: 'pr-diff' | 'staged' | 'uncommitted';
  if (options.staged && options.base !== undefined) throw new Error('base and staged cannot be combined');
  if (options.base !== undefined) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._/~^-]*$/.test(options.base) || options.base.includes('..')) throw new Error('Invalid Git ref');
    const commit = git(['rev-parse', '--verify', '--end-of-options', options.base + '^{commit}']).trim();
    const mergeBase = git(['merge-base', 'HEAD', commit]).trim();
    output = git([...diff, mergeBase, '--']);
    mode = 'pr-diff';
  } else if (options.staged) {
    output = git([...diff, '--cached', '--']);
    mode = 'staged';
  } else {
    output = git([...diff, '--cached', '--']) + git([...diff, '--']);
    mode = 'uncommitted';
  }
  if (!options.staged) output += git(['ls-files', '--others', '--exclude-standard', '--full-name', '-z']);
  const files = [...new Set(output.split('\0').filter(Boolean))]
    .filter(file => DEFAULT_EXTENSIONS.includes(path.extname(file).toLowerCase()))
    .map(file => path.resolve(realpath(root), file))
    .filter(file => {
      // Git reports long names; cwd may use Windows 8.3 short names.
      const relative = path.relative(realpath(cwd), file);
      return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
    });
  return { files, mode, base: options.base };
}

const IGNORE_PREFIXES = [
  'node_modules/',
  'dist/',
  'build/',
  '.next/',
  'out/',
  'coverage/',
  '.cache/',
  '.turbo/',
  '.nx/',
  'vendor/',
  'tmp/',
  'temp/',
  '__generated__/',
  'generated/',
  'storybook-static/',
  '.expo/',
  '.svelte-kit/',
];

// ─── Low-level git runner ─────────────────────────────────────────────────────

function runGitRaw(args: readonly string[], cwd: string): string | null {
  try {
    return childProcess.execFileSync('git', args, {
      cwd,
      encoding: 'utf-8',
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: 15000,
      maxBuffer: 64 * 1024 * 1024,
      shell: false,
    });
  } catch {
    return null;
  }
}

function runGit(args: readonly string[], cwd: string): string | null {
  const out = runGitRaw(args, cwd);
  return out === null ? null : out.trim();
}

/** Runs a NUL-delimited file-list command (`-z`). Null when Git failed. */
function runGitList(args: readonly string[], cwd: string): string[] | null {
  const out = runGitRaw(args, cwd);
  return out === null ? null : out.split('\0').filter(Boolean);
}

/**
 * Name-list commands. `-z` stops Git quoting non-ASCII or unusual paths
 * ("src/caf\303\251.ts"), and `--no-relative` keeps diff paths relative to the
 * repository root even when the user set `diff.relative`. `ls-files` gets
 * `--full-name` for the same reason.
 */
const DIFF_NAMES = ['diff', '--name-only', '-z', '--no-relative', '--diff-filter=ACMRT'] as const;
const UNTRACKED_NAMES = ['ls-files', '--others', '--exclude-standard', '--full-name', '-z'] as const;

function isGitAvailable(cwd: string): boolean {
  return runGit(['rev-parse', '--is-inside-work-tree'], cwd) === 'true';
}

function isShallowClone(cwd: string): boolean {
  return runGit(['rev-parse', '--is-shallow-repository'], cwd) === 'true';
}

function isDetachedHead(cwd: string): boolean {
  const result = runGit(['symbolic-ref', '--quiet', 'HEAD'], cwd);
  return result === null;
}

function realpath(p: string): string {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
}

// ─── Ref normalization ────────────────────────────────────────────────────────

/**
 * Normalize a base branch name to a form usable in git diff.
 * Strips leading "origin/" — the caller decides whether to use local or remote ref.
 * Returns the raw branch name (e.g. "main", "develop").
 */
function normalizeBranchName(ref: string): string {
  return ref.replace(/^origin\//, '').trim();
}

// ─── PR diff strategies ───────────────────────────────────────────────────────

interface DiffResult {
  files: string[];
  strategy: string;
  mergeBase?: string;
}

/**
 * Get the PR diff. Returns null when the base cannot be resolved — the caller
 * reports an error rather than scanning some other range.
 *
 * Strategy order:
 *  1. merge-base with origin/branch (GitHub Actions)
 *  2. merge-base with the local branch (local runs)
 *  3. HEAD is a merge commit (GitHub's refs/pull/N/merge checkout): its first
 *     parent is the base tip, so `diff HEAD^1` is exactly the PR's changes.
 *
 * There is deliberately no "HEAD~1 on a linear history" fallback: with a typo
 * in --base or a missing fetch it scanned only the last commit and passed.
 */
function tryPrDiff(
  branch: string,
  cwd: string,
  debugInfo: GitDiffDebugInfo,
): DiffResult | null {
  const rawBranch = normalizeBranchName(branch);

  for (const ref of [`origin/${rawBranch}`, rawBranch]) {
    const strategy = `merge-base HEAD ${ref}`;
    debugInfo.strategiesAttempted.push(strategy);
    const commit = runGit(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], cwd);
    if (!commit) continue;
    const mergeBase = runGit(['merge-base', 'HEAD', commit], cwd);
    if (!mergeBase) continue;
    if (!debugInfo.mergeBase) debugInfo.mergeBase = mergeBase;
    const files = runGitList([...DIFF_NAMES, mergeBase, '--'], cwd);
    if (files !== null) {
      debugInfo.strategySucceeded = strategy;
      return { files, strategy, mergeBase };
    }
  }

  {
    const strategy = 'diff HEAD^1 (merge commit first parent)';
    debugInfo.strategiesAttempted.push(strategy);
    const isMerge = runGit(['rev-parse', '--verify', '--quiet', 'HEAD^2'], cwd) !== null;
    const files = isMerge ? runGitList([...DIFF_NAMES, 'HEAD^1', '--'], cwd) : null;
    if (files !== null) {
      debugInfo.strategySucceeded = strategy;
      return { files, strategy };
    }
  }

  debugInfo.strategySucceeded = null;
  return null;
}

// ─── File filtering ───────────────────────────────────────────────────────────

/**
 * @param rawFiles paths relative to the repository root, as Git prints them
 * @param root     repository root
 * @param cwd      directory the scan runs in; files outside it are dropped
 */
function filterFiles(
  rawFiles: string[],
  extensions: string[],
  workingDirectory: string | undefined,
  root: string,
  cwd: string,
  debugInfo: GitDiffDebugInfo,
): string[] {
  const kept: string[] = [];
  const seen = new Set<string>();
  const realRoot = realpath(root);
  const realCwd = realpath(cwd);
  const wdNorm = workingDirectory
    ? path.relative(realCwd, path.resolve(realCwd, workingDirectory)).replace(/\\/g, '/')
    : '';

  for (const rawName of rawFiles) {
    const name = rawName.replace(/\\/g, '/');
    if (!name) continue;

    // Extension filter
    const ext = path.extname(name).toLowerCase();
    if (!extensions.includes(ext)) {
      debugInfo.droppedByExtension++;
      continue;
    }

    // Only files under the directory the scan runs in
    const fromCwd = path.relative(realCwd, path.resolve(realRoot, name));
    if (fromCwd === '' || fromCwd === '..' || fromCwd.startsWith('..' + path.sep) || path.isAbsolute(fromCwd)) {
      debugInfo.droppedOutsideCwd++;
      continue;
    }
    const normalized = fromCwd.replace(/\\/g, '/');

    // Ignore prefix filter
    if (IGNORE_PREFIXES.some((prefix) => normalized.startsWith(prefix))) {
      debugInfo.droppedByIgnore++;
      continue;
    }

    // Working directory filter (monorepo subdirectory scoping), relative to cwd
    if (wdNorm && wdNorm !== '.') {
      if (!normalized.startsWith(wdNorm + '/') && normalized !== wdNorm) {
        debugInfo.droppedByWorkingDir++;
        continue;
      }
    }

    const abs = path.resolve(cwd, fromCwd);
    if (!fs.existsSync(abs)) {
      debugInfo.droppedMissing++;
      continue;
    }

    if (!seen.has(abs)) {
      seen.add(abs);
      kept.push(abs);
    }
  }

  return kept;
}

// ─── Core detection ───────────────────────────────────────────────────────────

/**
 * Detect changed files for targeted scanning.
 *
 * Returns absolute paths to scannable files under `cwd`. When files is empty:
 * - Check `error` first: Git could not produce the requested list, and the
 *   caller must not report a pass
 * - mode 'fallback' means git was unavailable → caller should do full scan
 * - Check zeroFilesReason for a human-readable explanation
 * - Check debugInfo.strategiesAttempted to see what was tried
 *
 * IMPORTANT: Pass raw branch names (e.g., "main"), NOT pre-prefixed refs.
 * This function handles all ref normalization internally.
 */
export function getChangedFiles(
  options: ChangedFilesOptions = {},
): ChangedFilesResult {
  const {
    staged = false,
    base,
    cwd = process.cwd(),
    extensions = DEFAULT_EXTENSIONS,
    workingDirectory,
    debug: _debug = false,
    includeUntracked,
  } = options;

  const shouldIncludeUntracked = includeUntracked ?? !staged;

  const debugInfo: GitDiffDebugInfo = {
    strategiesAttempted: [],
    strategySucceeded: null,
    isShallowClone: false,
    isDetachedHead: false,
    rawFileCount: 0,
    droppedByExtension: 0,
    droppedByIgnore: 0,
    droppedMissing: 0,
    droppedByWorkingDir: 0,
    droppedOutsideCwd: 0,
  };

  if (!isGitAvailable(cwd)) {
    return {
      files: [],
      mode: 'fallback',
      totalDetected: 0,
      filteredOut: 0,
      debugInfo,
      zeroFilesReason: 'Git is not available in this directory. Run inside a git repository.',
    };
  }

  // Populate git state diagnostics
  debugInfo.isShallowClone = isShallowClone(cwd);
  debugInfo.isDetachedHead = isDetachedHead(cwd);

  // ── Resolve base branch ───────────────────────────────────────────────────
  // Use only the explicit `base` option.  CI environment variables like
  // GITHUB_BASE_REF are resolved in the CLI command layer (changed.ts) and
  // passed here as `base`.  Reading them here caused environment leakage
  // into temporary repositories and MCP workspaces.
  const resolvedBranch: string | undefined = base
    ? normalizeBranchName(base)
    : undefined;

  debugInfo.resolvedBase = resolvedBranch;

  const mode: ChangedFilesResult['mode'] = staged ? 'staged' : resolvedBranch ? 'pr-diff' : 'uncommitted';
  const failed = (error: string): ChangedFilesResult => ({
    files: [], mode, base: resolvedBranch, totalDetected: 0, filteredOut: 0, debugInfo, zeroFilesReason: error, error,
  });

  const root = runGit(['rev-parse', '--show-toplevel'], cwd);
  if (!root) return failed('Could not find the Git repository root (git rev-parse --show-toplevel failed).');

  let rawFiles: string[] | null;
  let zeroFilesReason: string | undefined;

  if (staged) {
    // ── Staged mode ─────────────────────────────────────────────────────────
    debugInfo.strategiesAttempted.push('git diff --cached');
    rawFiles = runGitList([...DIFF_NAMES, '--cached', '--'], cwd);
    if (rawFiles === null) return failed('git diff --cached failed; cannot tell which files are staged.');
    debugInfo.strategySucceeded = 'git diff --cached';
    if (rawFiles.length === 0) {
      zeroFilesReason = 'No staged files found. Run `git add <files>` before using --staged.';
    }
  } else if (resolvedBranch) {
    // ── PR diff mode ─────────────────────────────────────────────────────────
    if (resolvedBranch.startsWith('-')) return failed(`Invalid base branch "${resolvedBranch}".`);
    const diffResult = tryPrDiff(resolvedBranch, cwd, debugInfo);
    if (!diffResult) {
      const shallow = debugInfo.isShallowClone
        ? ' Shallow clone detected — use fetch-depth: 0 in actions/checkout, or fetch the base branch.'
        : '';
      return failed(
        `Cannot diff against base "${resolvedBranch}": neither origin/${resolvedBranch} nor ${resolvedBranch} ` +
        `has a merge base with HEAD, and HEAD is not a merge commit.${shallow} ` +
        `Check the branch name, fetch it (git fetch origin ${resolvedBranch}), or run with --debug-git.`,
      );
    }
    let untracked: string[] = [];
    if (shouldIncludeUntracked) {
      debugInfo.strategiesAttempted.push('git ls-files --others --exclude-standard');
      const list = runGitList(UNTRACKED_NAMES, cwd);
      if (list === null) return failed('git ls-files --others failed; cannot list untracked files.');
      untracked = list;
    }
    rawFiles = [...new Set([...diffResult.files, ...untracked])];
  } else {
    // ── Uncommitted changes mode ─────────────────────────────────────────────
    debugInfo.strategiesAttempted.push('git diff --cached', 'git diff (unstaged)');
    const stagedFiles = runGitList([...DIFF_NAMES, '--cached', '--'], cwd);
    const unstaged = runGitList([...DIFF_NAMES, '--'], cwd);
    if (stagedFiles === null || unstaged === null) return failed('git diff failed; cannot tell which files changed.');
    let untracked: string[] = [];
    if (shouldIncludeUntracked) {
      debugInfo.strategiesAttempted.push('git ls-files --others --exclude-standard');
      const list = runGitList(UNTRACKED_NAMES, cwd);
      if (list === null) return failed('git ls-files --others failed; cannot list untracked files.');
      untracked = list;
    }
    rawFiles = [...new Set([...stagedFiles, ...unstaged, ...untracked])];
    debugInfo.strategySucceeded = 'uncommitted changes';
    if (rawFiles.length === 0) {
      zeroFilesReason =
        'No uncommitted changes found. ' +
        'Use --pr to scan PR changes, or --staged for staged files.';
    }
  }

  if (rawFiles.length === 0) {
    return {
      files: [],
      mode,
      base: resolvedBranch,
      totalDetected: 0,
      filteredOut: 0,
      debugInfo,
      zeroFilesReason,
    };
  }

  debugInfo.rawFileCount = rawFiles.length;

  const kept = filterFiles(rawFiles, extensions, workingDirectory, root, cwd, debugInfo);
  const dropped =
    debugInfo.droppedByExtension +
    debugInfo.droppedByIgnore +
    debugInfo.droppedByWorkingDir +
    debugInfo.droppedOutsideCwd +
    debugInfo.droppedMissing;

  if (kept.length === 0) {
    zeroFilesReason =
      `${rawFiles.length} changed file${rawFiles.length !== 1 ? 's' : ''} detected but all filtered out. ` +
      `Extension filter: ${debugInfo.droppedByExtension}, ` +
      `ignored paths: ${debugInfo.droppedByIgnore}, ` +
      `outside this directory: ${debugInfo.droppedOutsideCwd}, ` +
      `missing from disk: ${debugInfo.droppedMissing}.`;
  }

  return {
    files: kept,
    mode,
    base: resolvedBranch,
    totalDetected: rawFiles.length,
    filteredOut: dropped,
    debugInfo,
    zeroFilesReason: kept.length === 0 ? zeroFilesReason : undefined,
  };
}

// ─── Environment helpers ──────────────────────────────────────────────────────

/** Returns true if running in GitHub Actions environment. */
export function isGitHubActions(): boolean {
  return process.env.GITHUB_ACTIONS === 'true';
}

/** Returns the GitHub base ref for PR scanning, if available (e.g. "main"). */
export function getGitHubBaseRef(): string | undefined {
  return process.env.GITHUB_BASE_REF || undefined;
}

/** Returns the GitHub step summary file path, if available. */
export function getGitHubSummaryPath(): string | undefined {
  return process.env.GITHUB_STEP_SUMMARY || undefined;
}

/** Returns the GitHub output file path, if available. */
export function getGitHubOutputPath(): string | undefined {
  return process.env.GITHUB_OUTPUT || undefined;
}
