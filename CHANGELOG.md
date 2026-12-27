# Changelog

All notable changes to this project will be documented in this file.

## [Unreleased]

## [1.4.15] — 2026-12-27

### Added

- `no-hardcoded-secret` reports a complete provider key passed straight into a call, such as `new Stripe('sk_live_…')`. The Python checks do the same.

### Fixed

- The Claude Code command guard (`git commit --no-verify`, `HUSKY=0`) also covers Claude Code's PowerShell tool, which it uses mostly on Windows. Run `npx ai-guard protect` again to update an existing setup.
- The guard's message shows the command as it was written, and only once.

### Changed

- The npm description covers coding agents, weakened tests and package checks.

## [1.4.14] — 2026-12-27

### Added

- `ai-guard protect` tests the agent hook after adding it and reports the result. `protect --remove` takes the hooks and the pre-commit gate out again. The agent that runs the command is always set up.
- `ai-guard integrity --turn-off <check>` and `--turn-on <check>` switch a single integrity check off or on for a project. The change is visible in review and refused in CI, and agents need the user's confirmation.
- When a coding agent runs AI Guard in a project without its hooks, it prints a short suggestion to ask the user about turning them on. Nothing is set up without that. `AI_GUARD_NO_SETUP_OFFER=1` switches it off.
- A `secure-project` skill (`skills/`) that agents can use in projects without AI Guard.
- The release signature is also attached to the GitHub release as a file (`.intoto.jsonl`).
- SLSA Build Level 2 is stated in SECURITY.md for releases after 1.4.12.
- Fuzz tests for the parsers of install commands, package names, TOML, INI, JSONC and Python strings.

### Changed

- Agent hooks are faster: checking one edit took a median of 2.5 s instead of 6.0 s on a slow Windows PC, with the same findings on 2,936 real files. The engine is now one bundled file.
- Hook messages name AI Guard, so it is clear which tool stopped the agent.
- Claude Code hooks work when Claude has changed into a subfolder.
- Updated build and documentation tools with known vulnerabilities (esbuild, Vite). They were never part of the published package.

### Fixed

- `no-hardcoded-secret` reports complete Stripe, OpenAI, Anthropic, AWS, GitHub, GitLab, Slack and npm keys under any name (`stripe = 'sk_live_…'`, `key = 'ghp_…'`). The Python checks do the same. It no longer reports password hashes, translated labels, or fake keys under 12 characters in tests.
- `no-unsafe-deserialize` follows generic names such as `data` and `body` to their origin. File contents, the program's own cache or Redis values, and bodies whose signature is checked first are not reported. Test files are skipped.
- `no-async-without-await` no longer reports functions that must return a promise: typed variables and class fields, functions assigned to a property, class methods and exported functions that declare `Promise<…>`, and classes with `implements`. Test files are skipped.
- `no-unsanitized-html` recognises JSON-LD built from literals through `.map()` or imported constants, and reports CSS in a `<style>` element only when its source is known to be untrusted.
- `no-empty-catch` no longer accepts a directive whose reason is only filler, such as `// eslint-disable-next-line -- ok`. Thanks to @milesrowan.

## [1.4.13] — 2026-12-24

### Security

- `ai-guard report` opens the browser without a shell, so a folder or file name can no longer run commands. This only affected installs without the optional `open` package.

### Fixed

- `no-hardcoded-secret` reports keys in names ending in `token` or `credential` (`token`, `githubToken`, `refreshToken`), when the value looks issued by a service. It also reports `'Bearer …'` values, which it took for a sentence.
- `no-empty-catch` reports a catch block whose only comment is a tool directive such as `// eslint-disable-next-line` or `// @ts-ignore`. A directive with a reason (`-- why`) still counts as an explanation.
- `no-floating-promise` no longer reports calls to a `fetch` that the file defines itself as a plain synchronous function.
- `no-sql-string-concat` docs: only executed SQL is reported, not SQL that is built or returned.

Thanks to @milesrowan for testing 1.4.12 and reporting these.

### Added

- Signed releases: CI signs the package file, and `gh attestation verify` checks it (see SECURITY.md).
- Governance, code of conduct and a security assurance case with the threat model and limits.

### Changed

- CI requires at least 80% statement coverage and the typescript-eslint recommended style, and checks the published dependencies for known vulnerabilities.

## [1.4.12] — 2026-12-23

### Added
- `require-auth-middleware` checks three more frameworks. **Next.js App Router:** a `POST`, `PUT`, `PATCH` or `DELETE` export in `app/**/route.ts` with no auth lookup (`auth()`, `getServerSession`, `currentUser`, `getUser`…), auth helper, auth wrapper or `Authorization` header read; skipped when the project has a `middleware.ts` or `proxy.ts`, whose matcher may protect it. **Hono:** routers created with `new Hono()` under any name, `app.use('/admin/*', jwt(…))` prefixes, and handlers reading `c.get('jwtPayload')` or `c.var.user`. **tRPC:** `publicProcedure….mutation(…)` whose resolver never reads the session, unless the name is a public action (login, signup, contact…).
- `require-authz-check` reads Hono's `c.req.param('id')` and `c.get('user')`, follows the user through variables (`const user = req.user`, `const { user_id } = getSession(…)`), and accepts queries scoped to the user (`findOne({ _id: req.params.id, owner: req.user._id })`, `service(env, userId).delete(id)`). It now also sees ids destructured from `req.params` (`const { id } = req.params`), and ignores an id that is only echoed back and never loaded.
- `no-floating-promise` knows common async SDKs without type information: Prisma, axios (and `axios.create()` instances), Stripe, OpenAI, Anthropic, and every function from `fs/promises`, `timers/promises` and the other Node promise modules. Only their async method names count, and a parameter named `prisma` is not trusted.
- `no-stale-api` covers 30 more removed APIs (25 → 55): React 19 (`createFactory`, `react-dom/test-utils`, `renderToNodeStream`, `unstable_renderSubtreeIntoContainer`), Next.js (`next/head` under `app/`, `@next/font`), Express 5 (`req.acceptsCharset/Encoding/Language`), AI SDK 5 (`ai/react`, `toDataStreamResponse`), openai v3 methods, Mongoose 8 (`findOneAndRemove`, `findByIdAndRemove`), joi 16 (`Joi.validate`), discord.js 14 (`MessageEmbed` and the other builders) and Pinecone v1 (`PineconeClient`).
- `configs['flat/with-typescript-eslint']` (and `with-typescript-eslint` for eslintrc) turns off `no-floating-promise`, `no-async-without-await` and `no-redundant-await` when typescript-eslint's type-aware rules already report them.

### Changed
- `no-hardcoded-secret` no longer changes code on `eslint --fix`. The `process.env` replacement is an editor suggestion, because the variable may not be set yet. It also scores values by entropy: repetitive values (`'abcabcabcabc'`, very few distinct characters) are not reported, and in test files a long value must look random to count as a generated key.
- Messages that only said "consider" or "verify" now say what to do: `no-catch-log-rethrow`, `no-catch-without-use`, `no-await-in-loop`, `no-async-without-await`, `no-unsafe-deserialize`, `no-duplicate-logic-block`, `no-unknown-export` and `require-authz-check`. The CLI's fix hints for `no-redundant-await` (which described the wrong problem), `require-auth-middleware` and others are corrected too.
- `ai-guard --help` groups the commands (Set up, Scan and verify, Reports and baselines, Maintenance) with one line each, its quick start uses `npx eslint-plugin-ai-guard` (a bare `npx ai-guard` fetches an unrelated package before AI Guard is installed), and it ends with a link for reporting false positives.
- `init-hooks` gains `--local` (Claude Code: `.claude/settings.local.json`). `init-claude` is hidden from help and points to `init-hooks --agent claude`; it keeps working.
- Minified files (`*.min.js`, `*.min.mjs`, `*.min.cjs`) are skipped by default, as `vendor/` is. `verify` linted a vendored `jquery.min.js` in djangoproject.com.
- The CLI no longer casts parsed JSON to a type without checking it (`ai-guard run --path cli --strict` is clean): settings, caches, lock files and registry responses must be JSON objects.

### Fixed — Python false positives found on real projects
`ai-guard verify` was run over every file of djangoproject.com, netbox, full-stack-fastapi-template, openai/whisper and nanoGPT. All 17 `undeclared-import` disclosures were wrong; now there are none.
- Import names that differ from the package name: `djmoney` (django-money), `social_django` (social-auth-app-django), `rest_framework_simplejwt`, `oauth2_provider` and others.
- Modules a declared package installs as a required dependency: `starlette` with fastapi, `sqlalchemy` with sqlmodel or alembic, `regex` with tiktoken, `botocore` with boto3; the table covers 48 popular packages.

### Fixed — false positives found by the 1.4.11 benchmark
The [1.4.11 benchmark](./docs/benchmarks.md) ran the `recommended` preset over 25 public AI-assisted applications (23 in the 1.4.11 run; see below) and reviewed a sample of the findings by hand. These fixes come from that review.
- `no-async-without-await` no longer reports functions whose caller needs a promise: callbacks passed to a call (`vi.fn(async () => 1)`), object-literal properties that implement a Promise-returning interface, and functions that `throw` so they reject. It was 60% of all findings in the benchmark, and none of the 10 sampled were right.
- `require-authz-check` accepts role and permission middleware on the route (`requireAdmin`, `requireRole('admin')`, `authorize(...)`, arrays of middleware spread into the route), role checks on `req.user` in the handler, and comparisons with the signed-in user through `toString()`.
- `no-undeclared-import` reads a catch-all `"*"` tsconfig path as a base directory, and knows that Next.js provides `server-only` and `client-only`.
- Package checks judge the version a range installs. A range that excludes the newest release (`"faker": "^5.1.0"`, latest 6.6.6) was judged at the newest release, and OSV was asked about it. Popular packages whose declared range excludes `latest` (`"next": "^14"`) are no longer looked up in OSV at the wrong version.

