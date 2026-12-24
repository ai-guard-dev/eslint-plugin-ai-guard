/**
 * `run`, `changed`, `integrity` and `scan-agent-config` in-process, in throwaway
 * Git repositories: exit codes, output formats and refused options. The built
 * CLI is covered elsewhere; these tests make the command code itself measurable.
 */

import fs from 'fs';
import path from 'path';
import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerChangedCommand } from '../../cli/commands/changed';
import { registerIntegrityCommand } from '../../cli/commands/integrity';
import { registerRunCommand } from '../../cli/commands/run';
import { registerScanAgentConfigCommand } from '../../cli/commands/scan-agent-config';
import { createTempRepo, type TempRepo } from '../helpers/git-repo';

vi.setConfig({ testTimeout: 60000, hookTimeout: 60000 });

const EMPTY_CATCH = 'export function legacy() {\n  try { run(); } catch (e) {}\n}\n';
const TEST = "it('adds', () => {\n  expect(add(1, 2)).toBe(3);\n});\n";

class Exit extends Error {
  constructor(readonly code: number) { super(`exit ${code}`); }
}

let repo: TempRepo;
let output: string;

beforeEach(() => {
  repo = createTempRepo({ 'package.json': '{"name":"demo"}', 'src/clean.js': 'export const one = 1;\n', 'tests/add.test.js': TEST });
  output = '';
  const capture = (...args: unknown[]): void => { output += `${args.join(' ')}\n`; };
  const captureRaw = ((chunk: unknown) => { output += String(chunk); return true; }) as never;
  vi.spyOn(process, 'cwd').mockReturnValue(repo.dir);
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => { throw new Exit(code ?? 0); }) as never);
  vi.spyOn(process.stdout, 'write').mockImplementation(captureRaw);
  vi.spyOn(process.stderr, 'write').mockImplementation(captureRaw);
  vi.spyOn(console, 'log').mockImplementation(capture);
  vi.spyOn(console, 'error').mockImplementation(capture);
  vi.spyOn(console, 'warn').mockImplementation(capture);
  // The suite itself runs in GitHub Actions; these tests describe a local run unless they say otherwise.
  for (const name of ['CI', 'GITHUB_ACTIONS', 'GITHUB_BASE_REF', 'GITHUB_WORKSPACE', 'GITHUB_STEP_SUMMARY', 'GITHUB_OUTPUT', 'SARIF_RESULTS_PATH']) {
    vi.stubEnv(name, undefined);
  }
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  repo.cleanup();
});

const file = (name: string): string => path.join(repo.dir, name);
const read = (name: string): string => fs.readFileSync(file(name), 'utf8');

async function run(register: (program: Command) => void, ...args: string[]): Promise<number | null> {
  const program = new Command();
  register(program);
  output = '';
  try {
    await program.parseAsync(args, { from: 'user' });
    return null;
  } catch (error) {
    if (error instanceof Exit) return error.code;
    throw error;
  }
}

