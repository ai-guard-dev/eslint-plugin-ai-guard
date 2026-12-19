# Benchmarks

Lint-rule precision on AI-assisted applications, measured on 18 December 2026 with eslint-plugin-ai-guard 1.4.11 from npm. Package-check and test-integrity results are in [Results on real projects](./evidence.md).

The scripts, the corpus and every raw result, including each reviewed finding with its label and note, are in [benchmarks/](https://github.com/ai-guard-dev/eslint-plugin-ai-guard/tree/main/benchmarks). The labels are one person's judgment and are published so they can be checked and disputed.

## Method

- **Corpus:** public repositories with an agent instruction file (`CLAUDE.md`, `.cursorrules` or `AGENTS.md`) and an Express, Next.js, Prisma or Mongoose dependency, found by GitHub code search. Of those between 800 KB and 25 MB, the 25 with the lowest `sha256("ai-guard-bench:" + name)` were taken, so the choice cannot be tuned to the results.
- **Scan:** `ai-guard run --preset recommended` on each, without installing dependencies: 6,321 files, 1,839 findings.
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

Fixed on `main` for the next release. A rescan of the same apps with the fixed build ([results/after-fixes](https://github.com/ai-guard-dev/eslint-plugin-ai-guard/tree/main/benchmarks/results/after-fixes)) gives:

| Rule | 1.4.11 | With the fixes | What was wrong |
| --- | ---: | ---: | --- |
| `no-async-without-await` | 1,104 | 154 | Mocks (`vi.fn(async () => 1)`), objects implementing a Promise-returning interface, and stubs that throw |
| `no-undeclared-import` | 227 | 37 | A catch-all `"*"` tsconfig path, and Next.js's own `server-only` and `client-only` |
| `require-authz-check` | 43 | 23 | Role and permission middleware such as `requireAdmin` was not recognised |

The rescan found a few more files than the 1.4.11 run (6,786 against 6,321), so compare the rules, not the totals.

Not fixed yet:

- `require-auth-middleware` flags routes whose authentication is applied where the router is mounted, often in another file.
- `no-empty-catch` reports best-effort cleanup such as `client.end().catch(() => {})`.
- `no-hardcoded-secret` reports placeholder credentials in test files.

Precision will be measured again on the same corpus after the next release.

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
