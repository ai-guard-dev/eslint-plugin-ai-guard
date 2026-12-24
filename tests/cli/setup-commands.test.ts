/**
 * `init`, `doctor`, `baseline` and `preset` run in-process against throwaway
 * projects. Other tests start the built CLI; these call the source directly, so
 * every branch that writes or repairs a user's ESLint config is measured.
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const prompts = vi.hoisted(() => ({ select: vi.fn(), confirm: vi.fn() }));
vi.mock('@inquirer/prompts', () => prompts);

import { registerBaselineCommand } from '../../cli/commands/baseline';
import { registerDoctorCommand } from '../../cli/commands/doctor';
import { registerInitCommand } from '../../cli/commands/init';
import { registerPresetCommand } from '../../cli/commands/preset';

vi.setConfig({ testTimeout: 60000 });

class Exit extends Error {
  constructor(readonly code: number) { super(`exit ${code}`); }
}

let dir: string;
let output: string;

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ai-guard-setup-')));
  output = '';
  const capture = (...args: unknown[]): void => { output += `${args.join(' ')}\n`; };
  vi.spyOn(process, 'cwd').mockReturnValue(dir);
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => { throw new Exit(code ?? 0); }) as never);
  vi.spyOn(console, 'log').mockImplementation(capture);
  vi.spyOn(console, 'error').mockImplementation(capture);
  vi.spyOn(console, 'warn').mockImplementation(capture);
});

afterEach(() => {
  vi.restoreAllMocks();
  prompts.select.mockReset();
  prompts.confirm.mockReset();
  fs.rmSync(dir, { recursive: true, force: true });
});

function write(file: string, content: string): void {
  const full = path.join(dir, file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}
const read = (file: string): string => fs.readFileSync(path.join(dir, file), 'utf8');
const exists = (file: string): boolean => fs.existsSync(path.join(dir, file));

/** Fake installed packages: enough for detection, and a plugin that ESLint can load. */
function installed(eslintVersion = '9.39.5'): void {
  write('package.json', '{"name":"demo","version":"2.0.0"}');
  write('node_modules/eslint/package.json', JSON.stringify({ name: 'eslint', version: eslintVersion }));
  write('node_modules/eslint-plugin-ai-guard/package.json', '{"name":"eslint-plugin-ai-guard","version":"1.4.12","main":"index.js"}');
  write('node_modules/eslint-plugin-ai-guard/index.js',
    "const c = { rules: {} };\nconst configs = {};\nfor (const p of ['recommended', 'strict', 'security', 'agent']) configs[p] = configs['flat/' + p] = c;\nmodule.exports = { rules: {}, configs };\n");
}

/** Runs a command and returns its exit code (null when it returned normally). */
async function run(register: (program: Command) => void, ...args: string[]): Promise<number | null> {
  const program = new Command();
  register(program);
  try {
    await program.parseAsync(args, { from: 'user' });
    return null;
  } catch (error) {
    if (error instanceof Exit) return error.code;
    throw error;
  }
}

describe('ai-guard init', () => {
  it('stops and names the missing packages, writing nothing', async () => {
    write('package.json', '{}');
    expect(await run(registerInitCommand, 'init', '--yes')).toBe(1);
    expect(output).toContain('npm install --save-dev eslint eslint-plugin-ai-guard');
    expect(fs.readdirSync(dir)).toEqual(['package.json']);
  });

  it('--dry-run previews a config without writing it', async () => {
    installed();
    expect(await run(registerInitCommand, 'init', '--dry-run')).toBe(0);
    expect(output).toContain('would create: eslint.config.mjs');
    expect(exists('eslint.config.mjs')).toBe(false);
  });

  it('--yes writes a flat config, a workflow and agent files', async () => {
    installed();
    expect(await run(registerInitCommand, 'init', '--yes', '--preset', 'strict')).toBeNull();
    expect(read('eslint.config.mjs')).toContain('eslint-plugin-ai-guard');
    expect(read('eslint.config.mjs')).toContain('strict');
    expect(read('.github/workflows/ai-guard.yml')).toContain('ai-guard changed');
    expect(read('CLAUDE.md')).toContain('ai-guard');
    expect(exists('.cursorrules')).toBe(true);
  });

  it('keeps an existing workflow and existing agent files', async () => {
    installed();
    write('.github/workflows/ai-guard.yml', 'name: mine\n');
    write('CLAUDE.md', '# mine\n');
    expect(await run(registerInitCommand, 'init', '--yes')).toBeNull();
    expect(read('.github/workflows/ai-guard.yml')).toBe('name: mine\n');
    expect(read('CLAUDE.md')).toBe('# mine\n');
    expect(exists('.cursorrules')).toBe(false);
  });

  it('asks before creating extra files, and a "no" creates none', async () => {
    installed();
    prompts.confirm.mockResolvedValue(false);
    expect(await run(registerInitCommand, 'init')).toBeNull();
    expect(prompts.confirm).toHaveBeenCalledTimes(2);
    expect(exists('eslint.config.mjs')).toBe(true);
    expect(exists('.github')).toBe(false);
    expect(exists('CLAUDE.md')).toBe(false);
  });

  it('patches an existing flat config after backing it up, and is idempotent', async () => {
    installed();
    const original = 'export default [\n  { rules: { semi: "error" } },\n];\n';
    write('eslint.config.mjs', original);
    expect(await run(registerInitCommand, 'init', '--yes')).toBeNull();
    const patched = read('eslint.config.mjs');
    expect(patched).toContain('ai-guard');
    expect(patched).toContain('semi');
    const backups = fs.readdirSync(dir).filter((f) => f.startsWith('eslint.config.mjs') && f !== 'eslint.config.mjs');
    expect(backups.map((f) => read(f))).toEqual([original]);

    output = '';
    expect(await run(registerInitCommand, 'init', '--yes')).toBeNull();
    expect(output).toContain('already present');
    expect(read('eslint.config.mjs')).toBe(patched);
  });

  it('migrates a legacy config on ESLint 9 and keeps it as a backup', async () => {
    installed();
    write('.eslintrc.json', '{"rules":{"semi":"error"}}');
    expect(await run(registerInitCommand, 'init', '--yes')).toBeNull();
    expect(output).toContain('requires flat config');
    expect(exists('eslint.config.mjs')).toBe(true);
    expect(exists('.eslintrc.json')).toBe(false);
    expect(read('.eslintrc.json.bak')).toContain('semi');
  });

  it('--dry-run leaves a legacy config in place', async () => {
    installed();
    write('.eslintrc.json', '{"rules":{}}');
    expect(await run(registerInitCommand, 'init', '--dry-run')).toBe(0);
    expect(output).toContain('would rename .eslintrc.json');
    expect(exists('.eslintrc.json')).toBe(true);
  });
});

