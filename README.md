<p align="center">
  <a href="https://getaiguard.dev">
    <img src="./assets/logo/ai-guard-logo.png" alt="AI Guard Logo" width="260" />
  </a>
</p>

<h1 align="center">AI Guard</h1>

<p align="center">
  <strong>Catches the mistakes AI coding agents make, before you merge them.</strong>
</p>

<p align="center">
  <a href="https://getaiguard.dev"><strong>Website</strong></a> &nbsp;•&nbsp;
  <a href="https://www.npmjs.com/package/eslint-plugin-ai-guard"><strong>npm Package</strong></a> &nbsp;•&nbsp;
  <a href="https://github.com/ai-guard-dev/eslint-plugin-ai-guard"><strong>GitHub Repository</strong></a> &nbsp;•&nbsp;
  <a href="./docs/rules/"><strong>Rules Catalog</strong></a> &nbsp;•&nbsp;
  <a href="./docs/benchmarks.md"><strong>Benchmarks</strong></a> &nbsp;•&nbsp;
  <a href="./docs/integrations/claude-code.md"><strong>Claude Code</strong></a> &nbsp;•&nbsp;
  <a href="./docs/getting-started.md"><strong>Documentation</strong></a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/eslint-plugin-ai-guard"><img src="https://img.shields.io/npm/v/eslint-plugin-ai-guard.svg?style=flat-square&color=0284c7" alt="npm version"></a>
  <a href="https://github.com/ai-guard-dev/eslint-plugin-ai-guard/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/ai-guard-dev/eslint-plugin-ai-guard/ci.yml?style=flat-square&label=CI&color=10b981" alt="CI Status"></a>
  <a href="https://www.npmjs.com/package/eslint-plugin-ai-guard"><img src="https://img.shields.io/npm/dm/eslint-plugin-ai-guard.svg?style=flat-square&color=3b82f6" alt="npm downloads"></a>
  <a href="https://github.com/ai-guard-dev/eslint-plugin-ai-guard/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-64748b?style=flat-square" alt="MIT License"></a>
  <a href="https://github.com/ai-guard-dev/eslint-plugin-ai-guard/blob/main/SECURITY.md"><img src="https://img.shields.io/badge/security-policy-orange?style=flat-square" alt="Security Policy"></a>
  <a href="https://scorecard.dev/viewer/?uri=github.com/ai-guard-dev/eslint-plugin-ai-guard"><img src="https://api.scorecard.dev/projects/github.com/ai-guard-dev/eslint-plugin-ai-guard/badge?style=flat-square" alt="OpenSSF Scorecard"></a>
  <a href="https://www.bestpractices.dev/projects/18352"><img src="https://www.bestpractices.dev/projects/18352/badge" alt="OpenSSF Best Practices"></a>
  <a href="https://github.com/ai-guard-dev/eslint-plugin-ai-guard/blob/main/SECURITY.md#verifying-a-release"><img src="https://slsa.dev/images/gh-badge-level2.svg" alt="SLSA Build Level 2"></a>
  <a href="https://getaiguard.dev"><img src="https://img.shields.io/badge/website-getaiguard.dev-0ea5e9?style=flat-square" alt="Website"></a>
</p>

AI coding agents write code fast, and they repeat the same mistakes: promises nobody awaits, errors swallowed in empty `catch` blocks, hardcoded keys, routes with no login check, packages that don't exist, and tests skipped to get a green build.

AI Guard catches these with fixed rules. It works in your editor, in the terminal, in CI and inside coding agents such as Claude Code, Cursor and Codex. It calls no AI model, so the same code always gives the same result.

## Quick start

Scan a project without installing anything or changing any files:

```bash
npx eslint-plugin-ai-guard run
```

Set up everything in one step (install, agent hooks, pre-commit check):

```bash
npx eslint-plugin-ai-guard protect            # add --dry-run to preview
```

Needs Node.js 20 or later. In a TypeScript project, scan with `npx -p eslint-plugin-ai-guard -p @typescript-eslint/parser ai-guard run` so `.ts` files can be read; `protect` installs the parser for you.

> [!NOTE]
> Once installed, the command is `npx ai-guard`. Before that, use `npx eslint-plugin-ai-guard`: the npm package named `ai-guard` is a different project.

## What it does