describe('ai-guard run', () => {
  it('passes a clean project', async () => {
    expect(await run(registerRunCommand, 'run')).toBe(0);
    expect(output).toContain('No AI issues found');
  });

  it('lists findings and fails with --strict', async () => {
    repo.write('src/legacy.js', EMPTY_CATCH);
    expect(await run(registerRunCommand, 'run', '--strict')).toBe(1);
    expect(output).toContain('no-empty-catch');
    expect(output).toContain('legacy.js');
    expect(await run(registerRunCommand, 'run', '--strict', '--verbose')).toBe(1);
    expect(output).toContain('legacy.js');
    expect(await run(registerRunCommand, 'run', '--strict', '--fail-on', 'none')).toBe(0);
  });

  it('--max-warnings turns warnings into a failure', async () => {
    // A warning, not an error, in the recommended preset.
    repo.write('src/query.js', 'export const find = (db, id) => db.query("SELECT * FROM users WHERE id = " + id);\n');
    expect(await run(registerRunCommand, 'run', '--fail-on', 'errors')).toBe(0);
    expect(await run(registerRunCommand, 'run', '--fail-on', 'errors', '--max-warnings', '0')).toBe(1);
  });

  it('--json writes only JSON', async () => {
    repo.write('src/legacy.js', EMPTY_CATCH);
    expect(await run(registerRunCommand, 'run', '--strict', '--json')).toBe(1);
    const result = JSON.parse(output);
    expect(result.totalIssues).toBeGreaterThan(0);
    expect(JSON.stringify(result.files)).toContain('ai-guard/no-empty-catch');
  });

  it('--sarif writes only SARIF, or a file with --sarif-output', async () => {
    repo.write('src/legacy.js', EMPTY_CATCH);
    await run(registerRunCommand, 'run', '--sarif');
    expect(JSON.parse(output).runs[0].results).toHaveLength(1);
    await run(registerRunCommand, 'run', '--sarif', '--sarif-output', file('out.sarif'));
    const sarif = JSON.parse(read('out.sarif'));
    expect(sarif.runs[0].results[0].locations[0].physicalLocation.artifactLocation.uri).toBe('src/legacy.js');
  });

  it.each([
    [['--preset', 'nope'], "Unknown preset 'nope'"],
    [['--max-warnings', '-1'], 'non-negative integer'],
    [['--inline-suppressions', 'nope'], "Unknown --inline-suppressions 'nope'"],
  ])('refuses %j', async (args, message) => {
    expect(await run(registerRunCommand, 'run', ...args)).toBe(1);
    expect(output).toContain(message);
  });
});

describe('ai-guard changed', () => {
  it('has nothing to scan when nothing changed', async () => {
    expect(await run(registerChangedCommand, 'changed')).toBe(0);
  });

  it('reports the changed file and not older findings', async () => {
    repo.write('src/legacy.js', EMPTY_CATCH);
    repo.commit('old finding');
    repo.write('src/added.js', 'eval(userInput);\n');
    expect(await run(registerChangedCommand, 'changed', '--strict')).toBe(1);
    expect(output).toContain('no-eval-dynamic');
    expect(output).not.toContain('no-empty-catch');
  });

  it('--staged reads the index only', async () => {
    repo.write('src/staged.js', 'eval(userInput);\n');
    repo.git('add', 'src/staged.js');
    repo.write('src/unstaged.js', EMPTY_CATCH);
    expect(await run(registerChangedCommand, 'changed', '--staged', '--strict', '--json')).toBe(1);
    expect(output).toContain('staged.js');
    expect(output).not.toContain('unstaged.js');
  });

  it('compares a branch with its base', async () => {
    repo.git('checkout', '-q', '-b', 'feature');
    repo.write('src/added.js', 'eval(userInput);\n');
    repo.commit('feature');
    expect(await run(registerChangedCommand, 'changed', '--base', 'master', '--strict')).toBe(1);
    expect(output).toContain('added.js');
  });

  it('--integrity enforce fails on a skipped test', async () => {
    repo.write('tests/add.test.js', TEST.replace('it(', 'it.skip('));
    expect(await run(registerChangedCommand, 'changed', '--integrity', 'enforce')).toBe(1);
    expect(output).toContain('integrity-test');
  });

  it('writes a step summary and SARIF file in GitHub Actions', async () => {
    vi.stubEnv('GITHUB_ACTIONS', 'true');
    vi.stubEnv('GITHUB_WORKSPACE', repo.dir);
    vi.stubEnv('GITHUB_BASE_REF', 'master');
    vi.stubEnv('GITHUB_STEP_SUMMARY', file('summary.md'));
    vi.stubEnv('GITHUB_OUTPUT', file('outputs.txt'));
    repo.git('checkout', '-q', '-b', 'feature');
    repo.write('src/added.js', 'eval(userInput);\n');
    repo.commit('feature');
    expect(await run(registerChangedCommand, 'changed', '--pr', '--strict', '--sarif', '--sarif-output', file('out.sarif'))).toBe(1);
    expect(read('summary.md')).toContain('AI Guard');
    expect(JSON.parse(read('out.sarif')).runs[0].results).toHaveLength(1);
  });

  it.each([
    [['--integrity', 'nope'], "Unknown --integrity 'nope'"],
    [['--inline-suppressions', 'nope'], "Unknown --inline-suppressions 'nope'"],
    [['--preset', 'nope'], "Unknown preset 'nope'"],
  ])('refuses %j', async (args, message) => {
    expect(await run(registerChangedCommand, 'changed', ...args)).toBe(1);
    expect(output).toContain(message);
  });
});