describe('ai-guard doctor', () => {
  it('fails with a fix for each missing piece in an empty project', async () => {
    write('package.json', '{}');
    expect(await run(registerDoctorCommand, 'doctor')).toBe(1);
    expect(output).toContain('npm install --save-dev eslint');
    expect(output).toContain('No eslint.config.* or .eslintrc.* found');
    expect(output).toContain('Install missing packages first');
  });

  it('reports a legacy config that ESLint 9 would ignore', async () => {
    installed();
    write('.eslintrc.json', '{"plugins":["ai-guard"]}');
    expect(await run(registerDoctorCommand, 'doctor')).toBe(1);
    expect(output).toContain('requires flat config');
    expect(output).toContain('to generate the correct config');
  });

  it('reports a config that does not use the plugin', async () => {
    installed();
    write('eslint.config.mjs', 'export default [];\n');
    expect(await run(registerDoctorCommand, 'doctor')).toBe(1);
    expect(output).toContain('ai-guard plugin not found in eslint.config.mjs');
  });

  it('reports a config that ESLint cannot load', async () => {
    installed();
    write('eslint.config.mjs', '// ai-guard\nexport default [{ rules: { semi: "nonsense" } }];\n');
    expect(await run(registerDoctorCommand, 'doctor')).toBe(1);
  });

  it('finds an AI Guard workflow', async () => {
    installed();
    write('.github/workflows/lint.yml', 'run: npx ai-guard run\n');
    await run(registerDoctorCommand, 'doctor');
    expect(output).toContain('ai-guard workflow found');
  });
});

describe('ai-guard baseline', () => {
  const EMPTY_CATCH = 'export function legacy() {\n  try { run(); } catch (e) {}\n}\n';

  it.each([
    [['baseline', 'destroy'], 'Unknown baseline action'],
    [['baseline', '--mode', 'loose'], 'Invalid --mode'],
    [['baseline', '--preset', 'nope'], 'Unknown preset'],
    [['baseline', 'check', '--fail-on', 'nope'], 'Invalid --fail-on'],
    [['baseline', 'check'], 'No baseline found'],
  ])('%j is refused', async (args, message) => {
    expect(await run(registerBaselineCommand, ...args)).toBe(1);
    expect(output).toContain(message);
    expect(exists('.ai-guard-baseline.json')).toBe(false);
  });

  it('refuses to check against a damaged baseline', async () => {
    write('.ai-guard-baseline.json', '{ not json');
    expect(await run(registerBaselineCommand, 'baseline', 'check')).toBe(1);
    expect(output).toContain('is invalid');
    expect(read('.ai-guard-baseline.json')).toBe('{ not json');
  });

  it('creates a baseline, passes while unchanged and fails on a new finding', async () => {
    write('src/legacy.js', EMPTY_CATCH);
    expect(await run(registerBaselineCommand, 'baseline', 'create')).toBeNull();
    expect(JSON.parse(read('.ai-guard-baseline.json')).totalIssues).toBe(1);

    expect(await run(registerBaselineCommand, 'baseline', 'check')).toBe(0);
    expect(output).toContain('No new issues since baseline');

    write('src/added.js', 'eval(userInput);\n');
    output = '';
    expect(await run(registerBaselineCommand, 'baseline', 'check')).toBe(1);
    expect(output).toContain('no-eval-dynamic');
    expect(output).not.toContain('no-empty-catch');

    expect(await run(registerBaselineCommand, 'baseline', 'check', '--fail-on', 'none')).toBe(0);
    output = '';
    expect(await run(registerBaselineCommand, 'baseline', 'check', '--json')).toBe(1);
    expect(JSON.parse(output)).toMatchObject({ action: 'check', newIssues: 1, matched: 1 });
  });
});

describe('ai-guard preset', () => {
  it('creates a flat config with the chosen preset', async () => {
    installed();
    prompts.select.mockResolvedValue('security');
    await run(registerPresetCommand, 'preset');
    expect(read('eslint.config.mjs')).toContain('security');
    expect(output).toContain('Preset Details');
  });

  it('switches the preset of an existing config and keeps a backup', async () => {
    installed();
    prompts.select.mockResolvedValue('recommended');
    await run(registerPresetCommand, 'preset');
    const before = read('eslint.config.mjs');
    prompts.select.mockResolvedValue('strict');
    await run(registerPresetCommand, 'preset');
    expect(read('eslint.config.mjs')).toContain('strict');
    const backups = fs.readdirSync(dir).filter((f) => f.startsWith('eslint.config.mjs') && f !== 'eslint.config.mjs');
    expect(backups.map((f) => read(f))).toContain(before);
  });
});
