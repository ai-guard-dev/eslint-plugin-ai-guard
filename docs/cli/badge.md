# badge

Scan the project and write a README badge with the result.

```bash
npx eslint-plugin-ai-guard badge     # before AI Guard is installed
npx ai-guard badge                   # once it is installed
```

The command runs the same scan as [`run`](run.md), writes the result to a [shields.io endpoint](https://shields.io/badges/endpoint-badge) file, and prints the Markdown for your README. Nothing is sent anywhere: shields.io reads the committed file from your repository.

## Options

| Option | Description |
|---|---|
| `--path <dir>` | Directory to scan (default `.`) |
| `--preset <name>` | `recommended` (default), `strict`, `security` or `agent`. A preset other than `recommended` is named on the badge: `AI Guard (strict)` |
| `--output <file>` | Where to write the endpoint file (default `.github/ai-guard-badge.json`) |
| `--json` | Print the endpoint JSON to stdout and write nothing |

## What the badge says

The badge states what the scan found, never more:

| Scan result | Badge |
|---|---|
| Any error | `AI Guard │ 2 errors` (red) |
| Warnings, no errors | `AI Guard │ 5 warnings` (yellow) |
| Nothing found, but some files could not be parsed | `AI Guard │ 3 files not parsed` (grey) |
| Every file parsed, nothing found | `AI Guard │ passing` (green) |

## Adding it to a README

With a GitHub remote, the command prints the snippet for your repository:

```markdown
[![AI Guard](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2Facme%2Fweb-app%2Fmain%2F.github%2Fai-guard-badge.json)](https://github.com/ai-guard-dev/eslint-plugin-ai-guard)
```

Commit `.github/ai-guard-badge.json`. The badge reads the file from your default branch, so it needs a public repository. For a private repository, use the static badge, which only shows that the project uses AI Guard:

```markdown
[![AI Guard](https://img.shields.io/badge/AI%20Guard-enabled-0284c7)](https://github.com/ai-guard-dev/eslint-plugin-ai-guard)
```

## Keeping it current in CI

The file reflects the last time the command ran. To update it on every push to the default branch:

```yaml
# .github/workflows/ai-guard-badge.yml
name: AI Guard badge
on:
  push:
    branches: [main]
permissions:
  contents: write
jobs:
  badge:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npm ci
      - run: npx ai-guard badge
      - name: Commit the badge if it changed
        run: |
          git diff --quiet -- .github/ai-guard-badge.json && exit 0
          git config user.name "github-actions[bot]"
          git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
          git add .github/ai-guard-badge.json
          git commit -m "chore: update AI Guard badge [skip ci]"
          git push
```

Branch protection that blocks pushes from Actions will stop the commit step; in that case run `ai-guard badge` locally before a release instead.

## Exit codes

`0` when the badge was written, whatever it says. `1` when the scan could not run or scanned no file; nothing is written then, so `passing` always means files were checked.
