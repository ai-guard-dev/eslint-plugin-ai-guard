# Benchmarks

How often AI Guard's lint rules are right on AI-assisted applications, measured on 25 December 2026 with eslint-plugin-ai-guard 1.4.13 from npm. Package-check and test-integrity results are in [Results on real projects](./evidence.md).

**In short:** 72 of 160 reviewed findings (45%) were right, on apps that were not used to fix the rules. 1.4.11 had 33 of 114 (29%). On the same 23 apps, findings dropped from 1,839 to 552 between the two versions, and all 33 findings judged right in 1.4.11 are still reported.

The scripts, the corpus and every raw result, including each reviewed finding with its label and note, are in [benchmarks/](https://github.com/ai-guard-dev/eslint-plugin-ai-guard/tree/main/benchmarks).

## Method

- **Corpus:** public repositories with an agent instruction file (`CLAUDE.md`, `.cursorrules` or `AGENTS.md`) and an Express, Next.js, Prisma or Mongoose dependency, found by GitHub code search. Those between 800 KB and 25 MB are ordered by `sha256("ai-guard-bench:" + name)`, so the choice cannot be tuned to the results. The first 25 were used for 1.4.11 and its fixes; 1.4.13 was measured on the next 25.
- **Scan:** `ai-guard run --preset recommended` on each, without installing dependencies.
- **Review:** up to 10 findings per rule, chosen by hash, each judged with the surrounding code: right (the finding is correct for this code), wrong, or unsure (the file alone does not decide it). Unsure findings are left out.
- **Labels:** the 1.4.13 labels were drafted by an AI model (Claude) and no person has confirmed them yet. The 1.4.11 labels were published as one person's judgment. Compare the two percentages with care; all labels are published so they can be disputed.

## 1.4.13 on 25 new apps

7,478 files, 1,051 findings. **72 of 160** reviewed findings were right (45%); 2 more were unsure. Weighting each rule by its number of findings gives about 47%.

| Rule | Findings | Right in the sample |
| --- | ---: | ---: |
| `no-floating-promise` | 155 | 6 of 10 |
| `no-undeclared-import` | 150 | 10 of 10 |
| `require-auth-middleware` | 145 | 2 of 10 |
| `no-empty-catch` | 128 | 4 of 10 |
| `no-async-without-await` | 115 | 1 of 10 |
| `no-hardcoded-secret` | 74 | 2 of 10 |
| `no-await-in-loop` | 63 | 7 of 9 |
| `no-broad-exception` | 54 | 6 of 10 |
| `require-authz-check` | 51 | 2 of 10 |
| `no-placeholder-implementation` | 31 | 7 of 9 |
| `no-unsafe-deserialize` | 23 | 0 of 10 |
| `no-unsanitized-html` | 15 | 1 of 10 |
| `no-silent-fallback` | 14 | 7 of 10 |
| `no-invisible-unicode` | 11 | 7 of 10 |
| `no-assertionless-test` | 9 | 8 of 9 |

Rules with 5 or fewer findings are in the raw results. All 10 reviewed `no-undeclared-import` findings came from one repository; without that rule, 62 of 150 (41%) were right.

The most common reasons a finding was wrong:

- `require-auth-middleware`: the check runs inside a wrapper around the handler, or the route is public on purpose.
- `no-unsafe-deserialize`: the program reads back data it wrote itself, or the webhook signature was already verified.
- `no-async-without-await`: mocks and functions that must return a promise to match an interface.
- `no-unsanitized-html`: JSON-LD or CSS built only from constants.
- `no-hardcoded-secret`: fake keys in tests.

## The same 23 apps, 1.4.11 and 1.4.13

Findings dropped from **1,839 to 552**. All **33 of 33** findings judged right in the 1.4.11 review are still reported, and **65 of the 81** judged wrong are gone. The first fixes, released in 1.4.12, gave 530; 1.4.13 reports 22 more, because it closed some gaps ([changelog](https://github.com/ai-guard-dev/eslint-plugin-ai-guard/blob/main/CHANGELOG.md)).

What the 1.4.12 fixes changed:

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

Still not fixed, because the file alone does not show the answer:

- `require-auth-middleware`: public routes with no marker (a read-only catalog, an OAuth token exchange), and routers whose authentication is applied where they are mounted when the handler never touches `req.user`.
- `no-sql-string-concat`: table names read from the database's own schema (`sqlite_master`), and fragments returned by a helper function.
- `no-empty-catch`: a parse attempt whose failure the following code handles.

## 1.4.11 results

Measured on 18 December 2026 on 23 apps (two of the 25 could not be checked out on Windows): 6,321 files, 1,839 findings.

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
