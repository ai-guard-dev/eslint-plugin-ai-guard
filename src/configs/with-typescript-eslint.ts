import type { TSESLint } from '@typescript-eslint/utils';

/**
 * Companion config for projects that also run typescript-eslint's type-aware
 * rules. Each rule turned off here has a type-aware counterpart that sees the
 * real types, so keeping both reports the same line twice:
 *
 * | AI Guard                | typescript-eslint (type-aware)          |
 * |-------------------------|-----------------------------------------|
 * | no-floating-promise     | @typescript-eslint/no-floating-promises |
 * | no-async-without-await  | @typescript-eslint/require-await        |
 * | no-redundant-await      | @typescript-eslint/return-await         |
 *
 * Put it after an AI Guard preset. It only turns rules off, so the same
 * object works in flat config and in eslintrc `extends`.
 */
export const WITH_TYPESCRIPT_ESLINT_RULES: Record<string, 'off'> = {
  'ai-guard/no-floating-promise': 'off',
  'ai-guard/no-async-without-await': 'off',
  'ai-guard/no-redundant-await': 'off',
};

const withTypescriptEslint: TSESLint.ClassicConfig.Config = {
  rules: { ...WITH_TYPESCRIPT_ESLINT_RULES },
};

export default withTypescriptEslint;
