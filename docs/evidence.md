# Results on real projects

AI coding agents install packages, edit tests and write code that looks finished. This page shows what AI Guard's package checks and integrity checks did on real projects and real attack data. Lint-rule precision is on [Benchmarks](./benchmarks.md).

Measured on 18 December 2026 with eslint-plugin-ai-guard 1.4.11 from npm. The scripts and every raw result are in [benchmarks/](https://github.com/ai-guard-dev/eslint-plugin-ai-guard/tree/main/benchmarks); its README explains how to rerun each one.

| Result | Number |
|---|---|
| Real dependencies blocked (911 from 15 large projects, 421 from 9 JavaScript apps, 732 from 8 Python apps) | **0 of 2,064** |
| Names from the 2017 crossenv malware campaign blocked | **37 of 37** |
| Test weakenings planted in 12 real repositories that integrity reported | **69 of 70** |
| Lint rules with identical results in ESLint and Oxlint | **33 of 33** (54 findings in each) |

## 1. Real dependencies are not blocked

A check that blocks real packages gets turned off. So blocking is reserved for facts (the package or version does not exist, it is listed as malicious, or npm replaced it with a security placeholder) and for combinations that match how malicious packages look: a look-alike name or an install script on a package that is new or rarely downloaded. Everything else is a warning.

We ran `verify-deps --all` on every dependency in the root manifests of:

- 15 large open-source projects: React, Next.js, Vite, Astro, SvelteKit, ESLint, Prettier, Storybook, Strapi, Directus, NestJS, TypeORM, undici, Mermaid and Excalidraw (911 dependencies);
- 9 open-source JavaScript apps (421);
- 8 open-source Python apps, among them Sentry, Saleor, Zulip and NetBox (732).

None of them is used in AI Guard's tests.

| Result | Packages |
|---|---:|
| Blocked | **0** |
| Warned (some for more than one reason) | 143 |
| – published vulnerability in the resolved version | 46 |
| – release under a day old | 65 |
| – deprecated | 19 |
| – install script | 7 |
| – new package | 5 |
| – look-alike name | 4 |

252 Python dependencies that come from a private package index were skipped by design and are not in the 2,064.

## 2. A real malware campaign is blocked

In August 2017 a typosquatting campaign published packages such as `crossenv` (for `cross-env`) and `mongose` (for `mongoose`) that sent the installing machine's environment variables, tokens included, to the attacker. npm removed them and left empty placeholders. We checked the 37 names in npm's own report of the campaign.

| Result | Names | Detail |
|---|---:|---|
| Blocked: npm security placeholder | 35 | Where the name imitates a popular package, the message names it: `crossenv` → `cross-env`, `babelcli` → `@babel/cli`, `jquery.js` → `jquery` |
| Blocked: listed as malicious | 2 | `opencv.js` and `openssl.js` are still published by the 2017 account. The [OpenSSF Malicious Packages](https://github.com/ossf/malicious-packages) data lists them, and since 1.4.11 AI Guard reads it through OSV. With 1.4.6 they passed. |

## 3. Weakened tests are caught

`ai-guard integrity` compares a change with its base and reports what makes checks weaker. We planted known weakenings, one at a time, in 12 real repositories with real test suites: got, axios, express, fastify, chalk and date-fns; requests, click, rich, starlette, typer and pydantic-settings. The repositories used while developing the checks (zustand, swr, ky, attrs, flask, httpx) were left out.

The planted changes: a skipped, focused or deleted test, a removed assertion, a blanket `eslint-disable`, `@ts-ignore`, `# type: ignore` or `# noqa`, a unittest skip, and a test script changed to pass anyway.

**69 of 70** were reported. The miss was a removed assertion in date-fns's time-zone checks (`pkgs/core/test/dst/parseISO/basic.ts`), a plain script with top-level asserts and no test blocks. Integrity counts assertions per test, so it doesn't see this one.

The first run missed 4 of 70 because of the harness, not the product; [benchmarks/README.md](https://github.com/ai-guard-dev/eslint-plugin-ai-guard/blob/main/benchmarks/README.md#harness-errors-found-and-fixed) explains what was wrong. The published run is the repeated one.

## 4. How often popular packages have a release under a day old

A hijacked maintainer account publishes a malicious release like any other release, and such releases are usually removed within hours. AI Guard warns about a release under a day old, and its install hook asks before installing one, unless the project's package manager already enforces a cooldown that long.

To check the window against data, we measured the age of the latest release of each of the 5,000 most-downloaded npm packages (4,996 answered):

| Latest release younger than | Share of the top 5,000 | Packages |
|---|---:|---:|
| 6 hours | 1.58% | 79 |
| **24 hours (default)** | **5.32%** | **266** |
| 48 hours | 9.21% | 460 |
| 72 hours | 10.49% | 524 |
| 7 days | 14.81% | 740 |

On that day a one-day window affected about 5 in 100 installs of popular packages. That is a warning in `verify-deps` and a question in the hook, never a block. `--fresh-hours` changes it.

When a project configures a release cooldown (npm `min-release-age`, pnpm `minimumReleaseAge`, Yarn `npmMinimalAgeGate`, Bun `minimumReleaseAge`), the check steps aside. A cooldown is the better fix, because it covers every install, including the ones AI Guard never sees.

## 5. Reading a publish time without downloading megabytes

The npm document that lists a package's publish times is large for popular packages (TypeScript's is 16 MB), and its `Last-Modified` header moves on every change, not only on releases. The tarball's own `Last-Modified` header, read with a `HEAD` request that downloads nothing, is the publish time. Compared with the registry's publish times for 45 versions of 15 packages (measured with 1.4.6), it was 1.3 to 12.2 seconds after the publish for 38 versions and later for 7 re-uploaded old versions, never earlier. So the check can make a release look newer than it is, never older, and cannot miss a fresh release this way.

## 6. Same results in ESLint and Oxlint

AI Guard's 33 lint rules also run as an Oxlint JS plugin. CI lints a fixture set with both linters, every rule at error, and fails on any difference in file, rule or line, or if any rule is never triggered. With Oxlint 1.93.0 and 1.4.11: 54 findings in each, identical, with 33 of 33 rules exercised.

## 7. What this does not show

- These are one day's numbers (18 December 2026). Fresh-release counts depend on what was released that day.
- Lint-rule precision on application code is low in 1.4.11: 33 of 114 reviewed findings were right. See [Benchmarks](./benchmarks.md) for each rule and what is fixed.
- Blocking only on facts means some malicious packages pass with a warning or nothing at all. A new malicious name with no install script and no look-alike to a popular package is reported as new, not blocked. For example, `expresss` (registered in 2016, about 755 downloads a week) installs with a look-alike warning.
- Hooks in real agents: in the Codex CLI, the finish gate caught a placeholder function the agent wrote, the guard stopped `git commit --no-verify`, and an install of a release from the last day was refused (tested with 1.4.6). Cursor was not tested in the editor; its hooks follow Cursor's documented format.
- Not finished for 1.4.11: a sample of recent OpenSSF malicious-package reports, the scan of public workflows that run AI agents, and integrity on 100 commits of real history. The scripts are in [benchmarks/](https://github.com/ai-guard-dev/eslint-plugin-ai-guard/tree/main/benchmarks) and the results will be added when they are run.

## 8. Reproduce it

Every number above comes from the published CLI. Network checks are opt-in and only query the public registries and OSV; packages from a private registry are skipped.

```bash
# the 2017 campaign
npx -p eslint-plugin-ai-guard ai-guard verify-deps crossenv babelcli jquery.js mongose nodemailer.js opencv.js

# every dependency of a project, at the versions a fresh install would pick
npx -p eslint-plugin-ai-guard ai-guard verify-deps --all --json

# what a branch weakened
npx -p eslint-plugin-ai-guard ai-guard integrity --base origin/main

# the full benchmark runs: see benchmarks/README.md
```
