/**
 * Repository-relative paths for GitHub-facing output.
 *
 * Scan results carry paths relative to the directory the CLI ran in. SARIF
 * artifact URIs and `::error file=` annotations are resolved by GitHub against
 * the repository root, so a scan run from a monorepo package must prefix the
 * package path (`src/x.ts` → `packages/app/src/x.ts`).
 */

import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';
import type { RunResult } from './eslint-runner.js';

const rootCache = new Map<string, string>();

function realpath(p: string): string {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
}

/** Git work-tree root for `cwd`; GITHUB_WORKSPACE, then `cwd`, outside Git. */
export function repoRootFor(cwd: string = process.cwd()): string {
  const key = path.resolve(cwd);
  const cached = rootCache.get(key);
  if (cached) return cached;
  let root: string;
  try {
    root = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: key, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000,
    }).trim();
  } catch {
    root = '';
  }
  const resolved = realpath(root || process.env.GITHUB_WORKSPACE || key);
  rootCache.set(key, resolved);
  return resolved;
}

/**
 * POSIX path of `filePath` (relative to `cwd`, or absolute) relative to the
 * repository root. Paths outside the repository are returned unchanged.
 */
export function toRepoRelative(filePath: string, cwd: string = process.cwd()): string {
  const root = repoRootFor(cwd);
  const abs = realpath(path.resolve(realpath(cwd), filePath));
  const rel = path.relative(root, abs);
  if (rel === '' || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) {
    return filePath.replace(/\\/g, '/');
  }
  return rel.replace(/\\/g, '/');
}

/** A copy of `result` whose finding paths are repository-relative. */
export function withRepoRelativePaths(result: RunResult, cwd: string = process.cwd()): RunResult {
  return {
    ...result,
    files: result.files.map((f) => ({ ...f, filePath: toRepoRelative(f.filePath, cwd) })),
  };
}
