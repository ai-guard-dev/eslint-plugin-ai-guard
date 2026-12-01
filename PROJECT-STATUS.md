# AI Guard — Project Status and Roadmap

_Last updated: 1 December 2026. Covers commits `47834f4` and `da4f5e5` on `main` and the 1.4.8 release preparation._

The next release adds five new rules and two analysis engines and fixes the first-run experience. **Decision (1 Dec 2026): it ships as 1.4.8, without breaking changes.** The plain preset names stay eslintrc configs as in 1.x; the one-line flat configs are `configs['flat/<preset>']`; `legacy-*` names are aliases so `.eslintrc` users can prepare for 2.0, which will flip the plain names to flat configs. `verify --strict` does not fail on duplicates. 1.4.8 also adds `ai-guard badge` (README badge from a scan). This document records what changed, how each change was validated, what is still open, and what to build next.

---

## Contents

1. [Summary](#1-summary)
2. [What changed](#2-what-changed)
3. [How the new engines were validated](#3-how-the-new-engines-were-validated)
4. [Breaking changes deferred to 2.0](#4-breaking-changes-deferred-to-20)
5. [Known limitations and open follow-ups](#5-known-limitations-and-open-follow-ups)
6. [Roadmap: features to add](#6-roadmap-features-to-add)
7. [Growth and distribution plan](#7-growth-and-distribution-plan)
8. [Release checklist](#8-release-checklist-148-now-reuse-for-200)

---

## 1. Summary

| Area | Before (1.4.7) | Now (unreleased, `main`) |
|---|---|---|
| ESLint rules | 27 | **33** |
| First-run command | `npx ai-guard protect`, which resolved an unrelated npm package named `ai-guard` | `npx eslint-plugin-ai-guard protect` works without installing first |
| Flat config | Manual `plugins` + `...configs.recommended.rules` | One line: `export default [aiGuard.configs['flat/recommended']]` |
| Package size | 14.3 MB unpacked, 3.1 MB packed | 4.6 MB unpacked, 1.1 MB packed |
| Agent-config scanning | Remote-code hooks and secrets | Also the Mini Shai-Hulud persistence technique (SessionStart scripts, auto-run VS Code tasks), Cursor and Codex hook files, hook fingerprints in the lock file |
| Invented APIs | Invented *packages* only (`no-undeclared-import`) | Invented *exports and subpaths* of real packages (`no-unknown-export`) |
| Duplicated code | Consecutive duplicate blocks only (`no-duplicate-logic-block`, off by default) | `ai-guard duplicates` and duplicate disclosures in `verify` |
| Tests | 2,119 | 2,346 (2,316 pass on Windows; the other 30 also fail on 1.4.7 and are environmental) |

---

## 2. What changed

### 2.1 First contact (commit `47834f4`)

- **Working install command.** The package now has a bin named `eslint-plugin-ai-guard`, so `npx eslint-plugin-ai-guard <command>` works in a project that has not installed AI Guard. A bare `npx ai-guard …` there would fetch an unrelated npm package called `ai-guard`. The README and the `protect`, getting-started and CLI-overview docs now use the package name for first runs. `tests/ci/package-bins.test.ts` guards the bin.
- **Native flat-config presets.** `aiGuard.configs.recommended`, `strict`, `security` and `agent` are complete flat configs that register the plugin themselves. The eslintrc versions are `legacy-recommended`, `legacy-strict`, `legacy-security` and `legacy-agent`. `ai-guard init` writes the one-line form, and `ai-guard preset` rewrites old eslintrc references.
- **Smaller package.** Sourcemaps are no longer published (set `AI_GUARD_SOURCEMAP=1` to build them). The CLI, hook and MCP bundles are minified with function names kept, so stack traces stay readable. They load `@typescript-eslint/utils`, already a dependency, instead of each bundling a copy.

### 2.2 Agent configuration: Mini Shai-Hulud persistence (commit `da4f5e5`)

The Mini Shai-Hulud npm worm (2026) persisted by adding a SessionStart hook to `.claude/settings.json` that runs `node .claude/setup.mjs`, plus an auto-run task in `.vscode/tasks.json`. It then committed both to other repositories.

| New check | Severity | What it reports |
|---|---|---|
| `session-start-script` | warning | A SessionStart hook in project settings (Claude Code, Cursor, Codex) that runs a repository script. AI Guard's own hooks, installed plugins' hooks and inline commands such as `cat NOTES.md` are not reported. |
| `autorun-task` | warning | A VS Code task with `"runOn": "folderOpen"`. |
| `hook-unapproved` | warning | With a lock file: a hook or auto-run task that is new or changed since `--update-lock`. |

- **More files scanned.** `.cursor/hooks.json`, `.codex/hooks.json` and `.vscode/tasks.json`.
- **Hooks in the lock file.** `--update-lock` now records hook fingerprints. Lock files from 1.4.x have no hook entries, so hooks are checked only after the next `--update-lock`; upgrading never floods a project with findings.
- **Reported by `verify` too.** These checks run inside `verify`, so the pre-commit gate and the agent Stop hook report them as well.

### 2.3 New rules (33 total)

| Rule | Category | recommended | strict | Catches |
|---|---|---|---|---|
| `no-unknown-export` | AI Patterns | warn | error | Names, subpaths and default imports the installed package does not export: `import { useQueryState } from 'react-router'`. Suggests the closest real export. See section 2.5. |
| `no-stale-api` | AI Patterns | warn | error | APIs the installed version removed, which models keep writing from older training data: `ReactDOM.render` on React 19, `useHistory` on React Router 6, the openai v3 client, AI SDK 3 stream helpers, supabase-js v1 auth, Express 5 removals, Pages Router APIs under the Next.js `app/` directory. Each catalogue entry cites its migration guide (`src/rules/ai-patterns/stale-api-catalog.ts`). |
| `no-unvalidated-cast` | Reliability | off | error | `(await res.json()) as User`, `JSON.parse(x) as T`, `req.body as T` without runtime validation. TypeScript only. |
| `no-insecure-random` | Security | warn | error | `Math.random()` used for tokens, passwords, one-time codes, nonces, salts and reset or invite codes, followed through callbacks. |
| `no-jwt-decode-as-verify` | Security | warn | error | `jsonwebtoken` `decode()` in a file that never calls `verify()`. |
| `no-permissive-cors` | Security | warn | error | CORS that accepts every origin (`origin: true`, an allow-all callback, a reflected `Origin`) while allowing credentials. |

The `security` preset now has 14 rules.

### 2.4 Rule options

`no-silent-fallback` has three opt-in checks. They are off by default, so the presets report exactly what they did before:

- `checkNullishReturns`: `catch { return null }`, `return undefined`, `return ''` or a bare `return;` around an awaited call.
- `checkLogAndContinue`: a catch that only calls `console.log`, `warn`, `info` or `debug` and carries on.
- `checkCatchContinue`: `catch { continue; }` inside a loop.

### 2.5 The module-export engine (`src/utils/module-exports/`)

`no-unknown-export` is built on an offline engine that works out what a package exports. Its central rule: **it reports only when it has proven the complete export list.** Anything it cannot analyse statically makes the result incomplete, and the rule then stays silent.

| Part | What it does |
|---|---|
| `resolve.ts` | Node's `exports` algorithm (subpath keys, `*` patterns, `null` targets, nested conditions), taking the targets of *every* standard condition together. Custom conditions are ignored. Falls back to `main`, `module` and `browser`, then file lookup. |
| `analyze.ts`, ESM | Export declarations, specifiers, `export * from` followed across files and packages. |
| `analyze.ts`, CommonJS | A scope-aware version of Node's `cjs-module-lexer` rules, plus esbuild's `__export`/`__toCommonJS`, Babel's re-export loop, `Object.assign`, and `module.exports = <local object, class or function>`. A shadowed `exports` (UMD factories, helper parameters, modules bundled inside the file) is told apart from the module's own. |
| `analyze.ts`, declarations | `.d.ts` analysis with TypeScript's rules: the implicit export of every top-level declaration, `export =` namespaces and class statics, `@types` fallback. |
| `augment.ts` | Module-augmentation detection (`declare module 'pkg'`) in the project and in installed packages that depend on `pkg`. |
| `parse.ts` | espree for JavaScript; typescript-estree, loaded lazily, for declarations. |

**New dependency:** `espree`, the parser ESLint already ships with. It is declared so it resolves under pnpm and inside Oxlint.

### 2.6 Duplicate-code detection (`cli/utils/clones/`)

| Part | What it does |
|---|---|
| `tokenize.ts` | Real parser tokens. Identifiers and literals are normalized, so copies with renamed variables or changed strings still match. Comments, imports, re-exports and type declarations are dropped. |
| `detect.ts` | MOSS-style winnowing (k = 25, w = 20), which guarantees that every shared run of 44 or more tokens is found. Seeds are confirmed token by token and extended to the maximal identical region. |
| `run.ts` | Git integration, a per-file token cache, and diff scoping. |
| `ai-guard duplicates` | Diff-scoped by default (`--base`, `--staged`), `--all` for a repository audit, terminal, JSON and SARIF output (`ai-guard-duplicates` slot), `--fail-on warning`. |
| `verify` | Discloses duplicates the change introduced. They never block. `--no-duplicates` turns them off; duplicates are skipped in repositories with more than 1,000 candidate files. |

**Precision filters.** A clone must be at least 50 tokens and 6 lines of code on *both* sides, and contain at least 8 keywords or operators. The detector rejects:

- lists of values and regions that are mostly multi-line text;
- framework idioms, meaning fragments found in 5 or more files the change did not touch (a whole function copied whole is always reported);
- one-line edits inside code that was already duplicated.

### 2.7 Supporting changes

- **Docs:** new pages `docs/cli/duplicates.md` and `docs/rules/no-*.md` (6 pages). Updated: `docs/cli/scan-agent-config.md`, `docs/cli/verify.md` and `docs/rules/no-silent-fallback.md`. The README counts and tables are updated, the CHANGELOG has an `[Unreleased]` section, and the docs site sidebar lists the new command.
- **MCP:** findings from `ai_guard_verify_change` can have `source: "duplication"`.
- **Oxlint parity:** 33 of 33 rules give identical results in ESLint and Oxlint. Two new parity fixtures were added under `tests/fixtures/oxlint/`.
- **Refactors:** `isDefaultIgnored` moved to `cli/utils/eslint-runner.ts`; the parser loaders are shared between the two engines.

---

## 3. How the new engines were validated

Both engines are checked against ground truth by scripts committed to the repository, not only by unit tests.

### `no-unknown-export`: `node scripts/validate-module-exports.mjs [--types]`

The script runs over every package installed in this repository (408). It compares the engine with **Node's own loader** (`import * as ns from 'pkg'`) and, with `--types`, with the **TypeScript compiler** (`checker.getExportsOfModule`). Any name the reference sees that the engine misses while claiming completeness counts as a false-positive risk.

| Check | Packages with a proven export list | Missed names |
|---|---|---|
| Runtime vs Node | 293 of 380 (77%) | 0 |
| Types vs TypeScript | 255 of 288 (89%) | 0 |

**Bugs it found and fixed before release:**

1. A `main` field pointing at its own directory caused infinite recursion.
2. A `browser` field replaced a missing `main` (it should be `index.js`).
3. TypeScript's implicit export of top-level `.d.ts` declarations was missing.
4. `export = Class` static members were missing.
5. Module augmentation was not detected.
6. `dist/` was skipped when scanning installed packages for augmentations.

**Real-code check:** the rule run over this repository's own 232 files produced 0 findings, with overhead within run-to-run noise (10.6 s with the rule off, 10.2 s with it on, 6.9 s once the cache is warm).

### Duplicates: `node scripts/validate-clones.mjs`

The script builds a temporary repository from this project's `src/` and `cli/`. It then adds copies of 40 real functions in four variants, copies broken up after every line, and real functions from another code base (espree).

| Measure | Result |
|---|---|
| Recall: exact, renamed, reformatted, changed literals | 38 to 39 of 40 each. Every miss is a function made mostly of template text or one object literal, excluded by design. |
| Copies broken up after every line | 0 reported |
| Unrelated functions (espree) | 0 reported. Only 6 functions passed the script's size cut-off out of the intended 30, so this check is thin and should be widened. |

**Problems found by reading `--all` results, and fixed:**

1. Template literals inflated the line counts.
2. Size was checked on one side only.
3. Data tables slipped through.
4. Adjacent findings duplicating different code were merged.
5. A few shared boundary tokens made two clones look like one.
6. Copies pasted into several new files were mistaken for an established idiom.
7. A structural-ratio filter hid the largest real duplicate, the 84 lines copied between `run.ts` and `changed.ts`.

---

## 4. Breaking changes deferred to 2.0

1.4.8 ships none of these as breaking. The preset flip and `--strict` duplicates are what 2.0 would change:

| Change | Who is affected | Migration |
|---|---|---|
| `configs.recommended` (and `strict`, `security`, `agent`) are flat configs | `.eslintrc` users with `extends: ['plugin:ai-guard/recommended']` | Use `plugin:ai-guard/legacy-recommended`, or run `npx ai-guard preset`. ESLint 10 no longer reads `.eslintrc` at all. |
| Named exports `recommended`, `strict`, `security`, `agent` are flat configs | Code that imported them as eslintrc objects | Use `configs['legacy-…']` |
| `verify --strict` fails on duplicates (they are disclosures) | CI running `verify --strict` | Add `--no-duplicates`, or fix the duplicates |
| New `recommended` warnings (`no-stale-api`, `no-unknown-export`, `no-insecure-random`, `no-jwt-decode-as-verify`, `no-permissive-cors`) | Projects running with `--max-warnings 0` | Fix the findings, or set the rule to `off` |

Spreading `...aiGuard.configs.recommended.rules` into your own config object keeps working.

---

## 5. Known limitations and open follow-ups

### Limitations, by design

- **`no-unknown-export` needs a provable export list.** It stays silent for packages whose exports cannot be proven statically: 23% of runtime entries here (factory-built exports, UMD, conditional exports).
- **Declaration analysis needs TypeScript installed.** Without it, TypeScript files are checked against runtime exports only.
- **Built-ins are checked in JavaScript files only,** against the Node version running ESLint. Linting on an older Node than the project targets can report newer APIs.
- **The duplicate detector excludes low-logic code.** Functions that are mostly template text, or one object literal with fewer than 8 keywords and operators, are never reported.
- **`no-stale-api` covers 8 packages so far.** The catalogue is meant to grow through contributions.

### Open follow-ups, in priority order

- [ ] **Fix the 24 `no-unvalidated-cast` findings** in AI Guard's own `cli/` under `--strict`. They are `JSON.parse(…) as T` casts; validate or narrow them from `unknown`.
- [ ] **Remove the duplicates this work introduced.** `ai-guard duplicates --base 809f858` lists them: the repeated preamble of the new rules, the command output scaffolding shared by `duplicates`, `verify-deps` and `scan-agent-config`, and three repeated blocks in `module-exports/analyze.ts`.
- [ ] **Turn the remaining behaviour-changing autofixes into suggestions:** `no-await-in-loop` (changes ordering and concurrency) and `no-hardcoded-secret` (introduces an `undefined` env var). The 1.4.7 principle is that `--fix` never hides or changes behaviour.
- [ ] **Allow rule options in presets.** The CLI, MCP, Oxlint setup and registry test assume preset entries are plain levels, so `strict` cannot enable the `no-silent-fallback` options yet.
- [ ] **Bring the package under 2 MB.** It needs shared chunks across the CLI, hook and MCP bundles. This is blocked by files that resolve the package root as `../..` from their own location.
- [ ] **Add an ESLint 8, 9 and 10 CI matrix on Node 20.19, 22 and 24,** plus a clean-project smoke test that installs the packed tarball.
- [ ] **Make the 30 Windows-only test failures pass.** Short temp paths (`VAISHN~1`) and git's default branch of `master` versus `main` cause them.
- [ ] **Widen the clone validation's unrelated-code sample.** Its size cut-off left only 6 of the 30 intended espree functions.
- [ ] **Ask npm support about the unused `ai-guard` package name** (one 0.0.2 release, no bin).
- [ ] **Pin the Claude Code plugin to 2.0.0 after release.** It lives in `plugins/ai-guard/package.json`, with versions also in `server.json`, `src/index.ts` and `src/mcp/create-server.ts`.

---

## 6. Roadmap: features to add

Impact and complexity are estimates. Complexity: S = 1–3 days, M = 1–3 weeks, L = a month or more, for two part-time maintainers.

### Next (Q1 2027)

| Feature | Problem it solves | How (deterministic) | Impact | Complexity |
|---|---|---|---|---|
| **Reviewer brief**: `ai-guard brief` and a PR comment from the Action | The verification bottleneck: 76% of developers say AI generates code faster than they can verify it (Sonar, 2026) | One short comment per PR: new dependencies with verdicts, tests touched or weakened, new suppressions, auth or route changes, new env vars, duplicates, files outside `src/`. All of this is already computed by `verify`. | Very high | M |
| **Agent-PR study** | No public data on how often coding agents weaken checks | Run `integrity` and `duplicates` over 500–1,000 public agent-authored PRs and as many human PRs; publish the rates with the dataset and script. This also validates precision before recommending `enforce` by default. | Very high (launch asset) | M |
| **Verified badge and `ai-guard stats`** | Teams cannot see what the tool did; nobody can see that a repo uses it | Hooks append to `.ai-guard/log.jsonl` (gitignored); `stats` prints "this week: 41 findings, 37 fixed by the agent". The Action writes a shields.io endpoint for an "AI Guard: verified" badge. No server, no telemetry. | High | S–M |
| **Env drift check** in `verify` | Agents add `process.env.NEW_KEY` without telling anyone | Report env vars read for the first time that are missing from `.env.example`, a zod or t3-env schema, or `turbo.json`. | Medium | S |
| **typescript-eslint companion config** | Duplicate reports when type-aware rules are also on | `configs['with-typescript-eslint']` turns off `no-floating-promise`, `no-async-without-await` and `no-await-in-loop`. | Medium | S |
| **Agent-actionable messages** | Agents fix findings faster with one clear instruction | End every message with a single imperative fix; reuse the MCP remediation text. | Medium | S |
| **CLI cleanup** | 20 commands in a flat list; inconsistent defaults | Grouped `--help` (Setup, Scan, Verify, Maintenance); merge `changed --test-integrity` into `integrity`; one `--fail-on` default; deprecate `init-claude`. | Medium | M |
| **GitLab Code Quality output** | GitLab merge requests show only this format, not SARIF | `--format gitlab` for `run`, `changed` and `duplicates`. | Medium | S |
| **Async API catalogue for `no-floating-promise`** | Low recall without type information | A bundled list of async APIs from common packages (`fs/promises`, Prisma, Mongoose, axios, Supabase, Stripe, OpenAI and Anthropic SDKs). | Medium | S–M |
| **Grow `no-stale-api`** | 8 packages covered | Community entries; label them `good first issue`. | Medium | S each |

### Later (Q2–Q3 2027)

| Feature | Problem it solves | How | Impact | Complexity |
|---|---|---|---|---|
| **Auth coverage for Next.js, Hono and tRPC** | `require-auth-middleware` and `require-authz-check` cover only Express and Fastify | Next.js `"use server"` actions and `route.ts` handlers touching data without a session check; Hono middleware; tRPC `publicProcedure` mutations. | High | L |
| **Hardcoded test answers** | Agents hardcode expected outputs into lookup tables to get tests passing | Flag new literals in `src/` whose keys or values match test expectations changed in the same diff. | High | M |
| **`verify-deps` for MCP servers** | `.mcp.json` launches packages with `npx -y` unchecked | Run the package checks on MCP server packages. | Medium | S |
| **Fewer, merged MCP tools** | Nine tool definitions use agent context | One `ai_guard_scan` with a `target`; an allowlist via `AI_GUARD_MCP_TOOLS`. | Medium | S |
| **Silent-failure checks in presets** | The `no-silent-fallback` options are opt-in only | After preset options are supported, enable them in `strict`. | Medium | S (after the follow-up) |
| **Scope guard** (`verify --scope 'src/billing/**'`) | Agents make drive-by edits outside the task | Report changed files outside the declared scope. Validate demand first. | Low–medium | S |
| **Design partners** | No external precision data or case studies | 3–5 teams that use agents heavily run `verify` in CI and share before-and-after numbers. | High | M (ongoing) |

### Deliberately not planned

- **An LLM-powered review or fix mode.** It gives up the determinism that separates AI Guard from LLM reviewers such as CodeRabbit, and brings cost and API keys.
- **A VS Code extension.** The ESLint extension already shows the rules.
- **More languages.** Depth in JavaScript and TypeScript for coding agents is the position competitors cannot easily match.
- **Rules added for the count.** Every rule needs real evidence of AI generating the pattern and a validated low false-positive rate.

---

## 7. Growth and distribution plan

Context from the November 2026 analysis:

- **The download number needs care.** 47% of the 12-month downloads (40,954) arrived between 20 and 27 November, at about 2,400 a day with no weekend dip, which suggests automation. The organic baseline before that was about 110 a day.
- **Measure active repositories instead of downloads.** Count public repos with the package in `package.json`, the Action in a workflow, or AI Guard hooks in `.claude/settings.json`.
- **The main competitor is aislop:** 782 stars and about 129,000 downloads a month. It grew through a scan that needs no install, a 0–100 score and a README badge.

**Plan, in order:**

1. **Gate 1, done on `main`:** the first command works and flat config is one line. Release 2.0.0.
2. **Submit to the directories:**
   - The Claude plugin directory.
   - The `awesome-claude-code` list (via its issue template, not a PR).
   - awesome-mcp-servers, Smithery, Glama, PulseMCP and mcp.so.
   - The Cursor directory.
   - The GitHub Marketplace listing for the Action.
3. **Publish the agent-PR study**, then post it to:
   - Hacker News (Show HN): "AI Guard – stops coding agents deleting tests to go green (deterministic, no LLM)".
   - r/ClaudeAI, r/ClaudeCode, r/cursor and r/ChatGPTCoding: a 30-second clip of the Stop hook blocking a `.skip`.
   - r/javascript, r/node and r/typescript: technical write-ups such as how `no-unknown-export` proves completeness.
   - Newsletters: JavaScript Weekly, Node Weekly, Bytes, Console.dev and TLDR.
4. **Write a security post** on detecting Mini Shai-Hulud-style persistence, and offer co-posts to Socket and Sonar (AI Guard complements them).
5. **Ship the badge, stats and reviewer brief.** Every badge and PR comment spreads the tool.
6. **Turn users into contributors:** `good first issue` labels (`no-stale-api` entries), GitHub Discussions, and answers within 24 hours.

**Ground rules:** no bought or swapped stars, no posting the same thing to many subreddits, always disclose that we built it, and every post links to something that works.

---

## 8. Release checklist (1.4.8 now; reuse for 2.0.0)

- [x] Bump the version (1.4.8 done) in `package.json`, `server.json`, `src/index.ts` (fallback), `src/mcp/create-server.ts` and `plugins/ai-guard/package.json` (after publishing).
- [ ] Move the CHANGELOG `[Unreleased]` section to `[2.0.0]` with the date; keep the "Breaking" section first.
- [ ] Run `npm run typecheck`, `npm run test`, `npm run lint`, `npm run lint:self`, `npm run test:oxlint` and `npm run docs:build`.
- [ ] Run `node scripts/validate-module-exports.mjs`, `node scripts/validate-module-exports.mjs --types` and `node scripts/validate-clones.mjs`.
- [ ] Run `npm pack` and install the tarball into a fresh project; check `npx eslint-plugin-ai-guard protect --dry-run` and `npx eslint-plugin-ai-guard run`.
- [ ] Publish to npm, then publish to the MCP Registry (manual workflow).
- [ ] Pin the Claude Code plugin to `2.0.0` and move the `v2` Action tag.
- [ ] Update `ROADMAP.md` from section 6 of this document.
