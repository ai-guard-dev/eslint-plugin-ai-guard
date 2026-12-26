# GitHub Actions Integration Guide

> **ai-guard** integrates natively with GitHub pull request workflows: detecting reliability and
> security issues in AI-generated code, generating SARIF reports for GitHub Code Scanning, and
> posting inline PR annotations at the exact line of each finding.

---

## Quick Start (5 minutes)

```yaml
# .github/workflows/ai-guard.yml
name: AI Guard

on: [pull_request]

permissions:
  security-events: write
  contents: read

jobs:
  scan:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0  # Required for changed-file detection

      - uses: actions/setup-node@v4
        with:
          node-version: 20
          cache: 'npm'

      - run: npm ci

      - name: Scan changed files
        run: |
          npx ai-guard changed \
            --pr \
            --strict \
            --sarif \
            --sarif-output ai-guard-results.sarif \
            --fail-on high

      - name: Upload to GitHub Code Scanning
        uses: github/codeql-action/upload-sarif@v3
        if: always()
        with:
          sarif_file: ai-guard-results.sarif
          category: ai-guard
```

This produces:
- ✅ Inline PR annotations at the exact line of each finding
- ✅ GitHub Advanced Security summary in the PR check
- ✅ Persistent alerts in `Security → Code scanning`
- ✅ PR status check that blocks merges on high-severity findings

---

## The AI Guard Action

The Action runs the same scan without writing the commands yourself.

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

### Inputs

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

### Outputs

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

## Workflow Variants

### PR-only changed-file scan (recommended)

Scans only the files changed in the pull request. Fastest — scales to large monorepos.

The diff is taken from the merge base with `origin/<base>` (or the local `<base>` branch). On GitHub's merge-commit checkout without base history, the merge commit's first parent is used. If none of these work — a mistyped `--base`, or a shallow clone without the base branch — `changed` exits with code 2 instead of scanning a different range or reporting "nothing to scan". Run from a package directory (`working-directory: packages/app`), it scans the changed files under that directory, and SARIF URIs and annotations stay relative to the repository root.

```yaml
- name: Scan changed files
  run: |
    npx ai-guard changed \
      --pr \
      --strict \
      --sarif \
      --sarif-output results.sarif \
      --fail-on high
```

### Full project scan on push to main

```yaml
name: AI Guard Full Scan

on:
  push:
    branches: [main]
  schedule:
    - cron: '0 6 * * 1'  # Weekly Monday 6am UTC

permissions:
  security-events: write
  contents: read

jobs:
  full-scan:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 20
          cache: 'npm'
      - run: npm ci

      - name: Full project scan
        run: |
          npx ai-guard run \
            --path src \
            --strict \
            --sarif \
            --sarif-output results.sarif \
            --fail-on errors

      - name: Upload to GitHub Code Scanning
        uses: github/codeql-action/upload-sarif@v3
        if: always()
        with:
          sarif_file: results.sarif
          category: ai-guard
```

### Baseline mode (adopt incrementally)

Report only issues introduced after a baseline snapshot. Useful for
onboarding ai-guard onto a codebase with existing issues: PRs that touch
legacy files fail only on what they add.

Create the baseline once, locally, and commit it:

```bash
npx ai-guard baseline --save        # writes .ai-guard-baseline.json
git add .ai-guard-baseline.json
```

Then filter PR scans against it — with the Action:

```yaml
- uses: ai-guard-dev/eslint-plugin-ai-guard@v1
  with:
    changed-only: 'true'
    baseline: .ai-guard-baseline.json
```

or with the CLI:

```yaml
- name: Scan changed files against baseline
  run: |
    npx ai-guard changed --pr --baseline \
      --sarif \
      --sarif-output results.sarif
  # Annotations, the step summary, SARIF and the exit code cover only
  # findings that are not recorded in the baseline.
```

Do not run `ai-guard baseline --save` in the same job: it would record the
PR's new findings as existing ones. `ai-guard run` does not read the baseline;
use `ai-guard baseline --check` for a full-project comparison. A missing or
corrupt baseline file makes `changed --baseline` exit with code `2` instead of
silently reporting everything (or nothing).

### Check integrity (fail PRs that weaken checks)

Detect PRs that skip or delete tests, add `eslint-disable`/`@ts-ignore`, lower coverage thresholds or TypeScript strictness, or remove CI steps ([details](integrity.md)). Integrity compares the PR with its merge-base, so check out full history:

```yaml
- uses: actions/checkout@v4
  with:
    fetch-depth: 0

- uses: ai-guard-dev/eslint-plugin-ai-guard@v1
  with:
    changed-only: 'true'
    integrity: enforce        # or: report (never fails)
```

or with the CLI:

```yaml
- run: npx ai-guard changed --pr --integrity enforce --sarif --sarif-output results.sarif
```

High-confidence findings fail the job in `enforce` mode (even with `fail-on: none`); advisory findings appear as notices and never fail it. Findings are annotated on the PR, listed in the step summary, uploaded in the same SARIF run (`properties.aiGuardIntegrity`), and counted in the `integrity-high-count` / `integrity-advisory-count` outputs. If the base cannot be resolved (shallow clone), the scan exits with code 2 instead of passing, in both `enforce` and `report` mode: there is no change set to lint or analyze.