| | What it checks | Command |
| :--- | :--- | :--- |
| **Code** | 33 lint rules for JavaScript and TypeScript | [`ai-guard run`](./docs/cli/run.md) |
| **Weakened checks** | Skipped or deleted tests, new `eslint-disable`, `@ts-ignore` or `# noqa`, lowered coverage, removed CI steps (JavaScript, TypeScript, Python) | [`ai-guard integrity`](./docs/integrity.md) |
| **Packages** | Invented names, known malware, look-alikes and vulnerabilities on npm and PyPI, before install | [`ai-guard verify-deps`](./docs/cli/verify-deps.md) |
| **Agent setup** | Hidden text and prompt injection in `CLAUDE.md`, skills, MCP config and GitHub workflows | [`ai-guard scan-agent-config`](./docs/cli/scan-agent-config.md) |
| **A whole change** | One verdict on what the current change introduced; older problems never block | [`ai-guard verify`](./docs/cli/verify.md) |

[All commands and options](./docs/cli/overview.md) · [How to stop an agent from skipping tests](./docs/guides/stop-agent-skipping-tests.md)

### Example

```typescript
async function saveUser(user: User) { await db.users.insert(user); }

// ❌ Reported
try {
  saveUser(user);          // no-floating-promise: a failure is lost
} catch (e) {}             // no-empty-catch: the error disappears

// ✅ Fixed
try {
  await saveUser(user);
} catch (e) {
  throw new Error('Could not save user', { cause: e });
}
```

## Rules

| Category | Rules |
| :--- | :--- |
| **Security** (13) | [`no-hardcoded-secret`](./docs/rules/no-hardcoded-secret.md), [`no-eval-dynamic`](./docs/rules/no-eval-dynamic.md), [`no-sql-string-concat`](./docs/rules/no-sql-string-concat.md), [`no-unsafe-deserialize`](./docs/rules/no-unsafe-deserialize.md), [`require-auth-middleware`](./docs/rules/require-auth-middleware.md), [`require-authz-check`](./docs/rules/require-authz-check.md), [`no-client-exposed-secret`](./docs/rules/no-client-exposed-secret.md), [`no-invisible-unicode`](./docs/rules/no-invisible-unicode.md), [`no-unsanitized-html`](./docs/rules/no-unsanitized-html.md), [`no-undeclared-import`](./docs/rules/no-undeclared-import.md), [`no-insecure-random`](./docs/rules/no-insecure-random.md), [`no-jwt-decode-as-verify`](./docs/rules/no-jwt-decode-as-verify.md), [`no-permissive-cors`](./docs/rules/no-permissive-cors.md) |
| **Reliability** (6) | [`no-empty-catch`](./docs/rules/no-empty-catch.md), [`no-broad-exception`](./docs/rules/no-broad-exception.md), [`no-catch-log-rethrow`](./docs/rules/no-catch-log-rethrow.md), [`no-catch-without-use`](./docs/rules/no-catch-without-use.md), [`no-silent-fallback`](./docs/rules/no-silent-fallback.md), [`no-unvalidated-cast`](./docs/rules/no-unvalidated-cast.md) |
| **Async** (5) | [`no-floating-promise`](./docs/rules/no-floating-promise.md), [`no-async-array-callback`](./docs/rules/no-async-array-callback.md), [`no-await-in-loop`](./docs/rules/no-await-in-loop.md), [`no-async-without-await`](./docs/rules/no-async-without-await.md), [`no-redundant-await`](./docs/rules/no-redundant-await.md) |
| **AI patterns** (9) | [`no-dead-branch`](./docs/rules/no-dead-branch.md), [`no-duplicate-logic-block`](./docs/rules/no-duplicate-logic-block.md), [`no-console-in-handler`](./docs/rules/no-console-in-handler.md), [`no-placeholder-implementation`](./docs/rules/no-placeholder-implementation.md), [`no-unknown-export`](./docs/rules/no-unknown-export.md), [`no-stale-api`](./docs/rules/no-stale-api.md), [`no-tautological-assertion`](./docs/rules/no-tautological-assertion.md), [`no-assertionless-test`](./docs/rules/no-assertionless-test.md), [`no-test-env-branch`](./docs/rules/no-test-env-branch.md) |

[What each rule reports](./docs/rules/README.md) · [How they compare with ESLint and typescript-eslint rules](./docs/comparison.md)

**Presets:** `recommended` (default: 6 rules as errors, 21 as warnings), `strict` (all 33 as errors), `security` (14 security rules) and `agent` (8 rules for agent hooks).

## Results

Measured on 25 December 2026 with version 1.4.13 on public repositories.

| What was measured | Result |
| :--- | ---: |
| Real dependencies wrongly blocked | **0 of 1,816** |
| Recently reported malicious npm and PyPI packages blocked | **299 of 300** |
| Weakened tests caught, planted in 12 real repositories | **69 of 70** |
| Rules with the same results in ESLint and Oxlint | **33 of 33** |
| Lint findings on the same 23 AI-assisted apps, 1.4.11 → 1.4.13 | **1,839 → 552** |
| Reviewed lint findings that were right | **72 of 160 (45%)** |

