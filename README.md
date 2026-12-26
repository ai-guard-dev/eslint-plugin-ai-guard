<p align="center">
  <a href="https://getaiguard.dev">
    <img src="./assets/logo/ai-guard-logo.png" alt="AI Guard Logo" width="260" />
  </a>
</p>

<h1 align="center">AI Guard</h1>

<p align="center">
  <strong>Deterministic AST safety layer and CI guardrails for AI-assisted JavaScript and TypeScript code.</strong>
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

---

## What is AI Guard?

**AI Guard** (`eslint-plugin-ai-guard`) provides:
- **ESLint plugin** with 33 deterministic rules and 4 presets (`recommended`, `strict`, `security`, `agent`)
- **CLI** (`ai-guard`) for terminal, changed-file, and CI scanning
- **GitHub Action** with native SARIF 2.1.0 output for GitHub Code Scanning
- **Check integrity** (`ai-guard integrity`) — detects changes that weaken checks, in JavaScript, TypeScript and Python projects: new suppressions (`eslint-disable`, `@ts-ignore`, `# noqa`, `# type: ignore`), skipped or removed tests (Jest, Vitest, pytest, unittest), `conftest.py` hooks that turn failures into passes, lowered ESLint/TypeScript/mypy/Pyright/Ruff/coverage settings, removed CI steps and Git-hook bypasses
- **Agent safety**: `ai-guard verify` (one verdict for a change, covering JavaScript, TypeScript and Python: in `.py` files it blocks stubs, `except: pass`, hardcoded secrets, SQL and shell commands built from values, and discloses imports no dependency file provides), `ai-guard scan-agent-config` (hidden text and prompt injection in `CLAUDE.md`, skills and MCP config, and AI agents in GitHub Actions that read untrusted issue or pull request text), and `changed --test-integrity` (weakened tests)
- **Hooks for Claude Code, Cursor and Codex** (`ai-guard init-hooks`): findings go back to the agent as it works, and it is stopped once before finishing on weakened checks or problems it introduced
- **A pre-commit gate** (`ai-guard init-git-hook`) that checks every commit, whichever agent or person wrote it
- **Works with Oxlint** as a JS plugin, with identical results checked in CI (`ai-guard init-oxlint`)
- **Package checks** (`ai-guard verify-deps`, an opt-in pre-install hook, and the `ai_guard_check_package` MCP tool): names that do not exist on npm or PyPI (including Python import names such as `cv2`), versions listed as malicious by the OpenSSF Malicious Packages project (via OSV), typosquats and npm security placeholders are blocked; known vulnerabilities, install scripts, deprecations, yanked Python releases and releases from the last day are flagged, and less-known packages show their OpenSSF Scorecard score
- **MCP server** (`ai-guard-mcp`, 9 tools) for local AI-agent workflows over STDIO

### Results on real projects

Measured on 25 December 2026 with 1.4.13 from npm. Raw results and how the run was done: [benchmarks/results/1.4.13/](./benchmarks/results/1.4.13/README.md).