To accept an intended weakening, run `npx ai-guard integrity --base main --accept <fingerprint>` locally (the `#…` value shown for the finding) and commit `.ai-guard-baseline.json`; `--accept` is refused in CI, and the PR that adds the acceptance shows it as an advisory finding.

### Security-only scan

```yaml
- name: Security scan
  run: |
    npx ai-guard run \
      --security \
      --sarif \
      --sarif-output security.sarif \
      --fail-on errors
```

---

## Test Integrity

Set `test-integrity: 'true'` to flag tests the PR deleted, skipped, focused or weakened. It needs the base branch history, so check out with `fetch-depth: 0`. A focused test fails under the default `fail-on: high`; the other findings are annotations unless you use `fail-on: medium`. See [Test integrity](./cli/test-integrity.md).

## Fail Strategies

| Flag | Behavior |
|------|----------|
| `--fail-on errors` | Fail on any error-level finding (default) |
| `--fail-on high` | Fail only on high-severity findings |
| `--fail-on warnings` | Fail on any finding including warnings |
| `--fail-on none` | Never fail — always continue workflow |
| `--max-warnings 0` | Fail on any warning |

---

## SARIF and GitHub Code Scanning

ai-guard generates SARIF 2.1.0 output that integrates directly with GitHub Advanced Security.

**With the Action, add the upload step yourself.** `ai-guard-dev/eslint-plugin-ai-guard@v1` annotates the pull request and writes the job summary, and it writes the SARIF file (output `sarif-file`), but it does not upload to Code Scanning. Give the Action step an `id` and add `github/codeql-action/upload-sarif@v3` after it with `if: always()` (the scan step fails the job when it finds high-confidence issues), `sarif_file` set to that step's `sarif-file` output, and `category: ai-guard`. The README has the full workflow.

### Why findings persist across runs

ai-guard emits three stable identity anchors in every SARIF upload:

1. **`automationDetails.id: "ai-guard"`** — groups all uploads under one persistent analysis slot
2. **`partialFingerprints["ai-guard/v1"]`** — SHA-256 per finding for deduplication across reruns
3. **`category: ai-guard`** on the upload step — links to the persistent Code Scanning slot

Without these, GitHub treats every upload as a fresh snapshot, closes old alerts, and never
promotes findings to the repository-level alert tracker.

### Path resolution

Artifact URIs in SARIF must be repository-relative POSIX paths (e.g., `src/handler.ts`).
ai-guard automatically strips `GITHUB_WORKSPACE` from absolute runner paths, removes drive
letters (Windows), and converts backslashes to forward slashes.

### Required permissions

```yaml
permissions:
  security-events: write  # Required for upload-sarif
  contents: read          # Required for checkout
```

---

## Debug Flags

When findings don't appear in Code Scanning, use these flags to diagnose:

```bash
# Trace path normalization
npx ai-guard changed --sarif --debug-sarif-paths

# Trace SARIF persistence identity (fingerprints, automationDetails)
npx ai-guard changed --sarif --debug-sarif-persistence

# Trace SARIF tag and severity normalization
npx ai-guard changed --sarif --debug-sarif

# All debug output combined
npx ai-guard changed --sarif \
  --debug-sarif \
  --debug-sarif-paths \
  --debug-sarif-persistence
```

---

## Environment Variables

| Variable | Used By | Purpose |
|----------|---------|---------|
| `GITHUB_WORKSPACE` | Path normalizer | Strip absolute runner paths from SARIF URIs |
| `GITHUB_BASE_REF` | Changed-file scanner | Base branch for PR diff |
| `GITHUB_HEAD_REF` | Changed-file scanner | Head branch for PR diff |
| `GITHUB_STEP_SUMMARY` | Summary writer | Write markdown summary to PR check |
| `GITHUB_OUTPUT` | Output writer | Emit `totalIssues` and `sarifPath` as step outputs |

These are all set automatically by GitHub Actions. No manual configuration needed.

---

## Example: Complete Production Workflow

```yaml
name: AI Guard

on:
  pull_request:
  push:
    branches: [main]

permissions:
  security-events: write
  contents: read

jobs:
  ai-guard:
    name: AI Guard Scan
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0

      - uses: actions/setup-node@v4
        with:
          node-version: 20
          cache: 'npm'

      - run: npm ci

      - name: Scan (PR — changed files only)
        if: github.event_name == 'pull_request'
        run: |
          npx ai-guard changed \
            --pr \
            --strict \
            --sarif \
            --sarif-output ai-guard-results.sarif \
            --fail-on high

      - name: Scan (push — full project)
        if: github.event_name == 'push'
        run: |
          npx ai-guard run \
            --path src \
            --strict \
            --sarif \
            --sarif-output ai-guard-results.sarif \
            --fail-on errors

      - name: Upload to GitHub Code Scanning
        uses: github/codeql-action/upload-sarif@v3
        if: always()
        with:
          sarif_file: ai-guard-results.sarif
          category: ai-guard
```