**Expect some false positives from the lint rules.** The 45% comes from 25 apps that were not used to tune the rules, and it was 29% in 1.4.11. An AI model drafted the labels for the new sample and no person has confirmed them yet. Accuracy differs a lot by rule, so turn off the ones that don't fit your code.

[Accuracy per rule](./docs/benchmarks.md) · [Package and test results](./docs/evidence.md) · [Raw data](./benchmarks/results/1.4.13/README.md)

## Set it up

### ESLint

```bash
npm install --save-dev eslint-plugin-ai-guard
```

```javascript
// eslint.config.mjs
import aiGuard from 'eslint-plugin-ai-guard';

export default [aiGuard.configs['flat/recommended']];
```

Works with ESLint 8, 9 and 10. See [Configuration](./docs/configuration.md) for `.eslintrc`, typescript-eslint and suppressions, or [run the rules in Oxlint](./docs/integrations/oxlint.md).

### Claude Code, Cursor and Codex

You don't need to install anything first. Paste this to your agent:

> Set up AI Guard in this project. Run `npx eslint-plugin-ai-guard protect --dry-run`, show me what it would change, and run it without `--dry-run` once I agree.

That installs AI Guard, adds hooks for the agents the project uses, adds a check before each commit, and tests that the hooks work. From then on it runs by itself: problems go back to the agent as it works, and it is stopped once if it tries to finish with skipped or weakened tests. `npx ai-guard protect --remove` takes the hooks out again.

Agents that support skills can also use [`secure-project`](./skills/secure-project/SKILL.md), which scans the existing code too. See [agent hooks](./docs/integrations/agents.md) and the [Claude Code plugin](./docs/integrations/claude-code.md#as-a-claude-code-plugin).

### GitHub Action

```yaml
# .github/workflows/ai-guard.yml
name: AI Guard
on: pull_request

permissions:
  contents: read

jobs:
  scan:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0 # needed to find the changed files
      - uses: ai-guard-dev/eslint-plugin-ai-guard@v1
```

It scans the files a pull request changes and marks problems on the lines themselves. See [GitHub Actions](./docs/github-actions.md) for all inputs and for sending results to GitHub Code Scanning.

<img src="./assets/ss9.jpg" alt="AI Guard finding shown on a line of a pull request" width="800" />

### MCP server

```bash
npx --yes --package eslint-plugin-ai-guard ai-guard-mcp
```

Nine tools that let an AI client scan files, check a change and check packages. See the [setup guide](./docs/mcp-server.md) or [try it on Glama](https://glama.ai/mcp/servers/ai-guard-dev/eslint-plugin-ai-guard).

## Good to know

- **It is not an AI detector.** It looks for risky code, whoever wrote it.
- **It does not replace ESLint, typescript-eslint, tests or code review.** Use it next to them.
- **Your code stays on your machine.** Lint rules and integrity checks run offline. Only the optional package checks go online, to ask public registries about package names and versions.
- **Releases from 1.4.13 are signed.** See [how to verify one](./SECURITY.md#verifying-a-release).

## More

- [Documentation](./docs/getting-started.md) · [Website](https://getaiguard.dev) · [Changelog](./CHANGELOG.md)
- [Adding AI Guard to an existing project](./docs/guides/migrating-existing-project.md) · [README badge](./docs/cli/badge.md) · [Using it in your own lint kit](./docs/integrations/kits.md)
- **Pairs well with** [landmines](https://github.com/interfere-inc/landmines) (Oxlint rules for test shortcuts) and [anti-slop](https://github.com/dmmulroy/anti-slop) (Oxlint rules for type-level slop).

## Contributing

Bug reports, false positives and rule ideas are welcome in [Issues](https://github.com/ai-guard-dev/eslint-plugin-ai-guard/issues). Start with the [contributing guide](./CONTRIBUTING.md). See also the [security policy](./SECURITY.md), [assurance case](./docs/assurance-case.md), [governance](./GOVERNANCE.md) and [code of conduct](./CODE_OF_CONDUCT.md).

## Acknowledgements

The instructions `init-context` writes draw on the OpenSSF [Security-Focused Guide for AI Code Assistant Instructions](https://best.openssf.org/Security-Focused-Guide-for-AI-Code-Assistant-Instructions), and the workflow checks on [Finding and Fixing Vulnerabilities Using AI](https://best.openssf.org/Finding-and-Fixing-Vulnerabilities-Using-AI/). Package checks use [OpenSSF Malicious Packages](https://github.com/ossf/malicious-packages), [OSV](https://osv.dev) and [OpenSSF Scorecard](https://scorecard.dev) data.

## License

[MIT](./LICENSE) © AI Guard Authors