- **0 of 1,816** real dependencies blocked (from 15 large open-source projects, 9 JavaScript apps and 8 Python apps)
- **37 of 37** names from the 2017 crossenv malware campaign blocked
- **299 of 300** recently reported malicious npm and PyPI packages blocked; the report for the other one had been withdrawn
- **69 of 70** test weakenings planted in 12 real repositories reported by `ai-guard integrity`
- **33 of 33** rules give identical results in ESLint and Oxlint, checked in CI
- **1,839 → 552** lint findings on the same 23 AI-assisted apps since 1.4.11, with all 33 findings judged right still reported
- **72 of 160** reviewed lint findings on 25 other AI-assisted apps were right (labels drafted by AI, not yet confirmed by a person); see [Benchmarks](#benchmarks)

It is engineered to detect reliability bugs, async hazards, security vulnerabilities, and code-scaffolding defects frequently introduced during AI-assisted development (GitHub Copilot, Cursor, Claude Code, Gemini Code Assist, etc.).

AI Guard analyzes Abstract Syntax Trees (AST) using ESLint's native engine. It runs locally in your editor, in your terminal via the zero-config CLI, and in your CI/CD pipelines via native SARIF 2.1.0 integration with GitHub Code Scanning.

### What AI Guard is NOT

> [!IMPORTANT]
> - **AI Guard is NOT an AI detector.** It does not attempt to predict whether code was authored by an LLM or a human.
> - **AI Guard detects dangerous or fragile code patterns** that LLMs repeatedly introduce due to incomplete context, hallucinated patterns, or probabilistic generation.
> - **AI Guard does NOT replace ESLint.** It extends ESLint with 33 specialized, high-impact rules that core ESLint and standard configurations omit.

---

## Why AI Guard?

AI coding assistants write code at remarkable velocity, but generated code repeatedly suffers from predictable reliability and security anti-patterns that conventional linters miss:

| Pattern | Why AI Assistants Generate It | Real-World Impact |
| :--- | :--- | :--- |
| **Floating Promises** | Omits `await`, `return`, or `.catch()` on async calls | Unhandled promise rejections, silent failures in background jobs |
| **Async Array Iteration** | Passes async callbacks into `array.map()` or `.filter()` | Returns unawaited `Promise[]` instead of resolved values |
| **Sequential Awaits in Loops** | Loops over items with sequential `await` | Significant latency bottlenecks; blocks event loop execution |
| **Empty Catch Blocks** | Inserts generic `try { ... } catch (e) {}` blocks | Swallows production exceptions silently without telemetry |
| **Hardcoded Secrets** | Injects placeholder or real API keys/tokens | Credential leakage in version control and deployment bundles |
| **Dynamic `eval()`** | Generates dynamic function compilation | Arbitrary code execution and code injection |
| **Raw SQL Concatenation** | Concatenates query strings with variables | Severe SQL injection vulnerabilities |
| **Unsafe Deserialization** | Calls `JSON.parse(req.body)` directly without schema checks | Denial of service and unhandled runtime crashes |
| **Missing Route Auth & Authz** | Emits boilerplate endpoints without auth middleware | Unprotected API endpoints and IDOR privilege escalations |
| **Dead Branches & Scaffolding** | Leaves `if (true)` or conflicting conditions from prompt iterations | Bloated bundles and dead code paths |

AI Guard provides an instantaneous, deterministic feedback loop that catches these issues before they reach pull requests or production.

---

## Architecture & Workflow

```mermaid
flowchart TD
    subgraph Dev["1. Development & Prompt Phase"]
        A["Developer + AI Coding Assistant\n(Copilot, Cursor, Claude Code)"] --> B["JavaScript / TypeScript Code"]
    end

    subgraph ShiftLeft["Shift Left — Context Injection"]
        SL["npx ai-guard init-context"] -.-> CTX["CLAUDE.md\n.cursorrules\ncopilot-instructions.md"]
        CTX -.-> A
    end

    subgraph Analysis["2. Deterministic AST Analysis"]
        B --> C["ESLint Parser\n(espree / @typescript-eslint/parser)"]
        C --> D["AST Representation"]
        D --> E["AI Guard Rules Engine\n(33 Deterministic Rules)"]
    end

    subgraph Tiers["3. Classification & Presets"]
        E --> F{"Active Preset\n(recommended | strict | security | agent)"}
        F --> G["Confidence Tiering & AST Filtering"]
    end

    subgraph Outputs["4. Output & Remediation"]
        G --> H["Local CLI Scanning\n(ai-guard run / changed)"]
        G --> I["Autofix Remediation\n(eslint --fix)"]
        G --> J["HTML Dashboard\n(ai-guard report)"]
        G --> K["SARIF 2.1.0 Artifact\n(ai-guard --sarif)"]
    end

    subgraph CI["5. GitHub Pull Request & CI/CD"]
        K --> L["GitHub Action\nai-guard-dev/eslint-plugin-ai-guard@v1"]
        L --> M["GitHub Code Scanning Alerts"]
        L --> N["Inline PR Code Annotations"]
        L --> O["PR Status Check (Blocks Merge)"]
    end
```

---

## Rules Catalog

AI Guard includes **33 deterministic rules** divided into four specialized categories. Every rule is engineered with low false-positive heuristics and validated against real-world production codebases:

### 🔴 Security (13 Rules)

| Rule | Recommended | What It Catches | Fixable? |
| :--- | :---: | :--- | :---: |
| [`no-hardcoded-secret`](./docs/rules/no-hardcoded-secret.md) | **`error`** | API keys, bearer tokens, passwords, and private keys committed directly in source code. | Suggestion (`process.env.*`) |
| [`no-eval-dynamic`](./docs/rules/no-eval-dynamic.md) | **`error`** | `eval()`, `new Function()`, and `setTimeout`/`setInterval` with dynamic/non-literal string expressions. | No |
| [`no-sql-string-concat`](./docs/rules/no-sql-string-concat.md) | `warn` | SQL queries constructed by string concatenation or raw template literals — SQL injection risks. | No |
| [`no-unsafe-deserialize`](./docs/rules/no-unsafe-deserialize.md) | `warn` | Unchecked `JSON.parse()` called directly on HTTP request inputs (`req.body`, `req.query`, `req.params`). | No |
| [`require-auth-middleware`](./docs/rules/require-auth-middleware.md) | `warn` | Express and Fastify route definitions exposed without authentication middleware. | No |
| [`require-authz-check`](./docs/rules/require-authz-check.md) | `warn` | Endpoints accessing sensitive resources or user IDs without tenant/ownership authorization checks. | No |
| [`no-client-exposed-secret`](./docs/rules/no-client-exposed-secret.md) | **`error`** | Server secrets that reach the browser: `NEXT_PUBLIC_`/`VITE_`/`EXPO_PUBLIC_` prefixes on secret keys, server secrets in `"use client"` files, `dangerouslyAllowBrowser` with the app's own key. | No |
| [`no-invisible-unicode`](./docs/rules/no-invisible-unicode.md) | **`error`** | Trojan Source bidi overrides, zero-width and Hangul-filler characters, and Unicode tag characters that hide instructions for AI tools (decoded in the message). | **Yes** (escapes in strings, removal in comments) |
| [`no-unsanitized-html`](./docs/rules/no-unsanitized-html.md) | `warn` | Dynamic values in `innerHTML`, `insertAdjacentHTML`, `document.write` and `dangerouslySetInnerHTML`, with sharper messages for URL input, LLM output, markdown and JSON-LD. | No |
| [`no-undeclared-import`](./docs/rules/no-undeclared-import.md) | `warn` | Imports of packages missing from package.json: hallucinated names (slopsquatting) and phantom dependencies. Offline and monorepo-aware. | No |
| [`no-insecure-random`](./docs/rules/no-insecure-random.md) | `warn` | `Math.random()` used for tokens, passwords, one-time codes, reset links and other values that must be unguessable. | No |
| [`no-jwt-decode-as-verify`](./docs/rules/no-jwt-decode-as-verify.md) | `warn` | `jsonwebtoken` `decode()` in a file that never calls `verify()`: the signature is never checked, so tokens can be forged. | No |
| [`no-permissive-cors`](./docs/rules/no-permissive-cors.md) | `warn` | CORS that accepts every origin (`origin: true`, an allow-all callback, a reflected `Origin` header) while allowing credentials. | No |

### 🟠 Reliability (6 Rules)

| Rule | Recommended | What It Catches | Fixable? |
| :--- | :---: | :--- | :---: |
| [`no-empty-catch`](./docs/rules/no-empty-catch.md) | **`error`** | Empty `catch (e) {}` blocks that silently swallow exceptions without logging or rethrowing. | No (editor suggestion: rethrow) |
| [`no-broad-exception`](./docs/rules/no-broad-exception.md) | `warn` | Catching broad exception types like `catch (e: any)` that mask system faults and typing. | No |
| [`no-catch-log-rethrow`](./docs/rules/no-catch-log-rethrow.md) | `off`* | Catch blocks that only log to `console` and rethrow without adding context or diagnostic info. | No |
| [`no-catch-without-use`](./docs/rules/no-catch-without-use.md) | `off`* | Caught error variables that are declared in catch parameters but never referenced. | No |
| [`no-silent-fallback`](./docs/rules/no-silent-fallback.md) | `warn` | Secret env vars with hardcoded fallbacks (`process.env.JWT_SECRET \|\| 'secret'`) and `catch { return [] }` around awaited I/O. | No |
| [`no-unvalidated-cast`](./docs/rules/no-unvalidated-cast.md) | `off`* | `res.json()`, `JSON.parse()` or `req.body` cast to a type (`as User`) without runtime validation. TypeScript only. | No |

### 🟡 Async Stability (5 Rules)

| Rule | Recommended | What It Catches | Fixable? |
| :--- | :---: | :--- | :---: |
| [`no-floating-promise`](./docs/rules/no-floating-promise.md) | **`error`** | Async function invocations without `await`, `.catch()`, or `return` — leading to silent dropped errors. | No (editor suggestions: `await`, or `void` if intended) |
| [`no-async-array-callback`](./docs/rules/no-async-array-callback.md) | `warn` | Async callbacks passed to `map()`, `filter()`, `forEach()`, or `reduce()` returning `Promise[]`. | No |
| [`no-await-in-loop`](./docs/rules/no-await-in-loop.md) | `warn` | Sequential `await` in loops where iterations can be safely executed concurrently with `Promise.all`. | Suggestion (`Promise.all`) |
| [`no-async-without-await`](./docs/rules/no-async-without-await.md) | `warn` | Functions declared `async` that never execute an `await` expression, adding unnecessary Promise overhead. | No |
| [`no-redundant-await`](./docs/rules/no-redundant-await.md) | `off`* | Redundant `return await` statements outside of `try...catch` blocks. | No |

### 🔵 AI Patterns (9 Rules)

| Rule | Recommended | What It Catches | Fixable? |
| :--- | :---: | :--- | :---: |
| [`no-dead-branch`](./docs/rules/no-dead-branch.md) | `warn` | Unreachable or tautological branches (`if (true)`, `if (false)`, `x && !x`) left behind from LLM code synthesis. | No |
| [`no-duplicate-logic-block`](./docs/rules/no-duplicate-logic-block.md) | `off`* | Consecutive duplicate code blocks or repeated conditional branches duplicated during AI edits. | No |
| [`no-console-in-handler`](./docs/rules/no-console-in-handler.md) | `off`* | Unstructured `console.log` statements left in HTTP route handlers instead of production loggers. | No |
| [`no-placeholder-implementation`](./docs/rules/no-placeholder-implementation.md) | `warn` | Code an agent left unfinished: `// ... rest of the code` elisions that delete code, TODO-only stubs, `throw new Error('Not implemented')` bodies, and mock data served from production code. | No |
| [`no-unknown-export`](./docs/rules/no-unknown-export.md) | `warn` | Names, subpaths and default imports the installed package does not export: `import { useQueryState } from 'react-router'`. Reports only when the package's full export list is proven (checked against Node's loader and the TypeScript compiler on 400+ packages). Suggests the closest real export. | No |
| [`no-stale-api`](./docs/rules/no-stale-api.md) | `warn` | APIs the installed package version has removed, which models keep writing from older training data: `ReactDOM.render` on React 19, `useHistory` on React Router 6, the openai v3 client, Express 5 removals. Reads the installed version offline. | No |
| [`no-tautological-assertion`](./docs/rules/no-tautological-assertion.md) | `warn` | Assertions that always pass: `expect(true).toBe(true)`, `expect(x).toEqual(x)`, `assert.ok(1)`. | No |
| [`no-assertionless-test`](./docs/rules/no-assertionless-test.md) | `warn` | Test cases with no assertion, which pass whatever the code does. | No |
| [`no-test-env-branch`](./docs/rules/no-test-env-branch.md) | `warn` | Production code that returns a canned result under a test runner (`if (NODE_ENV === 'test') return true`). | No |

