import fs from 'fs';
import path from 'path';
import { Linter } from 'eslint';
import { describe, it, expect } from 'vitest';
import plugin from '../../src/index';

const PRESETS = ['recommended', 'strict', 'security', 'agent'] as const;

describe('flat and legacy presets', () => {
  it('a preset works on its own as a flat config: `export default [aiGuard.configs.recommended]`', () => {
    const linter = new Linter({ configType: 'flat' });
    const messages = linter.verify(
      'try { run(); } catch (e) {}\n',
      [plugin.configs.recommended] as unknown as Linter.Config[],
      'app.js',
    );
    expect(messages.map((m) => m.ruleId)).toContain('ai-guard/no-empty-catch');
  });

  it.each(PRESETS)('%s: flat config registers the plugin as an object; legacy-%s keeps the eslintrc shape and the same rules', (name) => {
    const flat = plugin.configs[name];
    const legacy = plugin.configs[`legacy-${name}`];

    expect(flat.name).toBe(`ai-guard/${name}`);
    expect(flat.plugins?.['ai-guard']).toBe(plugin);
    // eslintrc requires `plugins` to be an array of names; flat config requires an object.
    expect(legacy.plugins).toEqual(['ai-guard']);
    expect(flat.rules).toEqual(legacy.rules);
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
