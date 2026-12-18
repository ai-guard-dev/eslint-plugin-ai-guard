# Benchmarks

The scripts in this folder produce every number in [docs/benchmarks.md](../docs/benchmarks.md). They run the **published** CLI from npm, never the working tree, so a result belongs to a release. Raw results are committed under `results/<version>/`.

## Setup

```bash
# a clean install of the release being measured
mkdir runner && cd runner && npm init -y >/dev/null
npm install eslint-plugin-ai-guard@1.4.11 @typescript-eslint/parser eslint@9
cd ..

export AI_GUARD_CLI=$PWD/runner/node_modules/eslint-plugin-ai-guard/dist/cli/index.js
export AI_GUARD_BENCH_WORK=$PWD/bench-work   # clones go here, outside the repository
```

Node.js 20 or later, Git, and the GitHub CLI (`gh`, signed in) for the code searches. To measure an unreleased build, point `AI_GUARD_CLI` at `dist/cli/index.js` of a local build and set `AI_GUARD_BENCH_LABEL` (for example `after-fixes`), so its results do not overwrite a release's.

## What each script measures

| Command | Result file | What it measures |
|---|---|---|
| `node benchmarks/package-checks.mjs campaign` | `campaign.json` | The 37 names of the 2017 crossenv campaign, from npm's own post |
| `node benchmarks/package-checks.mjs real-deps` | `real-deps.json` | Every dependency in the root manifests of the projects in `corpus.json`, with `verify-deps --all` |
| `node benchmarks/package-checks.mjs malicious 150` | `malicious.json` | The newest reports in [ossf/malicious-packages](https://github.com/ossf/malicious-packages), npm and PyPI, at the reported versions |
| `node benchmarks/package-checks.mjs fresh` | `fresh-release.json` | Age of the latest release of the 5,000 packages in the bundled popular list |
| `node benchmarks/integrity.mjs planted` | `integrity-planted.json` | Known weakenings planted in 12 real repositories |
| `node benchmarks/integrity.mjs history 100` | `integrity-history.json` | `ai-guard integrity` on the last 100 commits of the same repositories, which a human reviews |
| `node benchmarks/workflows.mjs collect` then `scan` | `agent-workflows.json` | `scan-agent-config` on public GitHub workflows that run AI agents |
| `node benchmarks/lint.mjs select`, `scan`, `sample`, `score` | `lint-recommended.json`, `lint-review-recommended.json`, `lint-precision-recommended.json` | The `recommended` preset on 25 AI-assisted applications, and a hand-reviewed sample of its findings |

## How the corpora were chosen

- **Package checks** (`corpus.json`): 15 large JavaScript projects, 9 open-source JavaScript apps and 8 open-source Python apps, chosen before the run for size and for using npm or PyPI dependencies the usual way. None of them is used in AI Guard's tests.
- **Integrity**: 6 JavaScript and 6 Python libraries with real test suites. Repositories used while developing the integrity checks (zustand, swr, ky, attrs, flask, httpx) are left out.
- **Lint**: public repositories with an agent instruction file (`CLAUDE.md`, `.cursorrules` or `AGENTS.md`) and an Express, Next.js, Prisma or Mongoose dependency, found by code search (`lint-candidates.tsv`). Of those between 800 KB and 25 MB, the 25 with the lowest `sha256("ai-guard-bench:" + name)` were taken, so the choice cannot be tuned to the results.
- **Agent workflows**: every public workflow file that GitHub code search returned for `anthropics/claude-code-action`, `openai/codex-action`, `google-github-actions/run-gemini-cli` or `--dangerously-skip-permissions`.

## Reviewing lint findings

`lint.mjs sample` takes up to 10 findings per rule, chosen by hash, with 8 lines of context each. A person labels each one `tp` (the finding is right for this code), `fp` (it is wrong) or `unsure` (the file alone does not decide it), with a one-line note. `unsure` is left out of precision. `lint.mjs score` reports the precision of the sample and an estimate for all findings, weighting each rule's sample precision by its number of findings.

The labels are one reviewer's judgment and are committed with their notes so they can be checked and disputed.

## Harness errors found and fixed

The first planted-integrity run missed 4 of 70 changes because of the harness, not the product: in axios and date-fns it deleted only the first line of a multi-line assertion, which broke the file's syntax, and in rich it planted a comment inside a string in a benchmark file, which AI Guard correctly ignores. The planting was fixed and the run repeated. The repeated run is the one published.

The scripts restore every file they change from a saved copy. They never run `git reset`, `git clean` or a forced checkout.
