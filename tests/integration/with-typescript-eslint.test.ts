import { Linter } from 'eslint';
import { describe, it, expect } from 'vitest';
import plugin from '../../src/index';

// Each line trips one of the rules typescript-eslint's type-aware rules cover,
// plus an empty catch that only AI Guard reports.
const CODE = [
  'async function save() {}',
  'async function noAwait() { return 1; }',
  'async function f() { return await save(); }',
  'save();',
  'try { save(); } catch (e) {}',
].join('\n');

const OVERLAPPING = ['ai-guard/no-floating-promise', 'ai-guard/no-async-without-await', 'ai-guard/no-redundant-await'];

describe("configs['with-typescript-eslint']", () => {
  it('the preset alone reports the overlapping rules', () => {
    const linter = new Linter({ configType: 'flat' });
    const ids = linter.verify(CODE, [plugin.configs['flat/strict']] as unknown as Linter.Config[], 'app.js').map((m) => m.ruleId);
    for (const id of OVERLAPPING) expect(ids).toContain(id);
  });

  it('after a flat preset, turns off only the overlapping rules', () => {
    const linter = new Linter({ configType: 'flat' });
    const config = [plugin.configs['flat/strict'], plugin.configs['flat/with-typescript-eslint']] as unknown as Linter.Config[];
    const ids = linter.verify(CODE, config, 'app.js').map((m) => m.ruleId);
    for (const id of OVERLAPPING) expect(ids).not.toContain(id);
    expect(ids).toContain('ai-guard/no-empty-catch');
  });

  it('the plain name is rules-only, so it also works as a flat config entry', () => {
    const linter = new Linter({ configType: 'flat' });
    const config = [plugin.configs['flat/strict'], plugin.configs['with-typescript-eslint']] as unknown as Linter.Config[];
    const ids = linter.verify(CODE, config, 'app.js').map((m) => m.ruleId);
    for (const id of OVERLAPPING) expect(ids).not.toContain(id);
    expect(Object.keys(plugin.configs['with-typescript-eslint'])).toEqual(['rules']);
  });

  it('works in eslintrc after a preset', () => {
    const linter = new Linter({ configType: 'eslintrc' });
    linter.defineRules(Object.fromEntries(Object.entries(plugin.rules).map(([n, r]) => [`ai-guard/${n}`, r])) as never);
    const merged = {
      ...plugin.configs.strict,
      parserOptions: { ecmaVersion: 2022, sourceType: 'module' as const },
      rules: { ...plugin.configs.strict.rules, ...plugin.configs['with-typescript-eslint'].rules },
    };
    delete (merged as { plugins?: unknown }).plugins;
    const ids = linter.verify(CODE, merged as never, 'app.js').map((m) => m.ruleId);
    for (const id of OVERLAPPING) expect(ids).not.toContain(id);
    expect(ids).toContain('ai-guard/no-empty-catch');
  });
});
