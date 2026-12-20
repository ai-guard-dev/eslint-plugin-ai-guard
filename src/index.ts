import type { TSESLint } from '@typescript-eslint/utils';
import { allRules } from './rules';
import legacyRecommended from './configs/recommended';
import legacyStrict from './configs/strict';
import legacySecurity from './configs/security';
import legacyAgent from './configs/agent';
import withTypescriptEslint from './configs/with-typescript-eslint';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import path from 'path';

// Safely read version in both CJS and ESM environments
let pkgVersion = '1.4.11'; // Fallback (keep in sync with package.json)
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
 * Presets. The plain names are eslintrc configs, as in every 1.x release:
 *
 *   extends: ['plugin:ai-guard/recommended']
 *
 * The `flat/` names are complete flat configs (ESLint 9 and 10) that register
 * the plugin themselves:
 *
 *   export default [aiGuard.configs['flat/recommended']];
 *
 * The `legacy-` names are aliases of the eslintrc configs. 2.0 will make the
 * plain names flat configs, so `.eslintrc` files that use `legacy-` names now
 * keep working after that upgrade.
 *
 * The two shapes cannot share one object: eslintrc requires `plugins` to be an
 * array of names and flat config requires an object of plugins.
 */
export interface AiGuardConfigs {
  recommended: LegacyConfig;
  strict: LegacyConfig;
  security: LegacyConfig;
  agent: LegacyConfig;
  'flat/recommended': FlatConfig;
  'flat/strict': FlatConfig;
  'flat/security': FlatConfig;
  'flat/agent': FlatConfig;
  'legacy-recommended': LegacyConfig;
  'legacy-strict': LegacyConfig;
  'legacy-security': LegacyConfig;
  'legacy-agent': LegacyConfig;
  /**
   * Turns off the rules typescript-eslint's type-aware rules already cover.
   * Rules only, so it works after a preset in flat config and in eslintrc.
   */
  'with-typescript-eslint': LegacyConfig;
  'flat/with-typescript-eslint': FlatConfig;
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
  recommended: legacyRecommended,
  strict: legacyStrict,
  security: legacySecurity,
  agent: legacyAgent,
  'flat/recommended': flat('recommended', legacyRecommended),
  'flat/strict': flat('strict', legacyStrict),
  'flat/security': flat('security', legacySecurity),
  'flat/agent': flat('agent', legacyAgent),
  'legacy-recommended': legacyRecommended,
  'legacy-strict': legacyStrict,
  'legacy-security': legacySecurity,
  'legacy-agent': legacyAgent,
  'with-typescript-eslint': withTypescriptEslint,
  'flat/with-typescript-eslint': { name: 'ai-guard/with-typescript-eslint', rules: { ...withTypescriptEslint.rules } },
} satisfies AiGuardConfigs);

const recommended = legacyRecommended;
const strict = legacyStrict;
const security = legacySecurity;
const agent = legacyAgent;

export default plugin;
export { allRules as rules };
export const configs = plugin.configs;
export { recommended, strict, security, agent };
