# Configuration

ESLint setup, use next to typescript-eslint, inline suppressions and automatic fixes. To add AI Guard to an existing config automatically, run `npx ai-guard init`.

**Requirements:** Node.js 20 or later, ESLint 8 or later, and `@typescript-eslint/parser` 6 or later for TypeScript.

## Flat config (ESLint 9 and 10: `eslint.config.mjs` / `eslint.config.js`)

Each `flat/` preset is a complete flat config that registers the plugin itself:

```javascript
// eslint.config.mjs
import aiGuard from 'eslint-plugin-ai-guard';

export default [aiGuard.configs['flat/recommended']];
```

Use `aiGuard.configs['flat/strict']` (all 33 rules at error), `aiGuard.configs['flat/security']` (security rules only) or `aiGuard.configs['flat/agent']` (8 high-signal rules for agent hooks) the same way. To override a rule, add a config object after the preset:

```javascript
export default [
  aiGuard.configs['flat/recommended'],
  {
    rules: {
      'ai-guard/no-floating-promise': 'error',
    },
  },
];
```

Spreading the rules into your own config object (`plugins: { 'ai-guard': aiGuard }, rules: { ...aiGuard.configs.recommended.rules }`) keeps working.

## Legacy config (ESLint 8, or ESLint 9 with `ESLINT_USE_FLAT_CONFIG=false`)

```javascript
// .eslintrc.js
module.exports = {
  plugins: ['ai-guard'],
  extends: ['plugin:ai-guard/recommended'],
};
```

> [!NOTE]
> 2.0 will make the plain preset names (`recommended`, `strict`, `security`, `agent`) flat configs. To be ready, `.eslintrc` files can already use the aliases `plugin:ai-guard/legacy-recommended` (and `legacy-strict`, `legacy-security`, `legacy-agent`), which keep working after that upgrade. ESLint 10 no longer reads `.eslintrc` files at all.

## With typescript-eslint's type-aware rules

If you also run typescript-eslint with type information (`recommendedTypeChecked` and similar), three AI Guard rules report the same lines as a type-aware rule. Add the companion config after the AI Guard preset to turn them off:

```javascript
// eslint.config.mjs
export default [
  ...tseslint.configs.recommendedTypeChecked,
  aiGuard.configs['flat/recommended'],
  aiGuard.configs['flat/with-typescript-eslint'],
];
```

| Turned off | Covered by |
| :--- | :--- |
| `ai-guard/no-floating-promise` | `@typescript-eslint/no-floating-promises` |
| `ai-guard/no-async-without-await` | `@typescript-eslint/require-await` |
| `ai-guard/no-redundant-await` | `@typescript-eslint/return-await` |

In `.eslintrc`, add `'plugin:ai-guard/with-typescript-eslint'` after the preset in `extends`.

## Inline suppressions never hide findings silently

AI Guard reads `eslint-disable` directives itself; ESLint's own inline config is disabled in AI Guard's private ESLint instance, so a comment cannot make a finding vanish without a trace. `--inline-suppressions` selects the policy:

| Mode | Effect |
|---|---|
| `allow` (default) | A covering directive hides the finding from totals and exit codes; it is listed under "Hidden by inline directives" (JSON `suppressedIssues`, step summary, SARIF `suppressedFindingsCount`) |
| `require-reason` | Only directives with a ` -- reason` hide findings (used by the Claude Code hook) |
| `ignore` | Directives never hide AI Guard findings (always used by the MCP server) |

This applies to `ai-guard run`, `changed`, the GitHub Action, the Claude Code hook and MCP. It does not change how your own `eslint .` treats directives. TypeScript comments (`@ts-ignore`, `@ts-nocheck`) never affect AI Guard findings; `ai-guard integrity` reports newly added ones.

## Automatic fixes

`no-empty-catch`, `no-floating-promise`, `no-hardcoded-secret` and `no-await-in-loop` have no automatic fix on purpose. A fix that inserted a comment or `void` would make the finding disappear without handling the error, and an agent running `--fix` would do exactly that. Editors offer suggestions instead (rethrow, `await`, `process.env.*`, `Promise.all`), which a person applies one at a time. Each [rule page](./rules/README.md) says what the rule can fix.