*\* Enabled at `error` level in the `strict` preset.*

---

## Agent Safety

Linting checks the code. These check the agent:

| Feature | What it does |
| :--- | :--- |
| [`ai-guard verify`](./docs/cli/verify.md) | One verdict for the current change: lint findings it introduced, weakened tests, and agent-config issues. Pre-existing problems never block. |
| [`ai-guard integrity`](./docs/integrity.md) | Everything that weakens checks vs a base revision: new suppressions, skipped or removed tests, lowered coverage and TypeScript settings, removed CI steps. |
| [`ai-guard changed --test-integrity`](./docs/cli/test-integrity.md) | A test-focused comparison: focused, skipped, removed or weakened tests, rewritten snapshots, and test commands that can no longer fail. Overlaps with `integrity`; use `integrity` for the full set. |
| [`ai-guard verify-deps`](./docs/cli/verify-deps.md) | Checks npm and PyPI packages (package.json, requirements files, pyproject.toml, Pipfile) before they are installed: names that don't exist (invented by assistants), versions listed as malicious and known vulnerabilities (OSV, including OpenSSF Malicious Packages), look-alikes of popular packages, new or rarely used packages, install scripts, deprecations, and releases published in the last day (skipped when the package manager enforces a release cooldown). Also as a pre-install hook for Claude Code, Cursor and Codex (`init-hooks --check-installs`) and the `ai_guard_check_package` MCP tool. Uses the npm registry and PyPI; private registries and other Python indexes are skipped. |
| [`ai-guard scan-agent-config`](./docs/cli/scan-agent-config.md) | Scans `CLAUDE.md`, `AGENTS.md`, `.cursorrules`, skills and MCP configs for hidden text, prompt injection, unpinned MCP servers and inline secrets, and GitHub Actions workflows for AI agents that read untrusted issue or pull request text, run on pull request code with secrets, or skip permission checks. |
| [`ai-guard duplicates`](./docs/cli/duplicates.md) | Code the change copied from elsewhere in the repository, renamed variables and changed literals included (winnowing over parser tokens; 38–39 of 40 real copies found in every variant of the validation benchmark, no false reports on unrelated code). Also disclosed by `verify`, so agents are told before they finish. |
| [Agent hooks: Claude Code, Cursor, Codex](./docs/integrations/agents.md) | `ai-guard init-hooks` sets up every agent a project uses. Findings reach the agent after edits; before it finishes, the whole change is verified once; `git commit --no-verify` and risky installs are caught before they run. |
| [Pre-commit gate](./docs/integrations/git-hook.md) | `ai-guard init-git-hook` runs `verify --staged` on every commit through husky, lefthook, simple-git-hooks or pre-commit. Only problems the commit introduces block it. |
| [MCP tools](./docs/mcp-server.md) | `ai_guard_scan_file`, `ai_guard_scan_diff`, `ai_guard_scan_project`, `ai_guard_rules`, `ai_guard_check_integrity`, `ai_guard_verify_change`, `ai_guard_scan_agent_config`, `ai_guard_check_package`, and `ai_guard_fix` (a diff, unless `apply` is set). |
| [Kits and shared configs](./docs/integrations/kits.md) | Ship AI Guard rules in your own lint kit or preset: version ranges, what stays stable in 1.x, ESLint and Oxlint setup, and which rules to pick. |

---

## Presets

AI Guard exports four official configurations ready for flat config or legacy setups:

| Preset | Description | Configuration Focus |
| :--- | :--- | :--- |
| **`recommended`** | **Default.** Balanced adoption preset. Enables 6 high-confidence critical rules at `error`, 21 context-sensitive rules at `warn`, and disables 6 noisy rules. Zero noise on day one. | Production codebases, new teams |
| **`strict`** | Enforces **all 33 rules at `error`**. Designed for zero-tolerance CI gates, high-assurance software, and mature teams. | Strict CI/CD quality gates |
| **`security`** | Focuses on the **14 security-relevant rules** (secrets, eval, SQL, client-exposed secrets, invisible Unicode and HTML sinks at `error`; the rest at `warn`). | AppSec auditing & security scans |
| **`agent`** | **8 high-signal rules at `error`**. Optimized for AI-agent editing workflows where lint feedback runs immediately after each file edit (e.g., PostToolUse hooks). | Claude Code, Cursor, real-time agent loops |

---

## Quick Start & Installation

**Try it first, without installing anything or touching your config:**

```bash
npx eslint-plugin-ai-guard run
```