describe('ai-guard integrity', () => {
  const skipTest = (): void => repo.write('tests/add.test.js', TEST.replace('it(', 'it.skip('));

  it('reports a skipped test, and fails only with --enforce', async () => {
    skipTest();
    expect(await run(registerIntegrityCommand, 'integrity')).toBe(0);
    expect(output).toContain('tests/add.test.js');
    expect(await run(registerIntegrityCommand, 'integrity', '--enforce')).toBe(1);
  });

  it('writes JSON and SARIF', async () => {
    skipTest();
    expect(await run(registerIntegrityCommand, 'integrity', '--json')).toBe(0);
    expect(output).toContain('integrity-');
    JSON.parse(output);
    await run(registerIntegrityCommand, 'integrity', '--sarif', '--sarif-output', file('out.sarif'));
    expect(JSON.parse(read('out.sarif')).runs[0].results.length).toBeGreaterThan(0);
  });

  it('accepts a finding explicitly, which then no longer fails', async () => {
    skipTest();
    expect(await run(registerIntegrityCommand, 'integrity', '--accept', 'zzz')).toBe(2);
    expect(await run(registerIntegrityCommand, 'integrity', '--accept', 'all')).toBe(0);
    expect(output).toContain('Accepted 1 finding');
    expect(await run(registerIntegrityCommand, 'integrity', '--enforce')).toBe(0);
  });

  it('refuses to accept findings in CI', async () => {
    vi.stubEnv('CI', 'true');
    skipTest();
    expect(await run(registerIntegrityCommand, 'integrity', '--accept', 'all')).toBe(2);
    expect(output).toContain('disabled in CI');
    expect(fs.existsSync(file('.ai-guard-baseline.json'))).toBe(false);
  });

  it('writes the summary and counts in GitHub Actions', async () => {
    vi.stubEnv('GITHUB_ACTIONS', 'true');
    vi.stubEnv('GITHUB_STEP_SUMMARY', file('summary.md'));
    vi.stubEnv('GITHUB_OUTPUT', file('outputs.txt'));
    skipTest();
    await run(registerIntegrityCommand, 'integrity');
    expect(read('summary.md')).toContain('Check Integrity');
    expect(read('outputs.txt')).toContain('integrity-high-count=1');
  });

  it.each([
    [['--staged', '--base', 'master'], 'cannot be combined'],
    [['--pr'], 'needs GITHUB_BASE_REF'],
  ])('refuses %j', async (args, message) => {
    expect(await run(registerIntegrityCommand, 'integrity', ...args)).toBe(2);
    expect(output).toContain(message);
  });

  it('exits 2, not clean, when the base does not exist', async () => {
    expect(await run(registerIntegrityCommand, 'integrity', '--base', 'no-such-branch')).toBe(2);
  });
});

describe('ai-guard scan-agent-config', () => {
  it('says so when there is nothing to scan', async () => {
    await run(registerScanAgentConfigCommand, 'scan-agent-config');
    expect(output).toContain('No agent instruction or MCP config files found');
  });

  it('reports an unpinned MCP server and locks it on request', async () => {
    repo.write('.mcp.json', JSON.stringify({ mcpServers: { demo: { command: 'npx', args: ['-y', 'some-server'] } } }));
    await run(registerScanAgentConfigCommand, 'scan-agent-config');
    expect(output).toContain('demo');
    expect(output).toContain('unpinned');
    await run(registerScanAgentConfigCommand, 'scan-agent-config', '--update-lock');
    expect(output).toContain('1 approved server fingerprint');
    await run(registerScanAgentConfigCommand, 'scan-agent-config', '--json');
    expect(JSON.parse(output).servers).toHaveLength(1);
  });
});
