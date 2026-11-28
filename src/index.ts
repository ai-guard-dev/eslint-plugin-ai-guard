import type { TSESLint } from '@typescript-eslint/utils';
import { allRules } from './rules';
import legacyRecommended from './configs/recommended';
import legacyStrict from './configs/strict';
import legacySecurity from './configs/security';
import legacyAgent from './configs/agent';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import path from 'path';

// Safely read version in both CJS and ESM environments
let pkgVersion = '1.4.7'; // Fallback (keep in sync with package.json)
try {
  // Use createRequire combined with import.meta.url for ESM compatibility
  const require_ = typeof require !== 'undefined' ? require : createRequire(import.meta.url);

  // Calculate path relative to the current file
  const isESM = typeof __dirname === 'undefined';
  const dirname = isESM ? path.dirname(fileURLToPath(import.meta.url)) : __dirname;

  // Find package.json (works for both src/index.ts and dist/index.js/mjs)
  const pkgPath = path.resolve(dirname, dirname.endsWith('src') ? '../package.json' : '../../package.json');

  const pkg = require_(pkgPath);
  if (pkg && pkg.version) pkgVersion = pkg.version;
} catch {
  // Ignore and use fallback
}

type FlatConfig = TSESLint.FlatConfig.Config;
type LegacyConfig = TSESLint.ClassicConfig.Config;

/**
 * Presets. The plain names are flat configs (ESLint 9 and 10):
 *
 *   export default [aiGuard.configs.recommended];
 *
 * The `legacy-` names are eslintrc configs for ESLint 8, or ESLint 9 with
 * ESLINT_USE_FLAT_CONFIG=false:
 *
 *   extends: ['plugin:ai-guard/legacy-recommended']
 *
 * The two shapes cannot share one object: eslintrc requires `plugins` to be an
 * array of names and flat config requires an object of plugins.
 */
export interface AiGuardConfigs {
  recommended: FlatConfig;
  strict: FlatConfig;
  security: FlatConfig;
  agent: FlatConfig;
  'legacy-recommended': LegacyConfig;
  'legacy-strict': LegacyConfig;
  'legacy-security': LegacyConfig;
  'legacy-agent': LegacyConfig;
}

const plugin = {
  meta: {
    name: 'eslint-plugin-ai-guard',
    version: pkgVersion,
  },
  rules: allRules,
  // Filled in below: the flat configs refer back to the plugin object.
  configs: {} as AiGuardConfigs,
};

function flat(name: string, legacy: LegacyConfig): FlatConfig {
  return {
    name: `ai-guard/${name}`,
    plugins: { 'ai-guard': plugin as unknown as TSESLint.FlatConfig.Plugin },
    rules: { ...legacy.rules },
  };
}

Object.assign(plugin.configs, {
  recommended: flat('recommended', legacyRecommended),
  strict: flat('strict', legacyStrict),
  security: flat('security', legacySecurity),
  agent: flat('agent', legacyAgent),
  'legacy-recommended': legacyRecommended,
  'legacy-strict': legacyStrict,
  'legacy-security': legacySecurity,
  'legacy-agent': legacyAgent,
} satisfies AiGuardConfigs);

const { recommended, strict, security, agent } = plugin.configs;

export default plugin;
export { allRules as rules };
export const configs = plugin.configs;
export { recommended, strict, security, agent };