It scans the current project with the `recommended` preset and changes no files. No ESLint configuration is needed. In a TypeScript project without `@typescript-eslint/parser`, add `-p @typescript-eslint/parser` (`npx -p eslint-plugin-ai-guard -p @typescript-eslint/parser ai-guard run`) so `.ts` files are parsed.

**One command sets up everything:**

```bash
npx eslint-plugin-ai-guard protect
```

It installs AI Guard as a devDependency (plus `@typescript-eslint/parser` in TypeScript projects), adds hooks for the coding agents the project uses (Claude Code, Cursor, Codex), adds a pre-commit gate, checks `CLAUDE.md`, `AGENTS.md` and MCP config, and prints one screen saying what is now protected. Running it again changes nothing. Preview with `--dry-run`; agents can read `--json`. See [protect](./docs/cli/protect.md).

Or install the package yourself as a development dependency:

```bash
# npm
npm install --save-dev eslint-plugin-ai-guard

# pnpm
pnpm add -D eslint-plugin-ai-guard

# yarn
yarn add -D eslint-plugin-ai-guard

# bun
bun add -d eslint-plugin-ai-guard
```

> [!NOTE]
> Once AI Guard is installed in a project, its CLI is `ai-guard` (`npx ai-guard run`). Before it is installed, use the package name: `npx eslint-plugin-ai-guard run`. A bare `npx ai-guard` in a project without AI Guard fetches a different npm package that happens to be called `ai-guard`.

### Add a badge to your README

```bash
npx eslint-plugin-ai-guard badge
```