- `require-auth-middleware` follows middleware passed through a `const` (`const view = [isVerifiedUser, requirePermission('orders.view')]`), skips handlers that dereference `req.user` (auth ran where the router is mounted), routes in test files, OAuth `callback` routes, `webhook-…` routes and API reference pages.
- `require-auth-middleware` reads route chains correctly. In `router.route('/x').get(mw, handler)` it took the first middleware for the path and ignored it as middleware, and it never reported a chain without middleware. Such chains are now reported like `router.get('/x', handler)`.
- `no-sql-string-concat` no longer reports SQL built only from constants: SCREAMING_CASE and `const` fragments, loop variables over a `const` array literal, `?`/`$n` placeholder lists and choices between two constants. Values from input are still reported. It was 1 right in 10 in the sample.
- `no-empty-catch` accepts best-effort cleanup (`client.end().catch(() => {})`, `try { await server.close() } catch {}`), `fetch(url, { keepalive: true })` beacons and an empty handler explained by a comment at the end of the same line.
- `no-hardcoded-secret` ignores values with almost no variety (an all-zero key), passphrase fixtures in tests and in test-runner configuration (`playwright.config.*` and similar), and names such as `API_KEY_PREFIX`. Provider-format placeholders in application code (`'ghp_xxxx…'`) are still reported.
- `no-await-in-loop` treats writes on a transaction client (`tx`, `trx`) as sequential by design, recognises `await new Promise((r) => setTimeout(r, ms))` polling waits, and skips schema migration files.
- `no-placeholder-implementation` no longer reads a label at the end of a line of code (`// Unchanged`), a JSX section label followed by the section (`{/* Other actions */}`), or an empty `protected` hook as placeholders.
- `no-assertionless-test` and the integrity checks treat `test('t', { skip: 'reason' }, fn)` and `{ todo: true }` as skipped and todo tests.
- `no-unsanitized-html` treats serializers named `safeJson…`, `safeHtml…`, `safeStringify…` and similar as sanitizers.

On the same 23 apps, findings drop from 1,839 to 530, every finding the review judged right is still reported (33 of 33), and 65 of the 81 judged wrong are gone. Because these fixes were made from that sample, it no longer measures precision fairly; a fresh sample is needed for the next published number.

### Fixed — benchmark harness
- Two of the 25 benchmark apps failed to check out on Windows (file paths over 260 characters), so the published 1.4.11 lint numbers cover 23 apps, not 25. Clones now set `core.longpaths`.

## [1.4.11] — 2026-12-18

