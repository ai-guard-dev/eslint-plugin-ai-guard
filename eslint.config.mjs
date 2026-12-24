import aiGuard from 'eslint-plugin-ai-guard';
import tsParser from '@typescript-eslint/parser';
import tseslint from 'typescript-eslint';

export default [
  // Ignore generated / dependency directories
  {
    ignores: [
      'node_modules/**',
      '.next/**',
      'dist/**',
      'build/**',
      'coverage/**',
      'out/**',
      // Test fixtures intentionally contain both valid and invalid code patterns
      'tests/fixtures/**',
    ],
  },

  // Coding style (CONTRIBUTING.md, Code Style)
  ...tseslint.configs.recommended,
  {
    files: ['**/*.ts'],
    rules: {
      // The CLI ships as CommonJS and loads some modules only when a command needs them.
      '@typescript-eslint/no-require-imports': 'off',
      // A leading underscore marks a value that is unused on purpose.
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },
  {
    // Tests replace Node and GitHub APIs with partial fakes.
    files: ['tests/**/*.ts'],
    rules: { '@typescript-eslint/no-explicit-any': 'off' },
  },

  // ai-guard: catch AI-generated code patterns
  {
    files: ['**/*.{js,jsx,ts,tsx,mjs,cjs}'],
    languageOptions: {
      parser: tsParser,
      parserOptions: {
        ecmaVersion: 'latest',
        sourceType: 'module',
        ecmaFeatures: { jsx: true },
      },
    },
    plugins: {
      'ai-guard': aiGuard,
    },
    rules: {
      ...aiGuard.configs.recommended.rules,
    },
  },
];