It scans the project, writes the result to `.github/ai-guard-badge.json` (a [shields.io endpoint](https://shields.io/badges/endpoint-badge) file) and prints the Markdown for your README. The badge shows what the scan found: `passing`, a warning count or an error count. Commit the file. To keep the badge current, run the command in CI on pushes to your default branch; see [badge](./docs/cli/badge.md). Nothing is sent anywhere: shields.io reads the file from your repository.

### Requirements

- **Node.js:** `>= 20.0.0`
- **ESLint:** `>= 8.0.0` (Supports both Flat Config and legacy configs)
- **TypeScript (optional):** `@typescript-eslint/parser >= 6.0.0` for TypeScript AST parsing

---

## ESLint Configuration

### 1. Flat Config (ESLint 9 and 10: `eslint.config.mjs` / `eslint.config.js`)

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

### 2. Legacy Config (ESLint 8, or ESLint 9 with `ESLINT_USE_FLAT_CONFIG=false`)

```javascript
// .eslintrc.js
module.exports = {
  plugins: ['ai-guard'],
  extends: ['plugin:ai-guard/recommended'],
};
```

> [!NOTE]
> 2.0 will make the plain preset names (`recommended`, `strict`, `security`, `agent`) flat configs. To be ready, `.eslintrc` files can already use the aliases `plugin:ai-guard/legacy-recommended` (and `legacy-strict`, `legacy-security`, `legacy-agent`), which keep working after that upgrade. ESLint 10 no longer reads `.eslintrc` files at all.

### 3. With typescript-eslint's type-aware rules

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

---

## CLI Reference

AI Guard includes a full-featured CLI binary (`ai-guard`) that runs out of the box with zero ESLint configuration files required:

```bash
npx ai-guard <command> [options]                 # AI Guard installed in the project
npx eslint-plugin-ai-guard <command> [options]   # not installed (first run, one-off scans)
```

### Core Commands

| Command | Purpose | Common Options |
| :--- | :--- | :--- |
| `protect` | Set up everything in one step: install, agent hooks, pre-commit gate, agent-config check ([docs](./docs/cli/protect.md)) | `--agent <list>`, `--manager <name>`, `--check-installs`, `--no-install`, `--no-agent-hooks`, `--no-git-hook`, `--dry-run`, `--json` |
| `run` | Scan your workspace using AI Guard AST rules | `--path <dir>`, `--strict`, `--security`, `--json`, `--sarif`, `--fail-on <level>`, `--max-warnings <n>`, `--inline-suppressions <mode>` |
| `changed` | Fast CI scan — only scans modified files in git | `--pr`, `--staged`, `--base <branch>`, `--baseline [file]`, `--integrity <off\|report\|enforce>`, `--test-integrity`, `--inline-suppressions <mode>`, `--strict`, `--sarif`, `--sarif-output <file>`, `--fail-on <level>` |
| `verify` | One verdict for the current change ([docs](./docs/cli/verify.md)) | `--base <ref>`, `--staged`, `--preset <name>`, `--strict`, `--json` |
| `verify-deps` | Check npm and PyPI packages before they are installed ([docs](./docs/cli/verify-deps.md)) | `[packages...]`, `--base <ref>`, `--staged`, `--all`, `--pypi`, `--json`, `--sarif`, `--fail-on <level>`, `--no-openssf` |
| `scan-agent-config` | Scan agent instructions and MCP config ([docs](./docs/cli/scan-agent-config.md)) | `--path <dir>`, `--json`, `--sarif`, `--fail-on <level>`, `--update-lock` |
| `duplicates` | Report code a change copied from elsewhere in the repository ([docs](./docs/cli/duplicates.md)) | `--base <ref>`, `--staged`, `--all`, `--include-tests`, `--min-tokens <n>`, `--json`, `--sarif`, `--fail-on <level>` |
| `integrity` | Detect changes that weaken checks vs a base revision ([docs](./docs/integrity.md)) | `--base <ref>`, `--pr`, `--staged`, `--enforce`, `--json`, `--sarif`, `--accept <fingerprints\|all>` |
| `init` | Automatically detect environment & configure ESLint | `--preset <name>`, `--flat`, `--dry-run`, `-y, --yes` |
| `init-hooks` | Hooks for Claude Code, Cursor and Codex ([docs](./docs/integrations/agents.md)) | `--agent <list>`, `--check-installs`, `--no-stop-hook`, `--no-bash-guard`, `--dry-run` |
| `init-git-hook` | Pre-commit gate running `verify --staged` ([docs](./docs/integrations/git-hook.md)) | `--manager <name>`, `--check-deps`, `--dry-run` |
| `init-oxlint` | Add AI Guard to `.oxlintrc.json` ([docs](./docs/integrations/oxlint.md)) | `--preset <name>`, `--dry-run` |
| `init-context` | Generate prompt instruction files for AI coding agents | `-a, --all`, `--force`, `--dry-run`, `--rules <categories>` |
| `doctor` | Diagnose your ESLint, parser, and plugin environment | (No options needed — prints actionable diagnostic report) |
| `baseline` | Record existing findings, then report only new ones | `create`, `check`, `--fail-on <level>`, `--json`, `--mode <strict\|stable>`, `--preset <name>` |
| `badge` | Scan and write a README badge with the result ([docs](./docs/cli/badge.md)) | `--path <dir>`, `--preset <name>`, `--output <file>`, `--json` |
| `report` | Generate an interactive standalone HTML audit report | `--path <dir>`, `--preset <name>`, `--output <file>`, `--no-open`, `--json` |
| `preset` | Interactively select and switch active preset in config | (Interactive prompt with automatic config patch & backup) |
| `ignore` | Add standard ignore paths (`.next`, `dist`, `build`) to config | (Patches flat config or legacy ignores safely) |

**`run` exit codes:** `0` no errors · `1` errors found (or `--max-warnings` exceeded) · `2` scan did not run — the file passed to `--path` matches a built-in ignore pattern (`node_modules/`, `dist/`, `build/`, `generated/`, `vendor/`, …), so nothing was analyzed, or a file could not be parsed and was not checked (install `@typescript-eslint/parser` for TypeScript; `--fail-on none` exits `0`). Directory scans skip ignored files silently.

### CLI Usage Examples

```bash
# 0. Set up hooks, the pre-commit gate and the agent-config check in one step
npx eslint-plugin-ai-guard protect

# 1. Immediate scan of current directory (no install needed)
npx eslint-plugin-ai-guard run

# 2. Strict CI scan failing only on high-confidence issues
npx ai-guard run --strict --fail-on high

# 3. Pull Request scan (diffs against PR target branch)
npx ai-guard changed --pr --sarif --sarif-output results.sarif

# 4. Generate AI agent guardrails for Cursor, Claude Code, and Copilot
npx ai-guard init-context --all

# 5. Generate interactive HTML diagnostic report
npx ai-guard report --output ai-guard-report.html

# 6. Save existing issues as baseline and only fail on new regressions
npx ai-guard baseline create                 # writes .ai-guard-baseline.json (commit it)
npx ai-guard baseline check                  # exit 1 if any new finding
npx ai-guard baseline check --fail-on high   # fail only on new high-confidence findings
npx ai-guard baseline check --json           # machine-readable new findings

# 7. Fail a PR that skips tests, adds eslint-disable, or lowers coverage thresholds
npx ai-guard changed --pr --integrity enforce
```

### Inline suppressions never hide findings silently

AI Guard reads `eslint-disable` directives itself; ESLint's own inline config is disabled in AI Guard's private ESLint instance, so a comment cannot make a finding vanish without a trace. `--inline-suppressions` selects the policy:

| Mode | Effect |
|---|---|
| `allow` (default) | A covering directive hides the finding from totals and exit codes; it is listed under "Hidden by inline directives" (JSON `suppressedIssues`, step summary, SARIF `suppressedFindingsCount`) |
| `require-reason` | Only directives with a ` -- reason` hide findings (used by the Claude Code hook) |
| `ignore` | Directives never hide AI Guard findings (always used by the MCP server) |

This applies to `ai-guard run`, `changed`, the GitHub Action, the Claude Code hook and MCP. It does not change how your own `eslint .` treats directives. TypeScript comments (`@ts-ignore`, `@ts-nocheck`) never affect AI Guard findings; `ai-guard integrity` reports newly added ones.

---

## AI Agent Integration (`init-context`)

Standard linters only run **after** code has already been written. The `init-context` command shifts your guardrails left by embedding AI Guard's rules directly into the instruction files loaded by your AI coding tools:

```bash
npx ai-guard init-context --all
```

This generates three targeted context files:
1. **`CLAUDE.md`** — Automatically loaded by **Claude Code**
2. **`.cursorrules`** — Automatically loaded by **Cursor**
3. **`.github/copilot-instructions.md`** — Automatically loaded by **GitHub Copilot**

### How Shift-Left Works

```
AI Guard (init-context)
       ↓
Generates project guardrail files (CLAUDE.md, .cursorrules, copilot-instructions.md)
       ↓
AI coding assistant reads safety rules before generating code
       ↓
Model avoids floating promises, empty catches, and hardcoded secrets at prompt time
       ↓
AI Guard CLI & GitHub Action deterministically verifies the output in CI
```

This dual-layer defense minimizes review friction and ensures generated code meets your security standard on the first pass.

---

## Claude Code Integration

Using Cursor or Codex too? `npx ai-guard init-hooks` sets up every agent the project uses; see [Agent hooks](./docs/integrations/agents.md).

Two ways to use it with Claude Code. Pick one:

- **In a project (recommended):** `npm install --save-dev eslint-plugin-ai-guard`, then `npx ai-guard init-hooks --agent claude`. This writes the hooks into the project's `.claude/settings.json`, so everyone on the project gets them.
- **As a Claude Code plugin** (adds the MCP tools and the `/ai-guard:verify-changes` skill, and works in projects without AI Guard installed): `claude plugin marketplace add ai-guard-dev/eslint-plugin-ai-guard`, then `claude plugin install ai-guard@ai-guard-plugins`.

AI Guard integrates directly with [Claude Code](https://code.claude.com/docs/en/hooks) through hooks:

```bash
# One-command setup
npx ai-guard init-hooks --agent claude
```

- **PostToolUse** — after each edit, findings from the `agent` preset and newly weakened checks in the edited file are sent back to Claude (`decision: "block"` + `reason`, per the hooks protocol). Earlier versions printed plain stdout, which Claude Code does not show to Claude.
- **SessionStart + Stop** — before Claude finishes, [check integrity](./docs/integrity.md) runs on everything changed in the session. High-confidence weakenings (a new `.skip`, `eslint-disable`, lowered threshold…) block stopping once per finding set; advisories are shown to you, never block. The same hook then [verifies](./docs/cli/verify.md) lint findings and agent-config issues the session introduced (placeholder code, a canned return under a test runner, a hidden instruction in `CLAUDE.md`), which also block once. Skip both with `--no-stop-hook`.
- **PreToolUse (Bash)** — `git commit --no-verify` / `HUSKY=0` ask for confirmation. With `--check-installs` (opt-in, uses the npm registry), packages in install commands are checked first: names that don't exist are blocked; look-alikes of popular packages and releases from the last day ask you.

```bash
# Preview before applying
npx ai-guard init-hooks --agent claude --dry-run

# Use per-machine settings (gitignored)
npx ai-guard init-hooks --agent claude --local
```

**Agent preset rules (8):** `no-hardcoded-secret`, `no-eval-dynamic`, `no-empty-catch`, `no-sql-string-concat`, `no-floating-promise`, `no-client-exposed-secret`, `no-invisible-unicode`, `no-undeclared-import`

→ [Full documentation](./docs/integrations/claude-code.md)

---

## GitHub Action

The official AI Guard GitHub Action runs on PRs, detects changed files, provides step summaries, outputs SARIF 2.1.0, and posts inline PR annotations directly on GitHub:

```yaml
# .github/workflows/ai-guard.yml
name: AI Guard

on:
  pull_request:
    branches: [main, develop]
  push:
    branches: [main]

jobs:
  ai-guard-scan:
    name: AI Guard Code Review
    runs-on: ubuntu-latest

    permissions:
      contents: read
      security-events: write
      actions: read

    steps:
      - name: Checkout Code
        uses: actions/checkout@v4
        with:
          fetch-depth: 0 # Required for git diff comparison

      - name: Setup Node.js
        uses: actions/setup-node@v4
        with:
          node-version: 20
          cache: 'npm'

      - name: Run AI Guard
        id: aiguard
        uses: ai-guard-dev/eslint-plugin-ai-guard@v1
        with:
          preset: 'recommended'
          fail-on: 'high'
          changed-only: 'true'

      # The Action writes SARIF; this step sends it to Code Scanning.
      # if: always() uploads it even when the scan step fails the job.
      - name: Upload to GitHub Code Scanning
        if: always()
        uses: github/codeql-action/upload-sarif@v3
        with:
          sarif_file: ${{ steps.aiguard.outputs.sarif-file }}
          category: ai-guard
```

The Action annotates the pull request and writes the job summary by itself. Alerts in **Security → Code scanning** need the upload step.

### Action Inputs (`action.yml`)

| Input | Description | Default |
| :--- | :--- | :---: |
| `preset` | Rule preset: `recommended` \| `strict` \| `security` | `'recommended'` |
| `fail-on` | Severity threshold to fail CI: `high` \| `medium` \| `any` \| `none` | `'high'` |
| `changed-only` | Scan only files changed in this PR / commit | `'true'` |
| `path` | Target file or directory to scan | `'.'` |
| `upload-sarif` | Always write the SARIF file (`sarif-file` output) for an `upload-sarif` step, even when the scan produced none. The Action does not upload to Code Scanning by itself | `'true'` |
| `github-summary` | Write an execution breakdown to the GitHub Actions Job Summary | `'true'` |
| `working-directory`| Working directory for scanning (ideal for monorepos) | `'.'` |
| `package-manager` | Package manager: `auto` \| `npm` \| `pnpm` \| `yarn` | `'auto'` |
| `sarif-output` | Output filepath for generated SARIF report | `'ai-guard-results.sarif'` |
| `install-deps` | Install project dependencies prior to scanning | `'true'` |
| `baseline` | Committed baseline file; with `changed-only`, report only findings not in it | `''` |
| `integrity` | Check integrity: `off` \| `report` \| `enforce` (needs `changed-only` and `fetch-depth: 0`) | `'off'` |
| `test-integrity` | With `changed-only`, also flag tests the PR deleted, skipped, focused or weakened (needs `fetch-depth: 0`) | `'false'` |
| `inline-suppressions` | `allow` \| `require-reason` \| `ignore` for eslint-disable directives covering AI Guard findings | `''` (allow) |

### Action Outputs

| Output | Description |
| :--- | :--- |
| `issues-found` | Total number of issues found across scanned files |
| `high-confidence-count` | Number of high-confidence issues flagged |
| `medium-confidence-count` | Number of medium-confidence issues flagged |
| `files-scanned` | Count of files analyzed during the execution |
| `integrity-high-count` | High-confidence check-integrity findings (when `integrity` is enabled) |
| `integrity-advisory-count` | Advisory check-integrity findings (when `integrity` is enabled) |
| `sarif-file` | Absolute path to the generated SARIF 2.1.0 artifact |
| `duration-ms` | Total scan execution duration in milliseconds |

---

## SARIF & GitHub Code Scanning

AI Guard natively outputs **SARIF 2.1.0** (`Static Analysis Results Interchange Format`). When uploaded via the GitHub Action or `github/codeql-action/upload-sarif@v3`, findings integrate directly with GitHub Advanced Security:

- **Inline PR Annotations:** Direct comments on the exact source lines where flaws exist.
- **Security Dashboard:** Persistent alerts under your repository's `Security → Code scanning` tab.
- **Merge Protection:** Block merges automatically when high-confidence security or async bugs are detected.

### Visual Previews

#### Inline Pull Request Annotations
<img src="./assets/ss9.jpg" alt="AI Guard PR Inline Annotations" width="1000" />

#### GitHub Advanced Security Summary
<img src="./assets/ss10.jpg" alt="GitHub Advanced Security Summary for AI Guard" width="1000" />

#### Persistent Code Scanning Dashboard
<img src="./assets/ss11.jpg" alt="GitHub Code Scanning Alerts List" width="1000" />

---

## Rule Examples (Before & After)

### 1. `no-floating-promise` (Unhandled Promises)

```typescript
// ❌ BAD: Floating promise. Errors are dropped silently.
async function syncUserProfile(user: User) {
  sendTelemetryEvent('user_sync', user.id);
  database.save(user);
}

// ✅ GOOD: Awaited, explicitly handled, or marked with void
async function syncUserProfile(user: User) {
  await database.save(user);
  void sendTelemetryEvent('user_sync', user.id); // Explicitly unhandled
}
```

### 2. `no-hardcoded-secret` (Committed Credentials)

```typescript
// ❌ BAD: Secret committed inline
const client = new PaymentGateway({
  apiKey: 'sk-prod-983427598273498273948273',
});

// ✅ GOOD: Read from environment variable (offered as an editor suggestion)
const client = new PaymentGateway({
  apiKey: process.env.API_KEY,
});
```

### 3. `no-await-in-loop` (Sequential Latency Trap)

```typescript
// ❌ BAD: Consecutive awaits block each iteration sequentially
async function fetchAllUsers(ids: string[]) {
  const users = [];
  for (const id of ids) {
    users.push(await fetchUser(id));
  }
  return users;
}

// ✅ GOOD: Concurrently fetched with Promise.all (editor suggestion)
async function fetchAllUsers(ids: string[]) {
  return await Promise.all(ids.map((id) => fetchUser(id)));
}
```

### 4. `no-empty-catch` (Swallowed Errors)

```typescript
// ❌ BAD: Exception swallowed without trace
try {
  parseConfiguration(rawConfig);
} catch (e) {}

// ✅ GOOD: Logged, rethrown, or documented (Autofixable!)
try {
  parseConfiguration(rawConfig);
} catch (e) {
  logger.error('Configuration parsing failed', { error: e });
  throw e;
}
```

### 5. `no-sql-string-concat` (SQL Injection)

```typescript
// ❌ BAD: Dynamic string interpolation in SQL
const query = `SELECT * FROM users WHERE organization_id = '${orgId}' AND role = '${role}'`;
await db.query(query);

// ✅ GOOD: Parameterized query binding
const query = 'SELECT * FROM users WHERE organization_id = $1 AND role = $2';
await db.query(query, [orgId, role]);
```

---

## Automatic Remediation (Autofix)

Rules that have deterministic solutions provide automatic autofix handlers. Run ESLint's native `--fix` flag to automatically resolve them:

```bash
npx eslint . --fix
```

| Rule | Automatic Fix Behavior |
| :--- | :--- |
| `no-hardcoded-secret` | None. Editors offer `process.env.VARIABLE_NAME` as a suggestion; `--fix` never applies it, because the variable may not be set yet |

`no-await-in-loop` offers `await Promise.all(...)` as an editor suggestion only: running iterations in parallel changes their order and concurrency, so `--fix` never applies it.

`no-empty-catch` and `no-floating-promise` have no automatic fix on purpose. A fix that inserted a comment or `void` would make the finding disappear without handling the error, and an agent running `--fix` would do exactly that. Editors offer them as suggestions instead (rethrow; `await`, or `void` for an intended fire-and-forget call), which a person applies one at a time.

---

## Benchmarks

Every number below was measured on 25 December 2026 with the published 1.4.13 package on public repositories. The scripts and corpus are in [benchmarks/](./benchmarks/); the raw results, including each reviewed lint finding with its label, are in [benchmarks/results/1.4.13/](./benchmarks/results/1.4.13/README.md).

| What was measured | 1.4.11 | 1.4.13 |
| :--- | ---: | ---: |
| Real dependencies blocked (15 large projects, 9 JavaScript apps, 8 Python apps) | 0 of 1,812 | **0 of 1,816** |
| 2017 crossenv malware names blocked | 37 of 37 | **37 of 37** |
| Recently reported malicious npm packages blocked | not run | **150 of 150** |
| Recently reported malicious PyPI packages blocked | not run | **149 of 150** |
| Planted test weakenings reported by `ai-guard integrity` (12 repositories) | 69 of 70 | **69 of 70** |
| Rules identical in ESLint and Oxlint | 33 of 33 | **33 of 33** |
| Lint findings on the same 23 AI-assisted apps (`recommended` preset) | 1,839 | **552** |
| Reviewed lint findings that were right (a different sample for each version) | 33 of 114 (29%) | **72 of 160 (45%)** |

- **Dependencies:** 252 packages from a private index are skipped and not counted. Earlier versions of this page counted them, giving 0 of 2,064 for 1.4.11.
- **PyPI:** the one package not blocked is `argus-fim`, whose malware report was withdrawn.
- **Same apps:** all 33 findings judged right in the 1.4.11 review are still reported.

Lint precision is still the weak spot. The 1.4.13 sample comes from 25 apps that were not used to fix the rules. Its labels were drafted by an AI model (Claude) and have not been confirmed by a person, while the 1.4.11 labels were published as one person's judgment, so compare the two percentages with care. All 10 `no-undeclared-import` findings in the sample came from one repository; without that rule, 62 of 150 (41%) were right. The noisiest rules with 10 reviewed findings were `no-unsafe-deserialize` (0 right), `no-async-without-await` (1) and `no-unsanitized-html` (1).

The 1.4.11 write-ups explain the methods and rule fixes: [docs/benchmarks.md](./docs/benchmarks.md) for lint, [docs/evidence.md](./docs/evidence.md) for package and integrity checks.

### What AI Guard catches that conventional linters do not

Conventional linters either omit AI-specific hazards entirely or require heavyweight TypeScript type-checking (`parserOptions.project`) that significantly slows down CI:

| Pattern | AI Guard Rule | ESLint Core | `@typescript-eslint` |
| :--- | :--- | :---: | :--- |
| **Floating Promises** (unawaited async call) | [`no-floating-promise`](./docs/rules/no-floating-promise.md) | ❌ None | `@typescript-eslint/no-floating-promises` *(requires type info)* |
| **Async Array Callbacks** (`.map(async ...)`) | [`no-async-array-callback`](./docs/rules/no-async-array-callback.md) | ❌ None | Partial: `no-misused-promises` *(requires type info)* |
| **Empty Catch Blocks** (swallowed errors) | [`no-empty-catch`](./docs/rules/no-empty-catch.md) | `no-empty` *(weaker)* | ❌ None |
| **Hardcoded Secrets / API Tokens** | [`no-hardcoded-secret`](./docs/rules/no-hardcoded-secret.md) | ❌ None | ❌ None |
| **Raw SQL String Concatenation** | [`no-sql-string-concat`](./docs/rules/no-sql-string-concat.md) | ❌ None | ❌ None |
| **Missing Route Auth Middleware** | [`require-auth-middleware`](./docs/rules/require-auth-middleware.md) | ❌ None | ❌ None |
| **Missing Route Authorization Checks** | [`require-authz-check`](./docs/rules/require-authz-check.md) | ❌ None | ❌ None |
| **Dynamic `eval()` / `new Function()`** | [`no-eval-dynamic`](./docs/rules/no-eval-dynamic.md) | `no-eval` *(blanket ban)* | ❌ None |
| **Unsafe `JSON.parse(req.body)`** | [`no-unsafe-deserialize`](./docs/rules/no-unsafe-deserialize.md) | ❌ None | ❌ None |
| **Async Without Await** | [`no-async-without-await`](./docs/rules/no-async-without-await.md) | `require-await` | `require-await` *(type-aware)* |
| **Sequential Await in Loop** | [`no-await-in-loop`](./docs/rules/no-await-in-loop.md) | `no-await-in-loop` *(no fix)* | ❌ None |
| **Dead Code Branches (`if (true)`)** | [`no-dead-branch`](./docs/rules/no-dead-branch.md) | ❌ None | ❌ None |
| **Secrets exposed to the browser** (`NEXT_PUBLIC_*_SECRET`) | [`no-client-exposed-secret`](./docs/rules/no-client-exposed-secret.md) | ❌ None | ❌ None |
| **Trojan Source / hidden Unicode instructions** | [`no-invisible-unicode`](./docs/rules/no-invisible-unicode.md) | Partial: `no-irregular-whitespace` *(whitespace only)* | ❌ None |
| **Hallucinated / undeclared packages** | [`no-undeclared-import`](./docs/rules/no-undeclared-import.md) | ❌ None | ❌ None |
| **Unsanitized HTML sinks (XSS)** | [`no-unsanitized-html`](./docs/rules/no-unsanitized-html.md) | ❌ None | ❌ None |
| **Hardcoded secret fallbacks** | [`no-silent-fallback`](./docs/rules/no-silent-fallback.md) | ❌ None | ❌ None |
| **Elided / stubbed code left by agents** | [`no-placeholder-implementation`](./docs/rules/no-placeholder-implementation.md) | Partial: `no-warning-comments` *(TODO text only)* | ❌ None |

> [!TIP]
> **Minimal Type-Information Dependency:** 32 of 33 AI Guard rules operate in pure syntax/scope-analysis mode without `projectService` or `tsconfig.json`. The `no-floating-promise` rule optionally uses TypeScript parser services for higher recall on cross-module Promise calls, with syntax/scope-based heuristics as a zero-config fallback.

---

## Performance & Philosophy

- **Zero LLM Overhead:** AI Guard calls no AI model, has no token costs and adds no LLM latency. The lint rules and integrity checks run offline; only the opt-in package checks query the npm and PyPI registries and OSV.
- **100% Deterministic:** Every finding is derived strictly from Abstract Syntax Tree analysis. No probabilistic drift, no non-deterministic hallucinated findings.
- **Precision is measured, not assumed:** context-sensitive rules are at `warn` or `off` in the recommended preset, and precision on real AI-assisted apps is published per rule in [docs/benchmarks.md](./docs/benchmarks.md), including the rules that are still noisy.
- **Self-Scanning:** AI Guard enforces its own rules on its own codebase in CI using the `strict` preset.

---

## MCP Server (Model Context Protocol)

AI Guard includes a local MCP server that exposes its deterministic analysis engine to MCP-capable AI clients (Claude Code, Claude Desktop, and other MCP-compatible integrations).

```bash
npx --yes --package eslint-plugin-ai-guard ai-guard-mcp
```

**Available tools:**

| Tool | Description |
| :--- | :--- |
| `ai_guard_scan_file` | Scan a single JS/TS file with structured findings |
| `ai_guard_scan_diff` | Scan changed files in git diff (including newly created untracked JS/TS files) |
| `ai_guard_scan_project` | Scan a bounded workspace directory (at most 500 files; fails instead of truncating) |
| `ai_guard_rules` | List rules and presets, or look up specific rules (`rules: ["no-floating-promise"]`) with remediation and docs link |
| `ai_guard_check_integrity` | Report checks weakened by current Git changes (new suppressions, skipped/removed tests, lowered configs, removed CI steps), with `tier` and `hasBlockingFindings` |
| `ai_guard_verify_change` | One verdict before calling work done: introduced lint findings, weakened tests and agent-config issues (`pass`, `blocking`, `disclosures`) |
| `ai_guard_scan_agent_config` | Check CLAUDE.md, AGENTS.md, skills and MCP config for hidden text and prompt injection |
| `ai_guard_fix` | Apply deterministic autofixes to one file; returns a diff and writes only with `apply: true` |
| `ai_guard_check_package` | Check npm or PyPI packages before installing them: missing names, look-alikes of popular packages, new or rarely used packages, install scripts (the only tool that uses the network: `registry.npmjs.org`, `pypi.org`) |

All tools declare an `outputSchema`; the text content is the same result as compact JSON. Scan tools accept `maxIssues` (default 50, errors first, exact `totalIssues` and `truncated`). The `verify_changes` prompt runs the scan → fix → rescan loop.

**Claude Code configuration** (project-root `.mcp.json`):

```json
{
  "mcpServers": {
    "ai-guard": {
      "type": "stdio",
      "command": "node",
      "args": ["/absolute/path/to/ai-guard/dist/mcp/server.js"],
      "env": { "AI_GUARD_WORKSPACE": "/absolute/path/to/project" }
    }
  }
}
```

The SDK in-memory and built STDIO integrations are tested, plus a headless Claude Code CLI smoke test (see the MCP guide for scope). Use the built checkout to test unreleased changes. Scan, fix, then rescan; a partial or failed scan is never clean. For setup, result status, limits, and client verification scope, see [**`docs/mcp-server.md`**](./docs/mcp-server.md).

### Glama listing

<a href="https://glama.ai/mcp/servers/ai-guard-dev/eslint-plugin-ai-guard"><img width="380" src="https://glama.ai/mcp/servers/ai-guard-dev/eslint-plugin-ai-guard/badge" alt="AI Guard MCP server" /></a>

AI Guard is listed on [Glama](https://glama.ai/mcp/servers/ai-guard-dev/eslint-plugin-ai-guard). There you can browse the server's tools, check its quality score, and test it online with [MCP Inspector](https://glama.ai/mcp/inspector).


---

## Learn More & Ecosystem

Visit [getaiguard.dev](https://getaiguard.dev) to explore interactive documentation, rule catalogs, benchmarks, and deep-dive engineering articles.

### Official Links

- **Website:** [https://getaiguard.dev](https://getaiguard.dev)
- **GitHub Organization:** [https://github.com/ai-guard-dev](https://github.com/ai-guard-dev)
- **Repository:** [https://github.com/ai-guard-dev/eslint-plugin-ai-guard](https://github.com/ai-guard-dev/eslint-plugin-ai-guard)
- **npm Registry:** [https://www.npmjs.com/package/eslint-plugin-ai-guard](https://www.npmjs.com/package/eslint-plugin-ai-guard)
- **GitHub Action:** [ai-guard-dev/eslint-plugin-ai-guard@v1](https://github.com/ai-guard-dev/eslint-plugin-ai-guard)

### Pairs well with

- [landmines](https://github.com/interfere-inc/landmines): Oxlint rules for the test shortcuts agents take to get a green check (mocking the thing under test, fixed sleeps, retried flakes, raised timeouts). Its `no-silent-catch` covers swallowed promise rejections in more depth than `ai-guard/no-empty-catch`.
- [anti-slop](https://github.com/dmmulroy/anti-slop): Oxlint rules for type-level slop (chained assertions, unsafe dictionaries, `unknown` plumbing).


---

## Acknowledgements

The instructions `ai-guard init-context` writes for coding agents draw on the [OpenSSF Security-Focused Guide for AI Code Assistant Instructions](https://best.openssf.org/Security-Focused-Guide-for-AI-Code-Assistant-Instructions) from the OpenSSF Best Practices Working Group. AI Guard's checks then verify, without a model in the loop, what those instructions ask for.

Package checks use OpenSSF data: malicious versions from the [OpenSSF Malicious Packages](https://github.com/ossf/malicious-packages) project and vulnerabilities through [OSV](https://osv.dev), and [OpenSSF Scorecard](https://scorecard.dev) scores through [deps.dev](https://deps.dev), as the OpenSSF [Concise Guide for Evaluating Open Source Software](https://best.openssf.org/Concise-Guide-for-Evaluating-Open-Source-Software) recommends. The workflow checks in `scan-agent-config` follow the countermeasures in the OpenSSF guide [Finding and Fixing Vulnerabilities Using AI](https://best.openssf.org/Finding-and-Fixing-Vulnerabilities-Using-AI/).

---

## Contributing

We welcome contributions, new rule ideas, bug reports, and false-positive reports!

1. Check out our [Contributing Guide](CONTRIBUTING.md) for local setup and testing standards.
2. Review our [Security Policy](SECURITY.md) to report vulnerabilities responsibly and to verify a signed release. The [security assurance case](docs/assurance-case.md) covers the threat model and limits.
3. See [Governance](GOVERNANCE.md) for who maintains AI Guard and how decisions are made, and the [Code of Conduct](CODE_OF_CONDUCT.md).
4. Check open issues or submit new ones on our [Issue Tracker](https://github.com/ai-guard-dev/eslint-plugin-ai-guard/issues).

---

## License

[MIT](LICENSE) © AI Guard Authors. Free and open source forever.
