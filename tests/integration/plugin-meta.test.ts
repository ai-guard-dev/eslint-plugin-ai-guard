import fs from 'fs';
import path from 'path';
import { Linter } from 'eslint';
import { describe, it, expect } from 'vitest';
import plugin, { recommended } from '../../src/index';

const PRESETS = ['recommended', 'strict', 'security', 'agent'] as const;

describe('flat and legacy presets', () => {
  it("a flat preset works on its own: `export default [aiGuard.configs['flat/recommended']]`", () => {
    const linter = new Linter({ configType: 'flat' });
    const messages = linter.verify(
      'try { run(); } catch (e) {}\n',
      [plugin.configs['flat/recommended']] as unknown as Linter.Config[],
      'app.js',
    );
    expect(messages.map((m) => m.ruleId)).toContain('ai-guard/no-empty-catch');
  });

  it.each(PRESETS)('%s: the plain name keeps the 1.x eslintrc shape; flat/%s registers the plugin as an object; legacy-%s is an alias', (name) => {
    const legacy = plugin.configs[name];
    const flat = plugin.configs[`flat/${name}`];

    // eslintrc requires `plugins` to be an array of names; flat config requires an object.
    expect(legacy.plugins).toEqual(['ai-guard']);
    expect(flat.name).toBe(`ai-guard/${name}`);
    expect(flat.plugins?.['ai-guard']).toBe(plugin);
    expect(flat.rules).toEqual(legacy.rules);
    expect(plugin.configs[`legacy-${name}`]).toBe(legacy);
  });

  it('keeps the named exports as the 1.x eslintrc presets', () => {
    expect(recommended).toBe(plugin.configs.recommended);
    expect(recommended.plugins).toEqual(['ai-guard']);
  });

  it('keeps `...aiGuard.configs.recommended.rules` working for existing flat setups', () => {
    const linter = new Linter({ configType: 'flat' });
    const messages = linter.verify(
      'try { run(); } catch (e) {}\n',
      [{ plugins: { 'ai-guard': plugin }, rules: { ...plugin.configs.recommended.rules } }] as unknown as Linter.Config[],
      'app.js',
    );
    expect(messages.map((m) => m.ruleId)).toContain('ai-guard/no-empty-catch');
  });
});

describe('plugin metadata', () => {
  it('keeps meta.name and meta.version aligned with package.json', () => {
    const pkgPath = path.join(process.cwd(), 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
      name: string;
      version: string;
    };

    expect(plugin.meta.name).toBe(pkg.name);
    expect(plugin.meta.version).toBe(pkg.version);
  });
});

describe('plugin configurations', () => {
  it('exports agent config with exactly 8 error rules', () => {
    expect(plugin.configs).toHaveProperty('agent');
    
    const agentConfig = plugin.configs.agent;
    expect(agentConfig).toBeDefined();
    
    if (agentConfig && typeof agentConfig === 'object' && 'rules' in agentConfig) {
      const rules = agentConfig.rules as Record<string, string>;
      expect(Object.keys(rules)).toHaveLength(8);
      
      const expectedRules = [
        'ai-guard/no-hardcoded-secret',
        'ai-guard/no-eval-dynamic',
        'ai-guard/no-empty-catch',
        'ai-guard/no-sql-string-concat',
        'ai-guard/no-floating-promise',
        'ai-guard/no-client-exposed-secret',
        'ai-guard/no-invisible-unicode',
        'ai-guard/no-undeclared-import',
      ];
      
      expectedRules.forEach(rule => {
        expect(rules[rule]).toBe('error');
      });
    } else {
      throw new Error('agent config rules not found');
    }
  });
});
