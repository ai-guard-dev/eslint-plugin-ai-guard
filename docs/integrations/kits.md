# Using AI Guard in a kit or shared config

This page is for authors of lint kits, shared configs and presets that want to ship AI Guard rules to their own users, the way [anti-slop](https://github.com/k-mistele/anti-slop) does. If you lint a single project, start with [Getting started](../getting-started.md) instead.

## Depend on a range, not an exact version

```json
{
  "dependencies": {
    "eslint-plugin-ai-guard": "^1.4.10"
  }
}
```

Use a caret range so your users get fixes without waiting for you to release. An exact pin keeps every project that installs your kit on that version until you bump it.

Peer dependencies:

| Package | When it is needed |
|---|---|
| `eslint` (`>=8`) | Always a peer. Most current package managers install peers on their own; if yours doesn't, list `eslint` too. |
| `@typescript-eslint/parser` (`>=6`) | Optional, but needed to lint TypeScript with ESLint or the `ai-guard` CLI and for `ai-guard integrity` to read TypeScript files. Without it, `ai-guard run` and `ai-guard integrity --enforce` exit `2` on TypeScript files instead of passing. Oxlint lints TypeScript without it. Match its major to the `@typescript-eslint/utils` major that AI Guard depends on. typescript-eslint 8 does not load next to TypeScript 7; keep TypeScript 6 installed for it until typescript-eslint supports 7. |

AI Guard needs Node.js 20 or later.

## What stays stable in 1.x

- **Rule IDs are not renamed or removed in 1.x.** If you list rules by name, those names keep working.
- **Presets can grow in minor releases.** New rules are added to `recommended` at `warn`, as five were in 1.4.8. If your users run with `--max-warnings 0`, a minor release can add findings. To avoid that, list rules one by one instead of extending a preset (see [Choosing rules](#choosing-rules)).
- **2.0 will change preset names.** The plain names (`recommended`, `strict`, `security`, `agent`) are eslintrc configs in 1.x and will become flat configs in 2.0. Use the `flat/` names for flat config and the `legacy-` names for eslintrc now, and the change won't affect you.

## ESLint (flat config)

Every rule is in `plugin.rules`, and each `flat/` preset is a complete flat config that registers the plugin itself.

Extend a preset:

```js
import aiGuard from 'eslint-plugin-ai-guard';

export default [
  aiGuard.configs['flat/agent'],
];
```

Or register the plugin and pick rules, which is what most kits should do:

```js
import aiGuard from 'eslint-plugin-ai-guard';

export default [
  {
    plugins: { 'ai-guard': aiGuard },
    rules: {
      'ai-guard/no-floating-promise': 'error',
      'ai-guard/no-empty-catch': 'error',
      'ai-guard/no-hardcoded-secret': 'error',
    },
  },
];
```

Each preset's rule map is available as `aiGuard.configs['flat/<preset>'].rules` if you want to start from one and change it.

For eslintrc, use `plugin:ai-guard/legacy-recommended` (or `legacy-strict`, `legacy-security`, `legacy-agent`).

## Oxlint

Every rule runs as an Oxlint JS plugin with the same results as in ESLint. CI lints a shared set of files with both linters, every rule at `error`, and fails on any difference: 33 of 33 rules match with Oxlint 1.93 (`npm run test:oxlint`). See [Oxlint](./oxlint.md) for the limits of Oxlint's JS plugin support.

```json
{
  "jsPlugins": ["eslint-plugin-ai-guard"],
  "rules": {
    "ai-guard/no-floating-promise": "error",
    "ai-guard/no-empty-catch": "error"
  }
}
```

The rules are standard ESLint rule objects, so a kit can wrap them, for example to add its own options, the way anti-slop's `plugins/ai-guard.ts` adds a `mode` option.

## Choosing rules

The `agent` preset is the high-confidence set: rules with near-zero false positives that are each fixable on the spot.

| Rule | Catches |
|---|---|
| `no-hardcoded-secret` | API keys, tokens and passwords in source |
| `no-client-exposed-secret` | Secrets in client-side environment variables (`NEXT_PUBLIC_`, `VITE_`, …) |
| `no-eval-dynamic` | `eval()` and `new Function()` with dynamic strings |
| `no-sql-string-concat` | SQL built with string concatenation or template literals |
| `no-empty-catch` | Empty catch blocks |
| `no-floating-promise` | Async calls with no `await`, `.catch()` or `void` |
| `no-invisible-unicode` | Bidirectional and zero-width characters that hide code |
| `no-undeclared-import` | Imports of packages no `package.json` declares |

Rules that look for agents taking shortcuts, often useful in AI-focused kits: `no-placeholder-implementation`, `no-test-env-branch`, `no-tautological-assertion`, `no-assertionless-test` and `no-silent-fallback`.

Some rules read the project around the file, so they depend on where the linter runs:

- `no-undeclared-import` reads every `package.json` up to the repository root.
- `no-stale-api` and `no-unknown-export` read installed packages in `node_modules` and stay quiet when they can't tell.

The full list, with options and examples, is in the [rules catalog](../rules/README.md).

## Checking that changes don't weaken checks

The `ai-guard integrity` command is not a lint rule. It compares a change with its base and reports skipped, focused or deleted tests, new suppressions, and lowered ESLint, TypeScript, coverage or CI settings. To include it in a kit, run it after the lint in CI or a pre-push hook:

```bash
npx ai-guard integrity --base main --enforce   # exit 1 on a high-confidence finding
```

It needs full Git history (in GitHub Actions, `actions/checkout` with `fetch-depth: 0`). See [Check integrity](../integrity.md).

## Suppressions

Oxlint and ESLint read their own disable comments (`oxlint-disable`, `eslint-disable`). AI Guard's CLI, hooks and MCP server apply their own policy on top of that (`--inline-suppressions`): plugin hooks, for example, ignore inline disables so an agent can't silence a finding by adding one.

## Tell us about your kit

If you ship AI Guard rules in a kit, [open an issue](https://github.com/ai-guard-dev/eslint-plugin-ai-guard/issues) with a link. We'll check releases against kits we know about, tell you ahead of changes that affect you, and fix false positives your users hit.
