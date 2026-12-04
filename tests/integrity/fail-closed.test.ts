/**
 * Check integrity must never report "clean" for files it could not read.
 * A TypeScript test file without a working TypeScript parser (parser not
 * installed, or TypeScript 7, which typescript-eslint 8 refuses to load) or a
 * changed file that no longer parses cannot be compared, so enforce mode
 * exits 2 ("could not run") instead of 0.
 */

import fs from 'fs';
import path from 'path';
import { spawnSync } from 'child_process';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { createTempRepo, type TempRepo } from '../helpers/git-repo';
import { analyzeIntegrity } from '../../cli/utils/integrity/engine';
import { setTsParserLoaderForTesting } from '../../cli/utils/integrity/js-facts';
import { integrityExitCode, type IntegrityReport } from '../../cli/utils/integrity/types';
import { integrityTextLines } from '../../cli/utils/integrity/report';

vi.setConfig({ testTimeout: 60000, hookTimeout: 60000 });

const cli = path.join(process.cwd(), 'dist', 'cli', 'index.js');
const TS_TESTS = "it('adds', (): void => { expect(add(1, 2)).toBe(3); });\nit('totals', (): void => { expect(total()).toBe(3); });\n";
const JS_TESTS = "it('adds', () => { expect(add(1, 2)).toBe(3); });\nit('totals', () => { expect(total()).toBe(3); });\n";

let repo: TempRepo | null = null;
afterEach(() => {
  repo?.cleanup();
  repo = null;
  setTsParserLoaderForTesting(null);
});

function runCli(r: TempRepo, args: string[]): { status: number | null; out: string } {
  const res = spawnSync(process.execPath, [cli, ...args], {
    cwd: r.dir, encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1', GITHUB_BASE_REF: '', CI: '', GITHUB_ACTIONS: '', GITHUB_STEP_SUMMARY: '', GITHUB_OUTPUT: '' },
  });
  return { status: res.status, out: res.stdout + res.stderr };
}

function report(errors: IntegrityReport['errors']): IntegrityReport {
  return { base: { ref: 'HEAD', commit: 'abc', head: 'working-tree' }, filesAnalyzed: 1, findings: [], accepted: 0, errors };
}

describe('TypeScript parser unavailable', () => {
  it('marks the report incomplete when the parser is not installed', async () => {
    setTsParserLoaderForTesting(() => null);
    repo = createTempRepo({ 'src/cart.test.ts': TS_TESTS });
    repo.write('src/cart.test.ts', TS_TESTS.replace("it('adds'", "it.skip('adds'"));
    const r = await analyzeIntegrity({ cwd: repo.dir });
    const err = r.errors.find((e) => e.code === 'PARSER_UNAVAILABLE');
    expect(err?.incomplete).toBe(true);
    expect(err?.file).toBe('src/cart.test.ts');
  });

  it('passes on why the parser failed to load (TypeScript 7)', async () => {
    setTsParserLoaderForTesting(() => {
      throw new Error('typescript-eslint does not support TS 7.0.');
    });
    repo = createTempRepo({ 'src/cart.test.ts': TS_TESTS });
    repo.write('src/cart.test.ts', TS_TESTS.replace("it('adds'", "it.skip('adds'"));
    const r = await analyzeIntegrity({ cwd: repo.dir });
    const err = r.errors.find((e) => e.code === 'PARSER_UNAVAILABLE');
    expect(err?.incomplete).toBe(true);
    expect(err?.message).toContain('typescript-eslint does not support TS 7.0');
  });

  it('enforce mode exits 2 on an incomplete report; report mode still exits 0', () => {
    const errors = [{ code: 'PARSER_UNAVAILABLE', message: 'head: PARSER_UNAVAILABLE', file: 'a.test.ts', incomplete: true }];
    expect(integrityExitCode({ mode: 'enforce', report: report(errors) })).toBe(2);
    expect(integrityExitCode({ mode: 'report', report: report(errors) })).toBe(0);
    // Notes that do not leave files unchecked keep the old behaviour.
    expect(integrityExitCode({ mode: 'enforce', report: report([{ code: 'RESOURCE_LIMIT', message: 'x' }]) })).toBe(0);
  });

  it('says plainly that files were not checked, instead of "No weakened checks found"', () => {
    const errors = [{ code: 'PARSER_UNAVAILABLE', message: 'head: PARSER_UNAVAILABLE: install @typescript-eslint/parser', file: 'a.test.ts', incomplete: true }];
    const text = integrityTextLines({ mode: 'enforce', report: report(errors) }).join('\n');
    expect(text).not.toContain('No weakened checks found');
    expect(text).toMatch(/1 file\(s\) could not be analyzed/);
  });
});

describe('changed files that no longer parse', () => {
  it('CLI: a test file broken by the change fails enforce mode with exit 2', () => {
    repo = createTempRepo({ 'src/cart.test.js': JS_TESTS });
    repo.write('src/cart.test.js', "it.skip('adds', () => { expect(add(1, 2)).toBe(3); });\nit('totals', () => {\n");
    const enforce = runCli(repo, ['integrity', '--enforce']);
    expect(enforce.status).toBe(2);
    expect(enforce.out).toContain('could not be analyzed');
    expect(enforce.out).not.toContain('No weakened checks found');
    expect(runCli(repo, ['integrity']).status).toBe(0);
  });

  it('a base file that did not parse, fixed by the change, is not a failure', async () => {
    repo = createTempRepo({ 'src/cart.test.js': "it('adds', () => {\n" });
    repo.write('src/cart.test.js', JS_TESTS);
    const r = await analyzeIntegrity({ cwd: repo.dir });
    expect(r.errors.filter((e) => e.incomplete)).toEqual([]);
    expect(integrityExitCode({ mode: 'enforce', report: r })).toBe(0);
  });

  it('JSON output marks the report incomplete', () => {
    repo = createTempRepo({ 'src/cart.test.js': JS_TESTS });
    repo.write('src/cart.test.js', "it('adds', () => {\n");
    const res = runCli(repo, ['integrity', '--enforce', '--json']);
    expect(res.status).toBe(2);
    const json = JSON.parse(res.out.slice(res.out.indexOf('{'), res.out.lastIndexOf('}') + 1)) as { complete?: boolean };
    expect(json.complete).toBe(false);
  });
});

it('the built CLI exists (run `npm run build` first)', () => {
  expect(fs.existsSync(cli)).toBe(true);
});
