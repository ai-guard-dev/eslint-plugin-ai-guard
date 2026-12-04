/**
 * Check integrity for projects linted with Oxlint: weakened `.oxlintrc.json`
 * and `oxlint.config.*` files, and `oxlint-disable` comments.
 */

import { describe, it, expect, afterEach, vi } from 'vitest';
import { createTempRepo, type TempRepo } from '../helpers/git-repo';
import { analyzeIntegrity } from '../../cli/utils/integrity/engine';
import type { IntegrityFinding } from '../../cli/utils/integrity/types';

vi.setConfig({ testTimeout: 60000, hookTimeout: 60000 });

let repo: TempRepo | null = null;
afterEach(() => { repo?.cleanup(); repo = null; });

async function change(file: string, base: string, head: string): Promise<IntegrityFinding[]> {
  repo = createTempRepo({ [file]: base });
  repo.write(file, head);
  return (await analyzeIntegrity({ cwd: repo.dir })).findings;
}

const ids = (fs: IntegrityFinding[]): string[] => fs.map((f) => `${f.tier}:${f.ruleId.replace('ai-guard/integrity-', '')}`).sort();

const RC = JSON.stringify({
  jsPlugins: ['eslint-plugin-ai-guard'],
  categories: { correctness: 'error' },
  rules: { 'no-debugger': 'error', eqeqeq: 'deny', 'ai-guard/no-empty-catch': 'error' },
}, null, 2);

describe('.oxlintrc.json', () => {
  it('reports a rule turned off', async () => {
    const f = await change('.oxlintrc.json', RC, RC.replace('"no-debugger": "error"', '"no-debugger": "off"'));
    expect(ids(f)).toEqual(['high:oxlint-config-weakened']);
    expect(f[0].message).toContain('Oxlint rule `no-debugger`');
  });

  it('understands Oxlint severities (deny / allow)', async () => {
    expect(ids(await change('.oxlintrc.json', RC, RC.replace('"eqeqeq": "deny"', '"eqeqeq": "allow"')))).toEqual(['high:oxlint-config-weakened']);
  });

  it('reports a lowered category', async () => {
    const f = await change('.oxlintrc.json', RC, RC.replace('"correctness": "error"', '"correctness": "off"'));
    expect(ids(f)).toEqual(['high:oxlint-config-weakened']);
    expect(f[0].message).toContain('category `correctness`');
  });

  it('reports AI Guard removed from jsPlugins', async () => {
    const head = RC.replace('"eslint-plugin-ai-guard"', '"other-plugin"').replace(/,\s*"ai-guard\/no-empty-catch": "error"/, '');
    expect(ids(await change('.oxlintrc.json', RC, head))).toContain('high:oxlint-config-weakened');
  });

  it('reports new ignorePatterns as advisory', async () => {
    const head = RC.replace('{', '{\n  "ignorePatterns": ["src/**"],');
    expect(ids(await change('.oxlintrc.json', RC, head))).toEqual(['advisory:oxlint-config-weakened']);
  });

  it('does not report a stricter config', async () => {
    expect(await change('.oxlintrc.json', RC, RC.replace('"no-debugger": "error"', '"no-debugger": "error",\n    "no-console": "warn"'))).toEqual([]);
  });
});

describe('oxlint.config.ts', () => {
  const CONFIG = 'import { defineConfig } from "oxlint";\nexport default defineConfig({\n  jsPlugins: ["eslint-plugin-ai-guard"],\n  rules: { "ai-guard/no-floating-promise": "error", "no-debugger": "error" },\n});\n';

  it('reports an AI Guard rule turned off', async () => {
    const f = await change('oxlint.config.ts', CONFIG, CONFIG.replace('"ai-guard/no-floating-promise": "error"', '"ai-guard/no-floating-promise": "off"'));
    expect(ids(f)).toEqual(['high:oxlint-config-weakened']);
  });

  it('reports a rule turned off in an override as advisory', async () => {
    const head = CONFIG.replace('  rules:', '  overrides: [{ files: ["src/**"], rules: { "no-debugger": "off" } }],\n  rules:');
    expect(ids(await change('oxlint.config.ts', CONFIG, head))).toEqual(['advisory:oxlint-config-weakened']);
  });
});

describe('oxlint-disable comments', () => {
  it('reports a blanket oxlint-disable without a reason', async () => {
    const f = await change('src/a.ts', 'export const a = 1;\n', '/* oxlint-disable */\nexport const a = 1;\n');
    expect(ids(f)).toEqual(['high:lint-suppression']);
    expect(f[0].message).toContain('all Oxlint rules');
  });

  it('reports a targeted oxlint-disable-next-line with a reason as advisory', async () => {
    const f = await change('src/a.ts', 'export const a = 1;\n', 'export const a = 1;\n// oxlint-disable-next-line no-console -- debug output for the CLI\nconsole.log(a);\n');
    expect(ids(f)).toEqual(['advisory:lint-suppression']);
  });

  it('reports an oxlint-disable-line for an AI Guard rule without a reason', async () => {
    const f = await change('src/a.ts', 'export async function a() {}\n', 'export async function a() {}\na(); // oxlint-disable-line ai-guard/no-floating-promise\n');
    expect(ids(f)).toEqual(['high:lint-suppression']);
  });

  it('does not report a moved directive', async () => {
    const base = '// oxlint-disable-next-line no-console -- cli\nconsole.log(1);\nexport const a = 1;\n';
    expect(await change('src/a.ts', base, `export const a = 1;\n${base.split('\n').slice(0, 2).join('\n')}\n`)).toEqual([]);
  });
});