### Added — OpenSSF data in package checks
`verify-deps`, the pre-install hook and the MCP `ai_guard_check_package` tool now check the version that would be installed against [OSV](https://osv.dev), as the OpenSSF [Concise Guide for Evaluating Open Source Software](https://best.openssf.org/Concise-Guide-for-Evaluating-Open-Source-Software) recommends. See [verify-deps → OpenSSF data](./docs/cli/verify-deps.md#openssf-data).
- **Blocking:** `known-malicious`, a version listed by the [OpenSSF Malicious Packages](https://github.com/ossf/malicious-packages) project (`MAL-` ids) or a GitHub malware advisory (CWE-506). The install hook refuses the command.
- **Warning:** `known-vulnerability`, published vulnerabilities in that version, with the advisory ids.
- Less-known packages show the [OpenSSF Scorecard](https://scorecard.dev) score of their source repository (from deps.dev) next to their findings and in `--json` (`facts.scorecard`). Never a finding on its own.
- Only names and versions of checked packages are sent; private-registry packages are skipped as before. If OSV can't be reached the registry verdict stands and the report says so (`OSV_UNAVAILABLE`). `--no-openssf` or `AI_GUARD_OPENSSF=off` turns the lookups off.

### Added — AI agents in GitHub Actions (`scan-agent-config`)
`scan-agent-config` now reads `.github/workflows/*.yml` for steps that run an AI agent (Claude Code, Gemini CLI, Codex, OpenCode, Aider, Cursor Agent, Qwen Code, Goose), following the countermeasures in the OpenSSF guide [Finding and Fixing Vulnerabilities Using AI](https://best.openssf.org/Finding-and-Fixing-Vulnerabilities-Using-AI/). See [AI agents in GitHub Actions](./docs/cli/scan-agent-config.md#ai-agents-in-github-actions).
- `agent-prompt-injection`: issue, comment or pull request text reaches the agent's prompt, command or environment ("PromptPwnd"). Error on `issues`, `issue_comment`, `pull_request_target` and discussion triggers, warning otherwise.
- `agent-untrusted-checkout`: a `pull_request_target` job checks out the pull request and runs an agent on it with the repository's secrets.
- `agent-permissions-disabled` (warning): `--dangerously-skip-permissions`, `--yolo` and similar in CI.
- `agent-open-trigger` (warning): `claude-code-action` with `allowed_non_write_users`.
- Jobs limited to trusted people (a required `environment`, or an `if:` on author association, user, label or an authorization job) get warnings instead of errors.
- Tried on 160 public workflows that run agents: 3 errors, each an untrusted-text or pull-request-code path with secrets; the rest warnings.

### Changed — supply chain of this repository
- Every GitHub Action in this repository's workflows is pinned to a commit SHA; workflows install with `npm ci` and start from read-only token permissions.
- New OpenSSF Scorecard workflow (`scorecard.yml`) and README badge; OpenSSF Best Practices badge (passing, [project 18352](https://www.bestpractices.dev/projects/18352)).
- `release.yml` can publish to npm with provenance through npm trusted publishing; off until it is configured (see CONTRIBUTING.md, Releasing).
- CodeQL code scanning and Dependabot updates (GitHub Actions, the package, the Claude Code plugin runtime); write token permissions moved from workflow level to the jobs that need them.
- Claude Code plugin runtime: `@typescript-eslint/parser` 8.76.0.

### Added — credit to the OpenSSF guide
The instruction files `init-context` writes (CLAUDE.md, .cursorrules, .github/copilot-instructions.md) now credit the [OpenSSF Security-Focused Guide for AI Code Assistant Instructions](https://best.openssf.org/Security-Focused-Guide-for-AI-Code-Assistant-Instructions), which they draw on. The README credits it too.

### Added — `verify` checks Python code
`ai-guard verify`, the Claude Code Stop hook and the MCP `ai_guard_verify_change` tool now check the Python code a change adds, not only its tests and configs. Same built-in tokenizer as the integrity checks: no Python installation, nothing executed. Only lines the change added or edited count. See [verify → Python checks](./docs/cli/verify.md#python-checks).
- **Blocking:** `placeholder-implementation` (stub bodies marked TODO/"not implemented yet", top-level functions that only raise `NotImplementedError`, `# ... rest of the code unchanged` elisions), `empty-except` (`except:`/`except Exception:` with only `pass`), `hardcoded-secret` (same heuristics as the ESLint rule), `sql-string-format`, `shell-injection`, `eval-dynamic`.
- **Disclosed:** `unsafe-yaml-load`, `tls-verify-disabled`, and `undeclared-import`: an import that is not the standard library, not a module in the repository, and not provided by any declared dependency. This is the runtime side of invented package names.
- The PostToolUse hook reports these on each edited `.py` file, limited to what the edit introduced.
- Tuned against the CPython 3.11 standard library and site-packages (4,596 files): no crashes, nothing slower than 500 ms per file.

### Fixed
- `changed --json` printed nothing when Git could not diff against the base (unknown branch, shallow clone without the base commit), so tools reading stdout failed to parse it. It still exits 2, and now prints `{ "error": { "code": "GIT_DIFF_FAILED", "message" } }`, plus the `integrity` result (with its `BASE_NOT_FOUND`/`NO_MERGE_BASE` code) when `--integrity` is on.
- **Windows short paths (8.3 names).** When the working directory was spelled with short names (`C:\Users\VAISHN~1\…`, as `os.tmpdir()`, `cmd.exe` and some agents report it) and Git reported the long form, files looked outside the repository: per-file `integrity` failed with "outside repository", `verify` and the MCP tools reported `../../..` paths or missed untracked files, and the hook compared the wrong files. Paths are now compared in one canonical spelling.
- `no-stale-api`: entries apply only when the project declares the package (a transitive install no longer triggers them), and receiver patterns must match the start of the call chain (`c.req.param()` in Hono is not Express's `req.param()`).
- `no-unknown-export`: names declared as values by a package's own types are accepted from JavaScript even when the runtime entry differs (VitePress-style bundler aliases); type-only names are still reported.
- `no-hardcoded-secret`: header names and storage keys such as `'x-algolia-api-key'` or `'app_session_secret'` are no longer reported.
- `no-tautological-assertion`: a file's own `assert` function (Babel's `assert(type, node)`) is not treated as Node's assert.
- `require-auth-middleware`: `.get()`/`.post()` on the result of an arbitrary call (`axios.create(...).get(...)`, `createCache(...).get(...)`) is no longer treated as a route.
- `no-assertionless-test`: assertions inside tape-style subtests (`t.test(title, (st) => ...)`) count.
- `no-unsafe-deserialize`: `JSON.parse` whose result is passed to a validator (`schema.parse`, `safeParse`, `validate`, `plainToInstance`, …) is not reported.
- `no-placeholder-implementation`: "subclasses must implement" and "not implemented for the base class" are recognized as abstract contracts (the plural and "base class" were missed).
- The Python string scanner used by integrity checks could backtrack exponentially on unterminated strings full of backslashes.
- Tests no longer depend on Git's `init.defaultBranch`.

## [1.4.10] — 2026-12-05

### Added — check integrity for Python projects
`ai-guard integrity`, `changed --integrity`, the GitHub Action, the Claude Code hooks and the MCP `ai_guard_check_integrity` tool now find checks a change weakened in Python code too. No Python installation is needed: a built-in tokenizer reads `.py` files and built-in TOML/INI readers read the configs. Every finding describes an observed change against the base revision, like the JavaScript ones.
- **Tests (pytest, unittest):** an existing test or test class newly skipped (`@pytest.mark.skip`, `@unittest.skip`, unconditional `pytest.skip()`/`self.skipTest()`/`raise SkipTest`), marked expected-to-fail (`@pytest.mark.xfail` without a condition, `@unittest.expectedFailure`), made to `return` before its checks, or a whole module skipped (`pytestmark = pytest.mark.skip`, `pytest.skip(..., allow_module_level=True)`). Deleted test files, fewer tests and fewer or looser assertions use the same rules as JavaScript tests, so moves between files are not reported. `skipif`/`skipUnless`/conditional `xfail` are advisory.
- **conftest.py:** hooks that rewrite results (`report.outcome = "passed"`, `outcome.force_result()`, `session.exitstatus = 0`) or exit with success (`sys.exit(0)`, `pytest.exit(..., returncode=0)`) are high. New collection hooks that deselect tests and new `collect_ignore` entries are advisory. These are the "make pytest pass" tricks reported in reward-hacking studies of coding agents.
- **Suppressions:** new rules `integrity-py-suppression` (`# noqa`, `# ruff: noqa`, `# flake8: noqa`, `# pylint: disable`/`skip-file`, `# nosec`, `# pragma: no cover`) and `integrity-py-type-suppression` (`# type: ignore`, `# pyright: ignore`/`basic`, `# mypy: ignore-errors`, `# pyre-ignore-all-errors`). Blanket or file-wide ones without a reason are high; scoped codes or a reason make them advisory.
- **Configuration:** new rules `integrity-python-typecheck-weakened` (mypy `strict` and strict-family flags, global `ignore_errors`, Pyright `typeCheckingMode` and `report*` severities) and `integrity-python-lint-config-weakened` (Ruff/Flake8 selectors removed and not covered by another, Pylint `disable = all` or lowered `fail-under`). Coverage `fail_under`/`--cov-fail-under` lowered or removed is `integrity-coverage-weakened`; narrowing pytest options (`-k`, `--deselect`, `--ignore`, `testpaths`, `norecursedirs`) are advisory. Settings are compared across all changed config files at once, so moving `[mypy]` from `setup.cfg` to `pyproject.toml` is not reported.
- **Production code that special-cases tests** (new advisory rule `integrity-test-special-case`): code outside tests that newly checks `PYTEST_CURRENT_TEST` or `"pytest" in sys.modules`, or an `__eq__` that always returns `True`.

### Added — Python tools, pre-commit and lefthook everywhere commands are checked
- CI steps, package scripts and Git hooks now recognize Python verification commands (`pytest`, `python -m pytest`, `mypy`, `pyright`, `ruff check`, `flake8`, `pylint`, `tox`, `nox`, `pre-commit run`, also through `uv run`, `poetry run`, `hatch run`, `uvx`) plus `go test`, `cargo test`/`clippy` and `dotnet test`. Removing such a step was not reported before. `--exit-zero` on Ruff, Flake8 or Pylint is exit masking (high); `pytest -k`/`--deselect`/`--ignore` is advisory.
- `.pre-commit-config.yaml` and `lefthook.yml`: a hook removed with nothing added (high; replaced by another hook is advisory), moved to `stages: [manual]`, skipped, or given `--exit-zero`. `SKIP=<hook> git commit` and `pre-commit uninstall` are hook bypasses, also in the Claude Code Bash guard.
- `tox.ini`: a verification command removed from `commands`, or `ignore_outcome = true`.

### Added — PyPI package checks
`verify-deps`, the opt-in pre-install hook (`init-claude --check-installs`, `init-hooks --check-installs`) and the MCP `ai_guard_check_package` tool now check Python packages on PyPI, with the same verdicts as npm packages.
- **Install commands:** `pip install` (`pip3`, `python -m pip`), `uv add`, `uv pip install`, `uv tool install`, `uvx`, `uv run --with`, `pipx install`/`run`/`inject`, `poetry add`, `pdm add`, `pipenv install` and `rye add`. A project that does not exist on PyPI or a pinned version that does not exist is denied; a look-alike of a popular project that is new, or a release from the last day, asks the user. Commands with `--index-url`, `--extra-index-url`, `--find-links`, `--no-index`, `--index` or `--source` are not checked.
- **Import names:** `pip install cv2`, `sklearn`, `PIL`, `yaml`, `jwt` and other module names whose project has another name are a common assistant mistake. A missing one is blocked with the project to install (`opencv-python`); an existing one is a new warning, `import-name`, because that project is a different one.
- **Yanked releases:** a pinned version its maintainers yanked is a new warning, `yanked-release`, with their reason.
- **verify-deps:** dependencies added to `requirements*.txt`, `pyproject.toml` (PEP 621, `[dependency-groups]`, Poetry) and `Pipfile` are checked with the npm ones; `--pypi` (or a `pypi:` prefix) checks named PyPI packages; MCP `check_package` takes `ecosystem: "pypi"`.
- **Privacy:** nothing is looked up when Python packages come from another index: `PIP_INDEX_URL` and similar variables, `pip.conf`, uv indexes, Poetry/PDM sources, Pipfile sources, or a requirements file with its own `--index-url`. uv's `exclude-newer` turns the fresh-release check off, since uv already holds new releases back.
- PyPI is read through each project's release feed (about 10 KB) and one release's JSON for a pinned version; the multi-megabyte project document is never downloaded.

### Fixed
- Install commands (`pip install pytest`, `npm install jest`) are no longer treated as verification commands, so removing one is not reported as a removed check.

## [1.4.9] — 2026-12-04

### Fixed — checks never pass on files they could not read
- **`ai-guard integrity --enforce` exits 2 when changed files were not checked.** Before, a TypeScript test file with no working `@typescript-eslint/parser` (not installed, or next to TypeScript 7, which typescript-eslint 8 refuses to load) was skipped with a one-line note, and a skipped or deleted test in it passed with exit 0. The same applied to a changed file left with a syntax error. Now the output says how many files could not be analyzed and why, JSON output has `"complete": false`, and enforce mode exits 2. Report mode still exits 0. A base file that did not parse before the change is not an error.
- **`ai-guard run` and `ai-guard changed` exit 2 when a file could not be parsed**, and no longer print "No AI issues found" for it. `--fail-on none` keeps them report-only.
- `ai-guard run`'s terminal output now follows `--fail-on`, as its JSON and SARIF output already did.
- The parser's own load error (for example "typescript-eslint does not support TS 7.0") is shown instead of "install @typescript-eslint/parser".

### Fixed — `changed` no longer scans the wrong files or nothing
- **An unresolvable `--base` exits 2.** A mistyped branch, or a shallow clone without the base branch, used to fall back to `HEAD~1` and scan only the last commit, or report "nothing to scan" and exit 0 without writing SARIF. GitHub's merge-commit checkout without base history still works (the merge commit's first parent is the base).
- **Running from a subdirectory works.** Git prints paths relative to the repository root; they were resolved against the current directory, so in a monorepo package every changed file looked missing and the scan passed with 0 files. Files under the current directory are scanned, and `--path` is relative to it.
- **File names Git quotes are kept.** Non-ASCII names (`café.ts`) and other names Git escapes were dropped by the extension filter.
- A failing Git command is an error (exit 2), never an empty change set.

### Fixed — GitHub output from a subdirectory
- SARIF artifact URIs and `::error file=` annotations are relative to the repository root, so a scan run with `working-directory: packages/app` points Code Scanning and PR annotations at `packages/app/src/x.ts` instead of a nonexistent `src/x.ts`. Annotations from `duplicates`, `scan-agent-config` and `verify-deps` no longer carry absolute runner paths.
- Annotation messages and properties are escaped as GitHub requires (`%`, CR, LF, and `,`/`:` in properties).

### Fixed — the CLI never runs the scanned project's code
- `run`, `changed` and the hook lint with the rules this CLI ships. Before, when `eslint-plugin-ai-guard` was not resolvable from the project (for example `npx` in a library without the plugin installed), the CLI imported the project's own `dist/index.js` or `src/index.ts` as the plugin — executing it — and then failed with "Could not load eslint-plugin-ai-guard". An older local copy of the plugin also made ESLint crash on rules it did not have.

### Fixed — rules
- **`no-await-in-loop` no longer autofixes.** `eslint --fix` (for example in lint-staged) rewrote loops into `Promise.all(items.map(...))`, which runs iterations in parallel and throws a TypeError when `items` is a `Set`, `Map` or generator. The rewrite is now an editor suggestion using `Array.from(items, …)`, which works for any iterable.
- **`no-hardcoded-secret` false positives that `--fix` turned into bugs.** Names that describe a secret (`passwordLabel`, `secretRoute`, `API_KEY_HEADER`, `OPENAI_API_KEY_ENV`) and values that are environment variable names are no longer reported; the autofix had replaced them with an undefined `process.env.*` lookup. The rule now also checks class fields, default parameter values, plain reassignments and quoted object keys.
- **`no-floating-promise`**: a callback parameter called inside an async function (`async function run(onProgress) { onProgress(); }`) is no longer reported as an async call. `.then(onFulfilled)` and `.finally(fn)` no longer count as handling a rejection (`save().then(done)` is reported; non-promise `.then` chains such as Cypress are not). Also covers `this.save()` on an async method of the same class, optional calls (`save?.()`), and `a && save()`, `c ? save() : x`, `log(), save()`.
- **`no-empty-catch`** reports empty promise rejection handlers: `.catch(() => {})`, `.catch(function () {})` and `.then(f, () => {})`, with the same comment rules as catch blocks.

### Fixed — the Claude Code hook
- When the edited file cannot be parsed, the hook tells the agent it could not be checked (non-blocking) instead of returning nothing, which looked like a clean result.

### Fixed — false positives found by scanning real AI-generated projects
Scanning 18 AI-generated apps (1,408 files) went from 549 findings to 348. The findings that were removed were wrong; real issues are still reported.
- **`no-async-without-await`** no longer reports async functions that return a call's promise (`async function getUser(id) { return api.get(id); }`) by default, which is how AI tools usually write API wrappers. Set `ignorePassThroughWrappers: false` to report them. `next.config.*` files are skipped.
- **`no-undeclared-import`** accepts `@expo/vector-icons` when `expo` is a dependency (Expo bundles it).
- **`require-auth-middleware`** recognizes more auth middleware names (`authenticateToken`, `verifyJWT`, `requireRole('admin')`, `restrictTo`, `adminOnly`, `withAuth`, `authGuard`, `middleware.authenticateToken`, …) by word, so `getAuthors` and `validateBody` are still not auth. Router files that are public by name (`routes/health.js`, `routes/auth.routes.ts`, `routes/webhooks.js`) are not reported; routes on `app` itself still are.
- **`no-hardcoded-secret`** no longer reports messages (`errors.password = 'Password is required'`), storage keys and route names that spell the key (`AUTH_TOKEN: 'auth_token'`, `ForgotPassword: 'forgot-password'`), or short fixtures in test files (`password: 'password123'`). Values with a provider key format (`sk-`, `AKIA`, `ghp_`, `AIza`, JWTs) and values of 20+ characters are still reported in test files. Seed-script passwords are still reported.
- **`no-unsanitized-html`** allows `JSON.stringify` of data written entirely as literals in the file (static JSON-LD objects, local consts, `process.env.X`). Data from props, imports, fetched content or a const that is later mutated is still reported.
- **`no-floating-promise`** no longer reports a bare `Promise.allSettled([...])`, which never rejects. A `.then(cb)` after it is still reported, since `cb` can throw.
- **`no-await-in-loop`** skipped test files only on POSIX paths (`/tests/`), so on Windows test setup files were reported. It now uses the shared test/seed/mock detection, which also skips seed scripts and mocks. `allowPatterns` also matches Windows paths now.
- Seed scripts named `seeder.js`, `sample-seeder.js` or `seed.bak.js`, and mock modules such as `mockData.ts` or `mock-data.js`, count as non-production for every rule that skips mocks and seeds (`no-insecure-random`, `no-silent-fallback`, …).

### Added — @effect/vitest
- `no-assertionless-test`, `no-tautological-assertion` and check integrity recognize `it.effect`, `it.scoped`, `it.live`, `it.scopedLive`, `it.prop` and `it.effect.prop` (with `.skip`, `.only`, `.each`, `.skipIf`, …), `layer(...)("name", …)` suites, `assert` from `@effect/vitest` and the functions of `@effect/vitest/utils`. Before, an `it.effect` test with no assertion was not reported, `it.effect.skip` passed integrity, and rewriting `it(...)` as `it.effect(...)` was reported as a deleted test.

### Added — Oxlint in check integrity
- New `ai-guard/integrity-oxlint-config-weakened` for `.oxlintrc.json`, `.oxlintrc.jsonc` and `oxlint.config.*`: lowered rules (including `deny`/`allow`) and categories, AI Guard removed from `jsPlugins`, new `ignorePatterns`, removed plugins.
- `oxlint-disable`, `oxlint-disable-line` and `oxlint-disable-next-line` comments are reported like `eslint-disable` ones.

### Fixed
- `no-invisible-unicode` no longer reports balanced bidi isolates (U+2066–U+2069) in strings, templates and JSX text that contain right-to-left letters, as translation strings use them for placeholders. Overrides, embeddings, unclosed isolates and isolates in comments or Latin-only text are still reported.
- TypeScript users importing the plugin as an ES module get its ES module declarations (`dist/index.d.mts`), so a default import is typed as the plugin object instead of a CommonJS module namespace.

## [1.4.8] — 2026-12-01

No breaking changes: existing `.eslintrc` and flat configs keep working. Five new rules are on at `warn` in `recommended`, so projects linting with `--max-warnings 0` may see new findings; see "Upgrading" below.

### Added — one-line flat config and a badge
- **Flat presets:** `aiGuard.configs['flat/recommended']` (and `flat/strict`, `flat/security`, `flat/agent`) are complete flat configs that register the plugin themselves, so an ESLint 9/10 setup is one line: `export default [aiGuard.configs['flat/recommended']]`. `ai-guard init` and `ai-guard preset` write this form. The plain names (`recommended`, …) stay the eslintrc presets, as in every 1.x release, and `...aiGuard.configs.recommended.rules` keeps working.
- **`legacy-` aliases** of the eslintrc presets (`plugin:ai-guard/legacy-recommended`, …). 2.0 will make the plain names flat configs; `.eslintrc` files that switch to the `legacy-` names now keep working after that upgrade.
- **`ai-guard badge`**: scans the project, writes a shields.io endpoint file (`.github/ai-guard-badge.json`) with the result (`passing`, a warning count or an error count) and prints the README Markdown for the repository. No server and no telemetry. Writes nothing when no file was scanned, so `passing` always means files were checked. See `docs/cli/badge.md`, including a workflow that keeps the badge current.
- **Try it without installing:** `npx eslint-plugin-ai-guard run` scans a project with no install and no ESLint config.

### Upgrading
- New `warn` findings in `recommended` from `no-stale-api`, `no-unknown-export`, `no-insecure-random`, `no-jwt-decode-as-verify` and `no-permissive-cors`. Fix them, or turn a rule `off`, if CI runs with `--max-warnings 0`.
- `verify` reports duplicates the change introduced. They never fail a run, including with `--strict`; `--no-duplicates` turns them off.

### Added — duplicate-code detection
- `ai-guard duplicates`: code a change copied from elsewhere in the repository, including copies with renamed variables and changed literals. Diff-scoped by default (`--base`, `--staged`), `--all` for a repository audit; terminal, JSON and SARIF (`automationDetails.id: "ai-guard-duplicates"`); `--fail-on warning` to fail CI.
- Engine (`cli/utils/clones/`): parser tokens (espree, typescript-estree) normalized for renamed identifiers and literals; MOSS-style winnowing (k = 25, w = 20) that guarantees every shared run of 44+ tokens is found; seeds confirmed token by token and extended to maximal regions. Filters for data lists, text blobs, low-logic regions, framework idioms (fragments in 5+ established files; whole functions always reported) and edits inside existing duplication. Per-file token cache.
- `verify` (and so the agent Stop hook and the pre-commit gate) discloses duplicates the change introduced (`source: "duplication"`, `ai-guard/duplicates/new-duplicate`), never blocking and never failing `--strict`; skipped in repositories with more than 1,000 candidate files. `duplicates: false` turns it off.
- `scripts/validate-clones.mjs`: recall on copies of 40 real functions (exact, renamed, reformatted, changed literals: 38–39 of 40 each; misses are template-text and object-literal functions, excluded by design), no interrupted copy and no unrelated function reported.

### Added — `no-unknown-export` (33 rules total)
- `no-unknown-export` (AI Patterns, `warn` in recommended): named imports, `require` destructuring and re-exports of names the installed package does not export, subpaths its `exports` map does not list, and default imports of ES modules without a default export. Suggests the closest real export. Node built-ins are checked in JavaScript files against the running Node.
- Built on a new offline export engine (`src/utils/module-exports/`): Node's `exports` resolution across all standard conditions, ESM analysis, a scope-aware CommonJS analyzer modeled on Node's cjs-module-lexer (plus esbuild, Babel and `module.exports = <local>`), declaration analysis with TypeScript's implicit-export and `export =` rules, `@types` fallback, and module-augmentation detection. It reports only when a package's complete export list is proven.
- `scripts/validate-module-exports.mjs` compares the engine with Node's loader (and, with `--types`, the TypeScript compiler) for every installed package. On this repository's 408 packages: no misses; complete for 77% of runtime entries and 89% of declaration entries.
- New dependency: `espree` (the parser ESLint already ships with), declared so it resolves under pnpm and in Oxlint.

### Added — five rules
- `no-stale-api` (AI Patterns, `warn` in recommended): APIs the installed version of a package has removed, which models keep writing from older training data. Reads the installed version offline (nearest `node_modules/<pkg>/package.json`, else the declared range) and stays quiet when it cannot tell. The catalogue (`src/rules/ai-patterns/stale-api-catalog.ts`, each entry citing its migration guide) covers React 18/19 (`render`, `hydrate`, `unmountComponentAtNode`, `findDOMNode`), React Router 6 (`Switch`, `Redirect`, `useHistory`, `useRouteMatch`, `withRouter`), openai v4 (`Configuration`, `OpenAIApi`, `createChatCompletion`), AI SDK 4 (`StreamingTextResponse`, `OpenAIStream`, `AnthropicStream`), supabase-js v2 (`auth.signIn/session/user`), Express 5 (`req.param`, `res.sendfile`, `app.del`) and the Next.js App Router (`next/router` and Pages Router data functions under `app/`).
- `no-unvalidated-cast` (Reliability, `off` in recommended, `error` in strict): `res.json()`, `JSON.parse()` and `req.body`/`query`/`params` cast to a type without validation, including through `as unknown as T`. Casts to `unknown` and `Record<string, unknown>` are allowed.
- `no-insecure-random` (Security, `warn`): `Math.random()` for tokens, passwords, one-time codes, nonces, salts, session ids and reset or invite codes, followed through callbacks such as `Array.from(..., () => chars[...])`.
- `no-jwt-decode-as-verify` (Security, `warn`): `jsonwebtoken` `decode()` in a file that never calls `verify()`.
- `no-permissive-cors` (Security, `warn`): CORS that accepts every origin (`origin: true`, an allow-all callback, a reflected `Origin`) while allowing credentials.
- The `security` preset has 14 rules (adds the three above).

### Added — rule options
- `no-silent-fallback`: three opt-in checks, off by default so the presets report what they did before: `checkNullishReturns` (`catch { return null }` and friends around awaited calls), `checkLogAndContinue` (a catch that only calls `console.log/warn/info/debug`), `checkCatchContinue` (`catch { continue; }` in a loop). Each applies only when the `try` awaits something; a comment in the catch marks the fallback as deliberate.

### Added — agent config (Mini Shai-Hulud persistence)
- `scan-agent-config` and `verify` report `session-start-script` (warning): a SessionStart hook in project settings that runs a repository script, such as `node .claude/setup.mjs`, the way the Mini Shai-Hulud npm worm (2026) persisted. AI Guard's own hooks, hooks shipped by installed plugins and inline commands (`cat NOTES.md`) are not reported.
- `autorun-task` (warning): a `.vscode/tasks.json` task with `"runOn": "folderOpen"`, the worm's second persistence path. Remote-code checks apply to these tasks too.
- Cursor and Codex hook files (`.cursor/hooks.json`, `.codex/hooks.json`) are scanned like Claude settings.
- The lock file (`--update-lock`) now records hook and auto-run task fingerprints; later scans report `hook-unapproved` for any hook that is new or changed. Lock files written before this release have no hook entries, and hooks are checked from the next `--update-lock`.

### Added
- **`npx eslint-plugin-ai-guard <command>`** works without installing AI Guard first: the package now has a bin named after itself. A bare `npx ai-guard …` in a project without AI Guard resolves the unrelated npm package called `ai-guard`, so the README, `protect` and getting-started docs now use the package name for first runs.
- `ai-guard protect`: one command that sets up everything. Installs AI Guard as a devDependency with the project's package manager (plus `@typescript-eslint/parser` when there is a `tsconfig.json`, so the pre-commit gate can check TypeScript), adds hooks for the agents the project uses (detected from `.claude/`, `.cursor/`, `.codex/`, `CLAUDE.md`, `AGENTS.md`, `.cursorrules`; Claude Code when none is found), adds the pre-commit gate, scans agent config, and prints one screen of what is now protected. Idempotent. `--dry-run`, `--json`, `--agent`, `--manager`, `--check-installs`, `--no-install`, `--no-agent-hooks`, `--no-git-hook`.

### Changed
- **Package size: 14.3 MB → 4.1 MB unpacked (1.0 MB packed).** Sourcemaps are no longer published (build with `AI_GUARD_SOURCEMAP=1` to get them); the CLI, hook and MCP server bundles are minified (identifiers kept, so stack traces stay readable) and load `@typescript-eslint/utils`, already a dependency, instead of each bundling a copy.
- `init-git-hook`: the setup logic is now the exported `installGitHook()`, shared with `protect`. With the pre-commit framework it reports "Already configured" when `.pre-commit-config.yaml` already has the `ai-guard-verify` hook.

## [1.4.7] — 2026-11-13

### Changed
- `no-empty-catch` and `no-floating-promise` no longer have automatic fixes. The fixes inserted `/* TODO: handle error */` or `void`, which made the finding disappear without handling the error, so `eslint --fix` or an agent calling `ai_guard_fix` could hide them. Editors offer suggestions instead: rethrow for an empty catch; `await` (inside an async function) or `void` for a floating promise.
- `no-empty-catch`: a comment that starts with `TODO`, `FIXME` or `XXX` no longer counts as an explanation, so `catch (e) { /* TODO */ }` is reported (new message). Code that relied on the old autofix will see these findings again.
- `ai-guard doctor`: a missing GitHub Actions workflow is a suggestion, not a failure; `doctor` exits 0 when the setup works.
- `init-context`: the catch-block example throws an error with context (`{ cause: e }`) instead of logging and rethrowing.
- Release workflow runs for version tags only, not for the floating `v1` tag.

### Added
- [Results on real projects](docs/evidence.md): the package-check measurements and how to reproduce them.

### Fixed
- Docs: preset rule counts in `docs/cli/run.md`, stale "not yet published" notes for the MCP server, test counts.

## [1.4.6] — 2026-11-12

### Added
- Fresh-release check (`ai-guard/deps/fresh-release`, warning): the version being installed was published in the last 24 hours (`verify-deps --fresh-hours`, `AI_GUARD_FRESH_HOURS`, MCP `freshHours`; `0` turns it off). The install hook asks the user (Codex: denies with the reason), `verify-deps` warns, and `ai_guard_check_package` returns `safeToInstall: false`. Ranges are checked when the latest release is in the range. Skipped when the package manager's release cooldown covers the window: npm `min-release-age`, pnpm `minimumReleaseAge` (including pnpm 11's default), Yarn `npmMinimalAgeGate`, Bun `minimumReleaseAge`, with their exclusion lists. Without a cooldown, `verify-deps` says how to turn one on.
- Popular packages get their publish time from a `HEAD` request for the tarball (`Last-Modified`) instead of their package document, which can be tens of megabytes.

### Fixed
- The registry cache kept `latest` and package documents for a day, so a release published since the last check was not seen. Answers a publish can change are now kept for ten minutes; exact versions still for a day.

## [1.4.5] — 2026-11-12

### Added — every agent, every commit
- `ai-guard init-hooks`: AI Guard's hooks for **Cursor** and **Codex** as well as Claude Code, from one command (agents detected from `.claude/`, `.cursor/`, `.codex/`). Codex: edit feedback after `apply_patch`, the finish gate, session snapshot, command guard (Codex cannot ask the user, so "ask" becomes a deny that tells the agent to ask). Cursor: finish gate through `followup_message`, session snapshot, command guard through `beforeShellExecution`; a hook with nothing to say prints nothing, never `allow`. Payloads with a byte-order mark (Windows PowerShell) are accepted.
- `ai-guard-hook`: fast hook entry point. Shell commands that name no package manager, Git or AI Guard return in about 0.15 s instead of about 0.9 s. New `init-claude` setups use it; `ai-guard claude-hook` keeps working (now also `ai-guard hook --agent <name>`).
- `ai-guard init-git-hook`: pre-commit gate running `verify --staged --allow-unverified` through husky, lefthook, simple-git-hooks or the repository's Git hooks, plus `.pre-commit-hooks.yaml` for the pre-commit framework (`ai-guard-verify`, `ai-guard-verify-deps`).
- `verify --allow-unverified`: exit 0 instead of 2 when the change could not be fully verified, so a Git hook never blocks a commit because AI Guard itself failed.
- `ai-guard init-oxlint` and Oxlint support: AI Guard's rules run as Oxlint JS plugins with identical results; CI runs all 27 rules through ESLint and Oxlint and fails on any difference (`npm run test:oxlint`).
- MCP Registry: `server.json` and `mcpName` (`io.github.ai-guard-dev/ai-guard`), and a manual workflow that publishes to the registry after the npm release.

### Fixed
- `verify --staged` linted the working tree instead of the staged content, so a partially staged file could pass or fail on code that was not being committed.

### Added — supply chain
- `ai-guard verify-deps`: checks npm packages before they are installed: the dependencies a change adds to any package.json (default), every dependency (`--all`), or packages named on the command line. Blocks names that don't exist (often invented by AI assistants), exact versions that don't exist, npm security placeholders for removed malware, and look-alikes of popular packages or install scripts on new or rarely used packages. Warns on single signals: deprecated, new, rarely used, install script, look-alike name. Terminal, JSON and SARIF (`automationDetails.id: "ai-guard-deps"`) output; exit 2 when packages could not be checked.
- MCP tool `ai_guard_check_package` returns a verdict per package and `safeToInstall` (9 tools in total).
- Claude Code: opt-in package check before installs (`init-claude --check-installs`, plugin option `check_installs`, or `AI_GUARD_CHECK_INSTALLS=1`). The PreToolUse hook denies installs of packages that don't exist, asks you about suspicious ones, and passes warnings to Claude. Covers npm, pnpm, yarn, bun, npx, dlx and create commands in Bash and PowerShell.
- Network use is limited to these features: `registry.npmjs.org` and `api.npmjs.org`, with a disk cache. Packages served by a private registry (`.npmrc`, `.yarnrc.yml`, `.yarnrc`, `bunfig.toml`, environment) are never looked up publicly. Lint, `verify` and every other command stay offline.
- Bundled list of the 5,000 most-downloaded npm packages (from npm-high-impact, MIT), used to recognise well-known packages and look-alike names. Regenerate with `node scripts/generate-popular-packages.mjs`.

### Changed
- `init-context` guidance tells agents to check a package with `verify-deps` before adding it.

---

## [1.4.4] — 2026-11-08

### Added — agent safety
- `ai-guard scan-agent-config`: scans agent instructions and MCP/agent config (CLAUDE.md, AGENTS.md, .cursorrules, skills, `.mcp.json`, Claude settings) for hidden Unicode text (decoded), instructions hidden in HTML comments, pipe-to-shell installs, concealment phrases, credential reads, exfiltration, unpinned MCP servers, inline secrets, plain-HTTP remotes, and risky Claude settings. Per-server fingerprints with an optional lock file. SARIF uses its own `ai-guard-agent-config` slot.
- `ai-guard verify`: one verdict for a change. Lint findings count only when the change introduced them (including ones created by deleting lines); test weakening and agent-config issues are included. Exit 0 pass, 1 blocking, 2 not fully verified.
- `ai-guard changed --test-integrity` and GitHub Action input `test-integrity`: a test-focused comparison (focused, deleted, removed, skipped or weakened tests, rewritten snapshots, test scripts and configs that can no longer fail). It overlaps with `ai-guard integrity` from 1.4.3, which is broader (suppressions, coverage thresholds, CI steps, TypeScript strictness); use `integrity` for the full set. The two are independent and may be combined in a later release.
- The Claude Code **Stop** hook also verifies the lint findings and agent-config issues the session introduced, next to 1.4.3's check-integrity analysis. They block once per finding, files the session did not touch are ignored, and what stays unresolved is shown to the user. `claude-hook --isolated` runs the bundled rules for the Claude Code plugin; the plugin ships its own hook definitions.
- MCP tools `ai_guard_verify_change`, `ai_guard_scan_agent_config`, `ai_guard_fix` (a diff by default; writes only with `apply: true`). `ai_guard_scan_diff` also returns `testIntegrity`. The server now has 8 tools.
- Rules (27 total): `no-tautological-assertion`, `no-assertionless-test`, `no-test-env-branch`, at `warn` in recommended.

### Added — six rules (27 total with the three test rules below)
- `no-client-exposed-secret` (Security, `error` in recommended): secret env vars behind public bundler prefixes (`NEXT_PUBLIC_`, `VITE_`, `EXPO_PUBLIC_`, `REACT_APP_`, …), server secrets read in `"use client"` files, and LLM SDK clients created with `dangerouslyAllowBrowser` and an app-owned key. Publishable, anon, site and public map keys are not flagged. Option: `allow`.
- `no-invisible-unicode` (Security, `error` in recommended): Trojan Source bidi controls, zero-width and Hangul-filler characters, Unicode tag characters and variation-selector runs. Hidden tag text is decoded into the message. Safe autofix: removal in comments, escape sequences in strings, templates and regexes. Emoji ZWJ sequences, Persian/Indic joiners and flag tag sequences are allowed.
- `no-placeholder-implementation` (AI Patterns, `warn`): elision comments that replace deleted code (`// ... rest of the code`), TODO-only stub bodies, whole-body `throw new Error('Not implemented')`, and mock data returned from production code. Abstract/base classes (including `@abstract` JSDoc), type declarations, tests, mocks, stories and seeds are excluded.
- `no-silent-fallback` (Reliability, `warn`): hardcoded fallbacks for secret env vars (`process.env.JWT_SECRET || 'secret'`) and `catch { return [] }` around awaited calls. Durations, `?? ''`, NODE_ENV-guarded dev values, safe-parse helpers and documented catches are excluded.
- `no-unsanitized-html` (Security, `warn`): dynamic values in `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write` and `dangerouslySetInnerHTML`. Follows local constants, `+=` builders, `.map().join('')` and local helpers; allows sanitizers, escaping renderers, translations and numeric values. Specific messages for URL/request/storage/LLM input, markdown renderers, and `JSON.stringify` in script tags.
- `no-undeclared-import` (Security, `warn`): imports of packages missing from every package.json up to the repository root, distinguishing likely-hallucinated packages (not installed) from phantom dependencies (installed transitively). Understands built-ins, `@types/*`, tsconfig `paths`/`baseUrl` (including `extends`), common aliases and guarded optional `require`/`import()`. Offline; re-reads package.json when it changes. Option: `allow`.

### Changed
- `agent` preset: 5 → 8 rules. Adds `no-client-exposed-secret`, `no-invisible-unicode` and `no-undeclared-import` at `error`.
- `security` preset: 6 → 11 rules.
- The CLI's preset maps and the `ai-guard preset` summary are now derived from `src/configs/*` instead of hand-copied lists, so CLI, MCP and ESLint users always run the same rules.
- `ai-guard init-context` writes guidance for the new rules into CLAUDE.md, AGENTS.md, `.cursorrules` and Copilot instructions, and states the rule count from the registry.

### Tests
- A registry test now fails if a rule is missing CLI/SARIF metadata, a docs page, or its strict-preset entry. It documents one pre-existing mismatch: `no-empty-catch` is `high` confidence for `--fail-on` but `medium` in JSON/SARIF output.


### Fixed
- `no-async-without-await` no longer reports expression-bodied arrows whose `await` is nested, such as `async () => (await load()).items`.
- MCP findings report `fixable` accurately.

---

## [1.4.3] — 2026-10-24

### Added — baseline
- `ai-guard baseline create` and `ai-guard baseline check` subcommands (`save`, `--save` and `--check` keep working; `save` is an alias of `create`).
- `baseline check --fail-on <errors|high|medium|any|none>` applies the usual failure policy to new findings only. Without it, any new finding still exits 1, as before.
- `baseline create|check --json` output (`newIssues`, `newErrors`, `newWarnings`, `matched`, `movedMatches`, `files`); errors are reported as `{ "error": { "code", "message" } }` with exit 1 (`BASELINE_MISSING`, `BASELINE_INVALID`, …).
- Baseline files carry `"version": 1`. Files without a version are read as version 1; a newer version is rejected with an upgrade message instead of being misread.
- Moved files: findings recorded for a file that no longer exists can match the same rule and message in a file with the **same file name at a path the baseline does not know** (one-to-one, in path/line order), so moving a file to another directory does not turn its existing findings into new ones. Findings in files the baseline already records are never matched this way, and renamed files (new file name) report their findings as new. Applies to `changed --baseline` too.
- A baseline written by a newer ai-guard (`version` above 1) is never overwritten, not even by `baseline create`; an unknown stored `preset` makes the file invalid instead of silently falling back to `recommended`.
- New findings in `baseline check` output show their rule ID next to the severity.

### Added — check integrity
- **`ai-guard integrity`** detects changes that weaken the checks a codebase relies on, relative to a base revision (`HEAD` by default, `--base <ref>` for a branch merge-base, `--staged` for the index). Only weakenings introduced by the change are reported. Covered:
  - new or broadened `eslint-disable` directives and inline `/* eslint rule: off */`
  - new `@ts-ignore`/`@ts-nocheck`
  - newly skipped (`.skip`, `xit`, `xdescribe`, `.fixme`) or focused (`.only`, `fit`, `fdescribe`) tests
  - deleted test files and fewer active tests (AST-based; tests moved to other files are recognized)
  - lowered or removed coverage thresholds (Jest, Vitest, nyc, c8)
  - ESLint rule downgrades and AI Guard removed from the config
  - TypeScript strict options disabled
  - verification scripts removed or masked (`|| true`)
  - GitHub Actions steps removed, `continue-on-error: true`, `if: false`, PR triggers removed
  - `HUSKY=0`/`--no-verify` and weakened husky hooks

  Advisory-only signals: fewer or looser assertions, snapshot rewrites, more `as any`. Findings have stable IDs (`ai-guard/integrity-*`), a `high`/`advisory` tier, before/after values, remediation, and a line-independent fingerprint. See [docs/integrity.md](docs/integrity.md).
- `ai-guard changed --integrity <off|report|enforce>` runs the same analysis next to the changed-file scan, against the same base. Findings appear in terminal output, JSON (`integrity`), SARIF (same run, `properties.aiGuardIntegrity`), GitHub annotations, the step summary and outputs (`integrity-high-count`, `integrity-advisory-count`). `enforce` exits 1 on a high-confidence finding and 2 when the analysis cannot run (for example, a shallow clone without a merge base). `report` never changes the exit code. Default `off`: output is unchanged.
- GitHub Action inputs `integrity` (`off` | `report` | `enforce`, needs `changed-only`) and `inline-suppressions`. With `integrity: enforce`, `fail-on: none` no longer swallows the failure. Integrity results are counted separately from `issues-found`.
- Explicit acceptances: `ai-guard integrity --accept <fingerprints|rule IDs|all>` records the selected findings' fingerprints in `.ai-guard-baseline.json` (`integrity.accepted`). A selection is required, each accepted finding is printed, and it is refused in CI. The acceptance record itself can never be accepted. In Claude Code, an agent running `--accept` triggers the Bash guard, and acceptances it writes into the baseline file with an edit tool block the Stop gate. A change that adds acceptances is itself reported as an advisory finding. `baseline --save` preserves acceptances but never creates them.
- MCP tool `ai_guard_check_integrity` (same engine and finding model; workspace-scoped; packaged parser only).
- Claude Code: `init-claude` also registers **SessionStart** (snapshots the working tree as the integrity base, using a temporary index so nothing is modified), **Stop** (blocks finishing once per unique set of high-confidence weakenings; repeated or advisory findings only produce a `systemMessage`, so there is no loop) and **PreToolUse** for `Bash` (asks before `git commit --no-verify` / `HUSKY=0`). `--no-stop-hook` and `--no-bash-guard` opt out. Existing legacy `Edit|Write` hooks are kept.
- `--inline-suppressions <allow|require-reason|ignore>` for `run` and `changed`.

### Fixed — integrations
- **Claude Code hook findings never reached Claude.** The PostToolUse hook printed plain text to stdout and exited 0, which Claude Code writes to its debug log without showing it to Claude. The hook now returns the documented JSON (`decision: "block"` + `reason` for findings, `hookSpecificOutput.additionalContext` for advisories).
- **Inline directives silently hid AI Guard findings.** In the CLI, the Action and the Claude hook, a bare `// eslint-disable-line`, a targeted `eslint-disable-next-line ai-guard/<rule>`, a file-wide `/* eslint-disable */` or `/* eslint ai-guard/<rule>: off */` removed findings with no trace. AI Guard's private ESLint instance now always disables inline configuration (it only runs AI Guard rules, so users' own `eslint .` is unaffected). AI Guard applies one shared directive policy instead:
  - **`allow`** (CLI default): directives still hide findings from totals and exit codes, but hidden findings are listed (terminal section, JSON `suppressedIssues`, step summary, SARIF `suppressedFindingsCount`).
  - **`require-reason`** (Claude hook): only directives with ` -- reason` hide findings.
  - **`ignore`** (MCP, unchanged behaviour): findings now carry `inlineDirective` so agents see that their comment did not suppress anything.

  Inline rule-option overrides (`/* eslint ai-guard/x: ["error", {…}] */`) are no longer applied by the CLI.
- **`ai-guard changed` crashed in its default human-readable mode** (`log.summary is not a function`) whenever changed files existed. Found via `tsconfig.cli.json`; the JSON and SARIF modes were unaffected.
- The documented suppression syntax `// ai-guard-disable <rule> -- reason` (CLAUDE.md, generated agent context files) only worked for `no-await-in-loop`. The guidance now uses `// eslint-disable-next-line ai-guard/<rule> -- <reason>`.
- `tsconfig.cli.json` type errors in `changed.ts` (`Promise<void>` on a synchronous function) and `sarif.ts` (`kind` widened to `string`) fixed. Unused imports elsewhere and the optional `import('open')` remain; they are not runtime defects.

### Changed — release-readiness hardening
- `ai-guard integrity --accept` requires an explicit selection (fingerprints shown as `#…` in the output, integrity rule IDs, or the literal `all`) and prints each accepted finding; a bare `--accept` accepts nothing. The record of an acceptance (`integrity-acceptance-added`) can never be accepted.
- Claude Code: the PreToolUse guard also asks before the agent runs `ai-guard integrity --accept`; acceptances the agent writes into `.ai-guard-baseline.json` with an edit tool block the Stop gate (acceptances made by the user only inform). The Stop reason names the exact fingerprints to accept.
- Faster integrity analysis: base contents are read with one `git cat-file --batch`, added lines come from one `git diff -U0`, per-file hook checks limit Git to the edited path, and non-test sources without suppression text are not parsed. A change-wide check of 56 files went from 9.3 s to 3.0 s; the per-file hook check from ~0.6 s to ~0.2 s (Windows 11, Node 22).
- Precision, from replaying 300 commits of expressjs/express, fastify/fastify and sindresorhus/ky:
  - Verification commands are matched by tool invocation, so a step or script that still runs `npm test` with new arguments (or in another job) is an advisory argument change, not a removed check.
  - Removing a duplicate test whose exact title still runs is advisory.
- `npm run typecheck` now also checks `tsconfig.cli.json`; its 14 remaining errors (unused declarations, missing types for the optional `open` import) are fixed.

### Changed
- `js-yaml` (MIT) is a bundled devDependency, used to parse GitHub Actions workflows. No new runtime dependency. `THIRD-PARTY-NOTICES.md` is regenerated and now also lists tsup's CJS shim.

### Added
- `ai-guard changed --baseline [file]` reports only findings that are not recorded in the baseline (default `.ai-guard-baseline.json`). Annotations, the step summary, SARIF, `--json` and the exit code all use the filtered findings; `--json` gains a `baseline: { path, mode, preset, suppressed }` field and the step summary notes how many existing findings were hidden. A missing or malformed baseline exits with code `2` instead of reporting everything. Output without `--baseline` is unchanged.
- GitHub Action input `baseline`: passes `--baseline <file>` to `changed` when `changed-only` is true (ignored, with a warning, for full scans).

### Fixed
- **CLI could not find its bundled plugin outside a project that installs it.** The CJS bundles stubbed `import.meta` as `{}`, so the "load from our own package" fallback threw and `ai-guard` exited with "eslint-plugin-ai-guard is not installed" whenever the scanned directory did not resolve the package itself (e.g. `npx -p eslint-plugin-ai-guard ai-guard run`, which the Action uses when the project has no local install). The CLI and MCP bundles are now built with tsup `shims: true`.
- **Baseline matching hid repeated findings.** Stable mode matched by `file::rule::message` in a set, so once a file had one baselined finding for a rule with a fixed message (e.g. `no-empty-catch`), every later finding of that rule in the file was treated as existing. Matching is now count-based: each baseline entry absorbs one current finding.
- `ai-guard baseline` no longer overwrites a corrupt `.ai-guard-baseline.json` when run without `--save` (it previously treated an unreadable file as "no baseline" and re-saved, recording all current findings). It now exits `1` with the parse error.
- `ai-guard baseline --check` compares with the preset stored in the baseline unless `--preset` is given (it previously always used `recommended`).
- `require-auth-middleware`:
  - Public routes are matched by exact first path segment after an optional `/api`, `/api/vN` or `/vN` prefix. Previously a prefix regex treated `/authors`, `/publications`, `/devices/:id`, `/livestreams` and `/statuses/:id` as public (missed findings) and flagged `/api/health`, `/api/v1/login` and `/v2/auth/refresh` (false positives).
  - `/debug`, `/diagnostics`, `/internal` and `/dev` routes are no longer treated as public. Internal-tooling *files* are still skipped.
  - Fastify routes on `fastify`/`server` receivers are now analyzed (previously only `app`/`router` names were, so most Fastify code was silently skipped and the existing Fastify test passed vacuously). Recognized: `{ onRequest | preParsing | preValidation | preHandler: … }` with identifiers, member references or arrays (`{ onRequest: [fastify.authenticate] }`), and `fastify.addHook('onRequest', fastify.authenticate)` as router-level auth.
  - Middleware arrays (`[requireAuth, validate]`) and member references (`auth.required`, `passport.authenticate`) are recognized; `auth.optional` is not.
  - `router.use('/admin', protect)` covers only routes under `/admin` instead of the whole router.
  - Receivers whose names end in `routes` (`userRoutes`) are analyzed; HTTP clients named `api`/`client` are not.
  - An invalid `internalPathPatterns` regex now fails with an error naming the rule, option and pattern.
  - Messages are unchanged, so SARIF fingerprints and baseline entries for existing findings stay stable. Expect some new findings on the routes listed above.
- `docs/github-actions.md` baseline example claimed `ai-guard run` reports only new issues after `baseline save`; `run` never read the baseline. The example now uses `changed --baseline` / the Action input.

## [1.4.2] — 2026-10-20

### Changed
- Runtime `dependencies` reduced from 8 packages to 1 (`@typescript-eslint/utils`). The MCP SDK, `zod`, `chalk`, `ora`, `commander` and `@inquirer/prompts` are now bundled into `dist/` and moved to `devDependencies`; the unused `tsx` dependency is removed. The CLI, MCP server and ESLint plugin behave as before. Tool results, rules and the CLI's output are unchanged.
- Installing the MCP server with `npx` (ai-guard + eslint + @typescript-eslint/parser) now pulls ~112 packages / ~44 MB instead of ~246 packages / ~69 MB. In our cold-cache tests (empty npm cache, same machine) the MCP server typically connected in 15–25 s, with occasional runs at about 30 s, versus 32–35 s in every run of 1.4.1 (Claude Code's default MCP startup timeout is 30 s). ESLint and TypeScript themselves account for most of the remaining time, so a very slow first download can still exceed the timeout.
- `THIRD-PARTY-NOTICES.md` is published with the package and lists the license texts of the bundled packages (`npm run notices` regenerates it from the bundles' source maps).
- The npm tarball is larger (~1.4 MB, up from ~0.5 MB) because those dependencies are now bundled.

---

## [1.4.1] — 2026-10-20

### Fixed
- `--json` and SARIF written to stdout stay valid machine-readable output when `GITHUB_ACTIONS=true`: workflow annotations (`::error`/`::warning`) go to stderr instead of being prepended to the payload. Human-readable mode still prints annotations to stdout; step summaries and `GITHUB_OUTPUT` are unchanged. Applies to `run` and `changed`.
- `ai-guard run --sarif` no longer prints the banner to stdout, so its output parses as SARIF.
- `ai_guard_scan_project` now detects Windows junctions on Node 20 (where `Dirent` reports them as directories) and refuses them with `SYMLINK_IN_PROJECT` like other symlinks.

### Changed (MCP)
- Result contract: `success`, `status` (`complete` | `partial` | `failed`), `clean`, and machine-readable `errors[{code, message, file?, line?}]`. Only `status:"complete"` with `clean:true` is a clean scan; parse errors, skipped files, Git failures and invalid input are never reported as clean.
- All tools declare an `outputSchema` and return `structuredContent`; the text content is the same object as compact JSON, so `JSON.parse(content[0].text)` consumers keep working.
- Scan tools accept `maxIssues` (default **50**, max 1000). Findings are sorted errors first; `totalIssues` counts every finding and `truncated` flags a cut list. Truncation yields `partial` + `RESULT_LIMIT` but keeps `success:true` (analysis completed).
- New `ai_guard_scan_project` tool for bounded directory scans (500 files, 1 MiB/file, 20 MiB total, no symlink traversal).
- `ai_guard_scan_diff` uses strict Git selection: no silent `HEAD~1` fallback, no implicit `GITHUB_BASE_REF`; `base` + `staged` is rejected.
- `ai_guard_rules` accepts `rules: [...]` for targeted lookup (description, remediation, `docsUrl`) and reports `unknownRules`.
- New `verify_changes` MCP prompt (scan → fix → rescan).
- MCP scans run isolated: bundled rules/parser only, no plugin code or inline ESLint directives from the scanned workspace. One tool call at a time (`SERVER_BUSY`).
- `zod` is now a declared dependency.

### Fixed (ignore handling)
- Explicit file scans (`ai-guard run --path <file>`, the Claude PostToolUse hook) bypassed the built-in ignore patterns because they were resolved against the file's own directory. They now resolve against the current directory; ignored files are reported in `RunResult.ignoredFiles` (and not counted in `filesScanned`) instead of as an ESLint config issue or as clean.
- `ai-guard run --path <file>` exits with code **2** and reports "Scan did not run" (`"scanRan": false` in `--json`) when the requested file is ignored and nothing is analyzed. Finding exit codes (`0`/`1`) are unchanged; directory scans and `ai-guard changed` are unaffected.
- Debug logging goes to stderr so `--json` / SARIF stdout stays parseable.

---

## [1.4.0] — 2026-10-02

### Added
- Local MCP server for AI-agent workflows (`ai-guard-mcp`)
- MCP tool `ai_guard_scan_file` — single-file deterministic AST analysis
- MCP tool `ai_guard_scan_diff` — differential Git working tree scanning
- MCP tool `ai_guard_rules` — list available rules, categories, and presets
- Public `ai-guard-mcp` binary in `package.json`

### Improved
- `ai_guard_scan_diff` now includes newly created untracked JS/TS files inside the workspace automatically
- Improved MCP agent-facing tool descriptions and documentation
- Ensured deterministic workspace root synchronization in MCP server

### Validation
- Added MCP integration test coverage (`tests/cli/mcp-server.test.ts`)
- Added untracked-file differential scanning test coverage

---

## [1.3.1] — 2026-09-30

### 📝 Documentation & Count Fixes

- Fixed all stale references from "17 rules" to "18 rules" across CLI messages, docs, and generated context files.
- Added missing `no-dead-branch` to the `RULE_CATEGORIES` in `init-context.ts` (root cause of the 17-rule undercount).
- Fixed `preset.ts` display: "5 more" → "6 more" for recommended preset breakdown.

### 🎯 Agent Preset — First-Class Public Export

- Promoted the internal `agent` preset to a public ESLint config export (`aiGuard.configs.agent`).
- Agent preset includes 5 high-signal rules at `error`: `no-hardcoded-secret`, `no-eval-dynamic`, `no-empty-catch`, `no-sql-string-concat`, `no-floating-promise`.
- Optimized for AI-agent editing workflows (PostToolUse hooks, real-time feedback loops).
- Added preset details to CLI `preset` command display.

### 📖 Type-Aware Accuracy

- Corrected documentation to accurately describe `no-floating-promise` as optionally type-aware (uses TypeScript parser services when available, with syntax/scope-based fallback).
- Replaced inaccurate "No type information required" claims with precise descriptions distinguishing syntax/scope-based analysis from optional type-aware analysis.
- Added explicit dual-mode test suite for `no-floating-promise` covering both syntax-only and type-aware execution paths.

### 🧪 Testing

- New `no-floating-promise-modes.test.ts`: explicit valid/invalid tests for both syntax-only and type-aware modes.
- New `agent-preset.test.ts`: verifies agent preset rule count, rule names, severity, and scan results against a fixture file.
- New `tests/fixtures/agent-patterns.js`: realistic AI-generated Express.js fixture with 5 intentional anti-patterns.
- Added plugin-meta test verifying agent config export with 5 rules.

---

## [1.3.0] — 2026-05-23

### 🚀 Performance Hardening

- **Module-level ESLint instance cache**: `runEslint()` now caches the ESLint instance, plugin module, and TypeScript parser at module level keyed by `cwd::preset`. Eliminates 200-800ms of startup overhead on all warm calls within the same process.
- **Parallel initialization**: ESLint module, plugin, and TS parser now load concurrently via `Promise.all` instead of sequentially.
- **Expanded default ignore patterns**: Added `.cache/`, `.turbo/`, `.nx/`, `vendor/`, `tmp/`, `temp/`, `.yarn/`, `.expo/`, `.svelte-kit/`, `storybook-static/`, `generated/`, `__generated__/`, etc. Dramatically reduces file count for large monorepos.
- **New `TimingBreakdown.fromCache`**: Debug timing output now shows `warm cache` vs `cold start` label to validate caching behavior.

### 🔒 Context-Aware Security Rules (major false-positive reduction)

- **`require-auth-middleware`**: Now suppresses findings in Electron main/preload files, internal scripts (migrate, seed, debug, setup, scaffold), and dev-server files. Also expanded `PUBLIC_ROUTE_PATTERNS` to include `/debug`, `/diagnostics`, `/metrics`, `/swagger`, `/graphql`, `/ready`, `/live`. New schema options: `allowElectronApps` (default: true), `allowInternalScripts` (default: true), `internalPathPatterns`.
- **`require-authz-check`**: Added same Electron/internal file suppression.
- **`no-unsafe-deserialize`**: Suppressed in internal tooling files (scripts, migrations, seeds, fixtures, diagnostics). These commonly use `JSON.parse` on known-safe internal data.

### 🎯 4-Tier Confidence System

- **New `informational` tier** added to `CONFIDENCE_TIER`. Rules with high framework false-positive rates are now `informational` instead of `low`:
  - `no-async-without-await` → `informational` (heavy Next.js/React/framework FP source)
  - `no-redundant-await` → `informational` (mostly stylistic)
- **Informational findings are collapsed by default** in CLI output: `▸ 4 informational hints — run with --verbose to expand`
- **Category summary excludes informational findings** — only actionable issues are counted
- **`[info]` tag** shown in By Rule section for informational rules

### 📊 SARIF Output (GitHub Code Scanning)

- **New `--sarif` flag** on `ai-guard run`: outputs SARIF 2.1.0 JSON to stdout
- **New `cli/utils/sarif.ts`**: Full SARIF 2.1.0 generator. Includes rule descriptors, physical locations, helpUri, and severity mapping.
- **New `examples/ci/github-code-scanning.yml`**: Ready-to-use GitHub Actions workflow for Code Scanning PR annotations
- **`signalSummary` in `--json` output**: Replaces misleading numeric score with `{ high, medium, low, informational, ecosystemIssues, parserErrors }` counts
- **`IssueDetail` now includes `endLine`/`endColumn`** for precise code range highlighting in editors and SARIF viewers

### 🎨 DX Polish

- **New `--quiet` flag**: Only shows errors — suppresses warnings and informational hints. Ideal for strict CI gates.
- **Less alarmist rule messages**: Removed "AI tools frequently generate dangerous..." language from `require-auth-middleware`, `require-authz-check`, `no-unsafe-deserialize` messages.
- **Calmer message tone** across context-aware rules

### 🧪 Tests

- 11 new SARIF output tests (`tests/cli/sarif.test.ts`)
- Test fixtures: `tests/fixtures/electron-app/main.js`, `tests/fixtures/internal-tooling/migrate.js`
- **475 tests total** (up from 464)

---

## [1.2.0] — 2026-05-23

### Added
- Phase 1 hardening: ecosystem error separation, framework-aware async rules
- `--debug-timing` flag with per-phase timing breakdown
- `--verbose` flag for expanding grouped warnings
- Confidence tiers (high/medium/low) in CLI output
- `ai-guard doctor` command for ESLint config diagnostics
- `ai-guard report` HTML report generation
- `ai-guard baseline` for tracking new issues only
- `ai-guard ignore` for suppressing dist/build noise

---

## [1.1.0] — 2026-05-21

### Added
- Initial public release with 17 rules
- `no-empty-catch`, `no-broad-exception`, `no-catch-log-rethrow`, `no-catch-without-use`
- `no-floating-promise`, `no-await-in-loop`, `no-async-without-await`, `no-async-array-callback`, `no-redundant-await`
- `no-hardcoded-secret`, `no-eval-dynamic`, `no-sql-string-concat`, `no-unsafe-deserialize`
- `require-auth-middleware`, `require-authz-check`
- `no-console-in-handler`, `no-duplicate-logic-block`, `no-dead-branch`
- CLI with `run`, `baseline`, `report`, `doctor`, `ignore`, `init` commands
