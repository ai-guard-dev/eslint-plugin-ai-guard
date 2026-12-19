# Benchmarks

Lint-rule precision on AI-assisted applications, measured on 18 December 2026 with eslint-plugin-ai-guard 1.4.11 from npm. Package-check and test-integrity results are in [Results on real projects](./evidence.md).

The scripts, the corpus and every raw result, including each reviewed finding with its label and note, are in [benchmarks/](https://github.com/ai-guard-dev/eslint-plugin-ai-guard/tree/main/benchmarks). The labels are one person's judgment and are published so they can be checked and disputed.

## Method

- **Corpus:** public repositories with an agent instruction file (`CLAUDE.md`, `.cursorrules` or `AGENTS.md`) and an Express, Next.js, Prisma or Mongoose dependency, found by GitHub code search. Of those between 800 KB and 25 MB, the 25 with the lowest `sha256("ai-guard-bench:" + name)` were taken, so the choice cannot be tuned to the results.
- **Scan:** `ai-guard run --preset recommended` on each, without installing dependencies. In the 1.4.11 run two of the 25 apps could not be checked out on Windows (file paths over 260 characters; the harness now sets `core.longpaths`), so the 1.4.11 results cover **23 apps**: 6,321 files, 1,839 findings.
- **Review:** up to 10 findings per rule, chosen by hash, each judged with the surrounding code: right (the finding is correct for this code), wrong, or unsure (the file alone does not decide it). Unsure findings are left out of precision.

## Results

**33 of 114** reviewed findings were right (29%). Weighting each rule's sample by its number of findings, about 8% of all 1,839 findings were right, because the rule with the most findings was almost always wrong. Precision differs a lot by rule:

| Rule | Findings | Right in the sample |
| --- | ---: | ---: |
| `no-async-without-await` | 1,104 | 0 of 10 |
| `no-undeclared-import` | 227 | 0 of 10 |
| `require-auth-middleware` | 119 | 0 of 10 |
| `no-await-in-loop` | 83 | 4 of 10 |
| `no-broad-exception` | 63 | 10 of 10 |
| `no-hardcoded-secret` | 57 | 3 of 10 |
| `no-empty-catch` | 54 | 2 of 10 |
| `require-authz-check` | 43 | 0 of 7 |
| `no-sql-string-concat` | 32 | 1 of 10 |
| `no-floating-promise` | 19 | 6 of 6 |
| `no-unsanitized-html` | 18 | 1 of 6 |
| `no-client-exposed-secret` | 3 | 3 of 3 |

The raw results also cover the rules with 5 or fewer findings.

## What the review found, and what is fixed

Fixed on `main` for the next release. Rescanning the same 23 apps with the fixed build ([results/after-fixes](https://github.com/ai-guard-dev/eslint-plugin-ai-guard/tree/main/benchmarks/results/after-fixes)) gives **530 findings instead of 1,839**:

| Rule | 1.4.11 | With the fixes | What was wrong |
| --- | ---: | ---: | --- |
| `no-async-without-await` | 1,104 | 148 | Mocks (`vi.fn(async () => 1)`), objects implementing a Promise-returning interface, and stubs that throw |
| `no-undeclared-import` | 227 | 37 | A catch-all `"*"` tsconfig path, and Next.js's own `server-only` and `client-only` |
| `require-auth-middleware` | 119 | 51 | Middleware passed through a `const` array, handlers that use `req.user` (auth applied where the router is mounted), routes in tests, OAuth callbacks |
| `no-await-in-loop` | 83 | 67 | Writes inside a database transaction, polling waits, schema migrations |
| `no-hardcoded-secret` | 57 | 35 | All-zero keys, passphrase fixtures in tests and test-runner config, `API_KEY_PREFIX` |
| `no-empty-catch` | 54 | 39 | Best-effort cleanup (`client.end().catch(() => {})`), telemetry beacons, a reason given at the end of the line |
| `require-authz-check` | 43 | 23 | Role and permission middleware such as `requireAdmin` was not recognised |
| `no-sql-string-concat` | 32 | 16 | SQL built from named constants, `const` column lists and `?` placeholder lists |
| `no-unsanitized-html` | 18 | 17 | A serializer named `safeJsonLdStringify` |
| `no-assertionless-test` | 5 | 4 | A test skipped through `{ skip: 'reason' }` |
| `no-placeholder-implementation` | 4 | 0 | Labels such as `// Unchanged` and `{/* Other actions */}`, empty `protected` hooks |

Checked against the reviewed sample: all **33 of 33** findings judged right are still reported, and **65 of the 81** judged wrong are gone. The fix to how `require-auth-middleware` reads `router.route('/x').get(...)` chains also adds 4 findings that 1.4.11 missed: chains with no middleware, which are now reported like `router.get('/x', handler)`.

These fixes were made from the reviewed sample, so that sample can no longer measure their precision fairly. The next published precision number will come from a fresh sample after the release.

Still not fixed, because the file alone does not show the answer:

- `require-auth-middleware`: public routes with no marker (a read-only catalog, an OAuth token exchange), and routers whose authentication is applied where they are mounted when the handler never touches `req.user`.
- `no-sql-string-concat`: table names read from the database's own schema (`sqlite_master`), and fragments returned by a helper function.
- `no-empty-catch`: a parse attempt whose failure the following code handles.

## What AI Guard does not replace

| Tool | What it does | Overlap with AI Guard |
|---|---|---|
| ESLint core rules | Syntax, style, best practices | `require-await`, `no-await-in-loop` and `no-empty` overlap with AI Guard rules of similar names |
| `@typescript-eslint` | Type-aware linting | `no-floating-promises` and `require-await` are more precise with full type information; AI Guard's versions need no `tsconfig.json` |
| CodeQL | Deep semantic security analysis | Little; CodeQL follows data across files, AI Guard's rules are local |
| Semgrep | Pattern-based security scanning | Some; AI Guard's security rules are narrower and aimed at what coding agents write |

AI Guard's integrity, package and agent-config checks have no direct equivalent in these tools.

## Earlier numbers

Benchmarks published before 1.4.11 (a runtime comparison and a precision audit, last updated for v1.2.8) were measured on a few hand-picked repositories, without a published corpus or labels, and no longer describe the current rules. They are kept in the Git history of this file and are not cited anywhere.

## Reproduce it

```bash
# see benchmarks/README.md for setup
node benchmarks/lint.mjs select
node benchmarks/lint.mjs scan
node benchmarks/lint.mjs sample   # then label the sample
node benchmarks/lint.mjs score
```

If a finding is wrong for your code, open an issue with a minimal snippet and the rule name.
