import { describe, it, expect } from 'vitest';
import {
  generateFlatConfig,
  isInvalidAiGuardConfig,
  repairInvalidFlatConfig,
  patchFlatConfig,
  switchFlatPreset,
  switchLegacyPreset,
} from '../../cli/utils/config-manager';

describe('cli config-manager flat config', () => {
  it('generates a valid flat config using plugin configs', () => {
    const text = generateFlatConfig('recommended');

    // The flat preset registers the plugin itself, so no `plugins` block is needed.
    expect(text).toContain("aiGuard.configs['flat/recommended'],");
    expect(text).not.toContain('aiGuard.default');
    expect(text).not.toContain('...aiGuard.recommended.rules');
  });

  it('repairs old invalid ai-guard flat config shapes', () => {
    const old = `
import aiGuard from 'eslint-plugin-ai-guard';

export default [
  {
    plugins: { 'ai-guard': aiGuard.default },
    rules: {
      ...aiGuard.recommended.rules,
    },
  },
];
`;

    expect(isInvalidAiGuardConfig(old)).toBe(true);

    const repaired = repairInvalidFlatConfig(old);

    expect(repaired).toContain("'ai-guard': aiGuard");
    expect(repaired).toContain('...aiGuard.configs.recommended.rules');
    expect(repaired).not.toContain('aiGuard.default');
    expect(repaired).not.toContain('...aiGuard.recommended.rules');
  });

  it('patches existing flat config using plugin configs', () => {
    const existing = `
import js from '@eslint/js';

export default [
  js.configs.recommended,
];
`;

    const patched = patchFlatConfig(existing, 'strict');

    expect(patched).toContain("import aiGuard from 'eslint-plugin-ai-guard';");
    expect(patched).toContain("aiGuard.configs['flat/strict'],");
  });

  it('switches preset in flat config from recommended to security', () => {
    const existing = generateFlatConfig('recommended');
    const switched = switchFlatPreset(existing, 'security');

    expect(switched).toContain("aiGuard.configs['flat/security'],");
    expect(switched).not.toContain('flat/recommended');
  });

  it('switches the preset in a flat config that spreads the rules', () => {
    const existing = `export default [{ plugins: { 'ai-guard': aiGuard }, rules: { ...aiGuard.configs.recommended.rules } }];`;
    const switched = switchFlatPreset(existing, 'strict');

    expect(switched).toContain('...aiGuard.configs.strict.rules');
    expect(switched).not.toContain('recommended');
  });

  it('switches preset in legacy config extends line', () => {
    const existing = `module.exports = {
  plugins: ['ai-guard'],
  extends: ['plugin:ai-guard/recommended'],
};`;
    const switched = switchLegacyPreset(existing, 'strict');

    // In 1.x the plain names are the eslintrc presets.
    expect(switched).toContain("'plugin:ai-guard/strict'");
    expect(switched).not.toContain('recommended');
  });

  it('keeps the legacy- alias when switching a legacy config that uses it', () => {
    const existing = `module.exports = { extends: ['plugin:ai-guard/legacy-recommended'] };`;
    const switched = switchLegacyPreset(existing, 'security');

    expect(switched).toContain("'plugin:ai-guard/legacy-security'");
  });
});
