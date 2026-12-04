/**
 * A file the scan could not parse was not checked. `run` and `changed` must
 * not report it as clean: they exit 2 (the same code as "scan did not run")
 * unless the user asked for report-only output with `--fail-on none`.
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync } from 'child_process';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { getRunExitCode, resolveExitCode, SCAN_NOT_RUN_EXIT_CODE } from '../../cli/commands/run';
import { getFailOnExitCode } from '../../cli/commands/changed';
import type { RunResult } from '../../cli/utils/eslint-runner';

vi.setConfig({ testTimeout: 60000 });

const cli = path.join(process.cwd(), 'dist', 'cli', 'index.js');

function makeResult(overrides: Partial<RunResult> = {}): RunResult {
  return {
    files: [], totalErrors: 0, totalWarnings: 0, totalIssues: 0, filesScanned: 2,
    ruleBreakdown: new Map(), topFiles: [], durationMs: 0, ecosystemIssues: [],
    parserErrors: [{ filePath: 'src/a.ts', message: 'Parsing error: Unexpected token :', line: 1 }],
    ignoredFiles: [], tsParserAvailable: false,
    ...overrides,
  };
}

describe('exit codes with parse failures', () => {
  it('run: exits 2 when a file could not be parsed', () => {
    expect(SCAN_NOT_RUN_EXIT_CODE).toBe(2);
    expect(getRunExitCode(makeResult())).toBe(2);
    for (const level of ['errors', 'high', 'medium', 'any']) {
      expect(resolveExitCode(makeResult(), level)).toBe(2);
    }
  });

  it('--fail-on none stays report-only', () => {
    expect(resolveExitCode(makeResult(), 'none')).toBe(0);
  });

  it('no parse failures: exit codes are unchanged', () => {
    expect(getRunExitCode(makeResult({ parserErrors: [] }))).toBe(0);
    expect(getRunExitCode(makeResult({ parserErrors: [], totalErrors: 1 }))).toBe(1);
  });

  it('changed: exits 2 when a changed file could not be parsed', () => {
    expect(getFailOnExitCode(makeResult(), 'high')).toBe(2);
    expect(getFailOnExitCode(makeResult(), 'none')).toBe(0);
  });
});

describe('ai-guard run on a file that does not parse', () => {
  let dir: string | null = null;
  afterEach(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); dir = null; });

  function project(): string {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ai-guard-parse-')));
    fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"parse-fixture","private":true}');
    fs.mkdirSync(path.join(dir, 'src'));
    fs.writeFileSync(path.join(dir, 'src', 'ok.js'), 'export const a = 1;\n');
    fs.writeFileSync(path.join(dir, 'src', 'broken.js'), 'export function f( {\n  try { g(); } catch (e) {}\n');
    return dir;
  }

  const run = (cwd: string, args: string[]): { status: number | null; out: string } => {
    const r = spawnSync(process.execPath, [cli, 'run', ...args], { cwd, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1', CI: '', GITHUB_ACTIONS: '' } });
    return { status: r.status, out: r.stdout + r.stderr };
  };

  it('human output: exits 2 and does not say the project is clean', () => {
    const r = run(project(), []);
    expect(r.status).toBe(2);
    expect(r.out).not.toContain('No AI issues found');
    expect(r.out).toContain('not checked');
  });

  it('JSON output: exits 2', () => {
    expect(run(project(), ['--json']).status).toBe(2);
  });

  it('--fail-on none: exits 0', () => {
    expect(run(project(), ['--fail-on', 'none']).status).toBe(0);
  });
});
