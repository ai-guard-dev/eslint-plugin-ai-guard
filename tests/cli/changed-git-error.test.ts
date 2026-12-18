/**
 * `ai-guard changed --json` when Git cannot diff against the base (unknown
 * branch, shallow clone). The scan did not run, so the exit code is 2 — and
 * JSON consumers still get a parseable object that says why, instead of an
 * empty stdout.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync, execFileSync } from 'child_process';

const cli = path.join(process.cwd(), 'dist', 'cli', 'index.js');

let repo: string;

function runCli(args: string[]): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync(process.execPath, [cli, ...args], {
    cwd: repo,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1', GITHUB_ACTIONS: '', GITHUB_BASE_REF: '' },
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

function git(...args: string[]): void {
  execFileSync('git', args, { cwd: repo, stdio: 'ignore' });
}

beforeAll(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-guard-changed-git-error-'));
  git('init', '-q');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'test');
  git('config', 'commit.gpgsign', 'false');
  fs.mkdirSync(path.join(repo, 'src'));
  fs.writeFileSync(path.join(repo, 'src', 'a.js'), 'export const a = 1;\n', 'utf8');
  git('add', '.');
  git('commit', '-q', '-m', 'init');
}, 60000);

afterAll(() => {
  fs.rmSync(repo, { recursive: true, force: true });
});

describe('changed --json when the base cannot be diffed', () => {
  it('exits 2 and prints a JSON error', () => {
    const r = runCli(['changed', '--base', 'no-such-branch', '--json']);
    expect(r.status).toBe(2);
    const out = JSON.parse(r.stdout) as { error?: { code?: string; message?: string }; integrity?: unknown };
    expect(out.error?.code).toBe('GIT_DIFF_FAILED');
    expect(out.error?.message).toContain('no-such-branch');
    expect(out.integrity).toBeUndefined();
  }, 60000);

  it('includes the integrity error code when --integrity is on', () => {
    const r = runCli(['changed', '--base', 'no-such-branch', '--integrity', 'enforce', '--json']);
    expect(r.status).toBe(2);
    const out = JSON.parse(r.stdout) as { error?: { code?: string }; integrity?: { mode?: string; error?: { code?: string } } };
    expect(out.error?.code).toBe('GIT_DIFF_FAILED');
    expect(out.integrity?.mode).toBe('enforce');
    expect(out.integrity?.error?.code).toBe('BASE_NOT_FOUND');
  }, 60000);

  it('explains on stderr without --json', () => {
    const r = runCli(['changed', '--base', 'no-such-branch']);
    expect(r.status).toBe(2);
    expect(r.stdout).not.toContain('GIT_DIFF_FAILED');
    expect(r.stderr).toContain('no-such-branch');
  }, 60000);
});
