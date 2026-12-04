/**
 * Changed-file detection against real Git repositories.
 *
 * Guards three silent passes found in `ai-guard changed`:
 * 1. Paths Git quotes (non-ASCII names) were dropped by the extension filter.
 * 2. Run from a subdirectory, repo-root-relative diff paths were resolved
 *    against the subdirectory, so every file looked missing → 0 files, exit 0.
 * 3. An unresolvable --base fell back to `HEAD~1` (last commit only) or, when
 *    that failed too, reported "nothing to scan" and exited 0 without SARIF.
 */

import { describe, it, expect, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { spawnSync } from 'child_process';
import { getChangedFiles } from '../../cli/utils/git-diff.js';
import { createTempRepo, type TempRepo } from '../helpers/git-repo.js';

const cli = path.join(process.cwd(), 'dist', 'cli', 'index.js');
const BAD = 'export function f() {\n  try { run(); } catch (e) {}\n}\n';
const OK = 'export const ok = 1;\n';

const repos: TempRepo[] = [];
function repo(files: Record<string, string>): TempRepo {
  const r = createTempRepo(files);
  repos.push(r);
  return r;
}
afterEach(() => {
  for (const r of repos.splice(0)) r.cleanup();
});

function runCli(cwd: string, args: string[]): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync(process.execPath, [cli, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1', GITHUB_ACTIONS: '', GITHUB_BASE_REF: '' },
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

const rel = (r: TempRepo, files: string[]): string[] =>
  files.map(f => path.relative(r.dir, f).replace(/\\/g, '/')).sort();

describe('changed-file paths Git would quote', () => {
  it('keeps non-ASCII file names in uncommitted, staged and PR modes', () => {
    const r = repo({ 'src/ok.ts': OK });
    r.git('branch', 'base');
    r.write('src/café.ts', BAD);
    r.write('src/naïve name.ts', BAD);
    expect(rel(r, getChangedFiles({ cwd: r.dir }).files)).toEqual(['src/café.ts', 'src/naïve name.ts']);
    r.git('add', '-A');
    expect(rel(r, getChangedFiles({ cwd: r.dir, staged: true }).files)).toEqual(['src/café.ts', 'src/naïve name.ts']);
    r.commit('add');
    expect(rel(r, getChangedFiles({ cwd: r.dir, base: 'base' }).files)).toEqual(['src/café.ts', 'src/naïve name.ts']);
  });
});

describe('changed run from a subdirectory', () => {
  it('resolves diff paths from the repository root and keeps only files under cwd', () => {
    const r = repo({ 'packages/app/src/ok.ts': OK, 'packages/other/x.ts': OK });
    r.git('branch', 'base');
    r.write('packages/app/src/bad.ts', BAD);
    r.write('packages/other/y.ts', BAD);
    r.write('packages/app/src/ok.ts', OK + '// edit\n');
    const app = path.join(r.dir, 'packages', 'app');
    expect(rel(r, getChangedFiles({ cwd: app }).files)).toEqual(['packages/app/src/bad.ts', 'packages/app/src/ok.ts']);
    r.git('add', '-A');
    expect(rel(r, getChangedFiles({ cwd: app, staged: true }).files)).toEqual(['packages/app/src/bad.ts', 'packages/app/src/ok.ts']);
    r.commit('change');
    expect(rel(r, getChangedFiles({ cwd: app, base: 'base' }).files)).toEqual(['packages/app/src/bad.ts', 'packages/app/src/ok.ts']);
  });

  it('applies --path relative to cwd inside a subdirectory', () => {
    const r = repo({ 'packages/app/src/ok.ts': OK });
    r.write('packages/app/src/bad.ts', BAD);
    r.write('packages/app/scripts/s.ts', BAD);
    const app = path.join(r.dir, 'packages', 'app');
    expect(rel(r, getChangedFiles({ cwd: app, workingDirectory: 'src' }).files)).toEqual(['packages/app/src/bad.ts']);
  });

  it('CLI: finds the finding and fails when run inside a package directory', () => {
    // A tracked file edited in place: `git diff` reports it relative to the root.
    const r = repo({ 'packages/app/src/bad.ts': OK });
    r.write('packages/app/src/bad.ts', BAD);
    const out = runCli(path.join(r.dir, 'packages', 'app'), ['changed', '--json']);
    expect(out.status).toBe(1);
    const json = JSON.parse(out.stdout);
    expect(json.filesScanned).toBe(1);
    expect(json.totalErrors).toBeGreaterThan(0);
  }, 60000);
});

describe('unresolvable --base', () => {
  it('reports an error instead of silently diffing only the last commit', () => {
    const r = repo({ 'src/ok.ts': OK });
    r.write('src/bad.ts', BAD);
    r.commit('bad');
    r.write('src/ok.ts', OK + '// later\n');
    r.commit('later');
    const result = getChangedFiles({ cwd: r.dir, base: 'mian' });
    expect(result.error).toMatch(/mian/);
    expect(result.files).toEqual([]);
  });

  it('still accepts a merge commit checkout (GitHub PR merge ref) without the base ref', () => {
    const r = repo({ 'src/ok.ts': OK });
    r.git('checkout', '-q', '-b', 'feature');
    r.write('src/bad.ts', BAD);
    r.commit('feature');
    r.git('checkout', '-q', '-');
    r.write('README.md', 'base moved\n');
    r.commit('base moved');
    r.git('merge', '-q', '--no-ff', '-m', 'merge', 'feature');
    // Only the merge commit is checked out; "main" is not a ref here.
    const result = getChangedFiles({ cwd: r.dir, base: 'definitely-not-a-ref' });
    expect(result.error).toBeUndefined();
    expect(rel(r, result.files)).toEqual(['src/bad.ts']);
  });

  it('CLI: exits 2 (scan did not run) in human, JSON and SARIF modes', () => {
    const r = repo({ 'src/ok.ts': OK });
    r.write('src/bad.ts', BAD);
    r.commit('bad');
    for (const args of [['changed', '--base', 'mian'], ['changed', '--base', 'mian', '--json'], ['changed', '--base', 'mian', '--sarif', '--sarif-output', 'out.sarif']]) {
      const out = runCli(r.dir, args);
      expect(out.status, args.join(' ')).toBe(2);
      expect(out.stderr).toMatch(/mian/);
    }
    expect(fs.existsSync(path.join(r.dir, 'out.sarif'))).toBe(false);
  }, 60000);
});
