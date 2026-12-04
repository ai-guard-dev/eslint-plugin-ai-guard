/**
 * SARIF artifact URIs and GitHub annotation paths must be relative to the
 * repository root. Run from a monorepo package (`working-directory:
 * packages/app`) they used to be relative to the package, so Code Scanning
 * and PR annotations pointed at files that do not exist.
 */

import { describe, it, expect, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { spawnSync } from 'child_process';
import { emitGitHubAnnotations } from '../../cli/utils/github-summary.js';
import type { RunResult } from '../../cli/utils/eslint-runner.js';
import { createTempRepo, type TempRepo } from '../helpers/git-repo.js';

const cli = path.join(process.cwd(), 'dist', 'cli', 'index.js');
const BAD = 'export function f() {\n  try { run(); } catch (e) {}\n}\n';

const repos: TempRepo[] = [];
afterEach(() => {
  for (const r of repos.splice(0)) r.cleanup();
});

function runCli(cwd: string, args: string[], env: Record<string, string> = {}): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync(process.execPath, [cli, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1', GITHUB_ACTIONS: '', GITHUB_BASE_REF: '', GITHUB_WORKSPACE: '', GITHUB_STEP_SUMMARY: '', GITHUB_OUTPUT: '', ...env },
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

function uris(sarifFile: string): string[] {
  const log = JSON.parse(fs.readFileSync(sarifFile, 'utf8'));
  return log.runs[0].results.map((r: { locations: Array<{ physicalLocation: { artifactLocation: { uri: string } } }> }) =>
    r.locations[0].physicalLocation.artifactLocation.uri);
}

describe('repository-relative paths from a subdirectory', () => {
  it('run --sarif: URIs include the package path', () => {
    const r = createTempRepo({ 'packages/app/src/bad.js': BAD });
    repos.push(r);
    const app = path.join(r.dir, 'packages', 'app');
    const out = runCli(app, ['run', '--sarif', '--sarif-output', 'out.sarif']);
    expect(out.status, out.stderr).toBe(1);
    const found = uris(path.join(app, 'out.sarif'));
    expect(found.length).toBeGreaterThan(0);
    expect(new Set(found)).toEqual(new Set(['packages/app/src/bad.js']));
  }, 60000);

  it('changed --sarif in GitHub Actions: URIs and annotations include the package path', () => {
    const r = createTempRepo({ 'packages/app/src/bad.js': 'export const a = 1;\n' });
    repos.push(r);
    r.write('packages/app/src/bad.js', BAD);
    const app = path.join(r.dir, 'packages', 'app');
    const out = runCli(app, ['changed', '--sarif', '--sarif-output', 'out.sarif'], { GITHUB_ACTIONS: 'true', GITHUB_WORKSPACE: r.dir });
    expect(out.status, out.stderr).toBe(1);
    expect(new Set(uris(path.join(app, 'out.sarif')))).toEqual(new Set(['packages/app/src/bad.js']));
    const annotations = (out.stdout + out.stderr).split('\n').filter(l => l.startsWith('::error') || l.startsWith('::warning'));
    expect(annotations.length).toBeGreaterThan(0);
    for (const a of annotations) expect(a).toContain('file=packages/app/src/bad.js,');
  }, 60000);
});

describe('annotation escaping', () => {
  it('escapes workflow-command data and properties', () => {
    const saved = process.env.GITHUB_ACTIONS;
    process.env.GITHUB_ACTIONS = 'true';
    let written = '';
    try {
      const result = {
        files: [{
          filePath: 'src/a,b:c.ts',
          errorCount: 1,
          warningCount: 0,
          issues: [{ ruleId: 'ai-guard/no-empty-catch', severity: 2, message: '100% sure\r\nnext %0A', line: 1, column: 1 }],
        }],
      } as unknown as RunResult;
      emitGitHubAnnotations(result, { write: (s: string) => { written += s; return true; } });
    } finally {
      if (saved === undefined) delete process.env.GITHUB_ACTIONS; else process.env.GITHUB_ACTIONS = saved;
    }
    expect(written).toBe('::error file=src/a%2Cb%3Ac.ts,line=1,col=1,title=ai-guard/no-empty-catch::100%25 sure%0D%0Anext %250A\n');
  });
});
