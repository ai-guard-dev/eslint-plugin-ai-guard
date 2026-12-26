# CLI Overview

The `ai-guard` CLI makes it instant to scan any JavaScript or TypeScript project for AI-generated code patterns — with **zero ESLint configuration required.**

---

## Installation

The CLI is included in the `eslint-plugin-ai-guard` package:

```bash
# Run without installing (recommended for first use)
npx eslint-plugin-ai-guard run

# Installed in the project: the CLI is `ai-guard`
npm install --save-dev eslint-plugin-ai-guard
npx ai-guard run

# Or install globally
npm install -g eslint-plugin-ai-guard
ai-guard run
```

---

## Commands

| Command | Description | When to use |
|---|---|---|
| [`run`](run.md) | Scan your project | First thing, any time |
| [`init`](init.md) | Auto-configure ESLint | Before editor integration |
| [`init-context`](init-context.md) | Generate AI agent rules | To configure Claude/Cursor/Copilot |
| [`doctor`](doctor.md) | Diagnose setup issues | When something isn't working |
| [`preset`](preset.md) | Interactive preset selector | To change rule severity levels |
| [`ignore`](ignore.md) | Add default ignores to config | To suppress dist/build noise |
| [`baseline`](baseline.md) | Save + diff issues over time | For gradual adoption |
| `changed` | Scan only changed files (`--integrity` adds check integrity) | Pull requests and CI |
| [`integrity`](../integrity.md) | Detect changes that weaken checks vs a base revision | Before merging agent-written changes |
| [`verify`](verify.md) | One verdict for the current change | Before calling work done or merging |
| [`verify-deps`](verify-deps.md) | Check npm and PyPI packages before they are installed | When a change adds dependencies |
| [`init-hooks`](../integrations/agents.md) | Hooks for Claude Code, Cursor and Codex | Once per project |
| [`init-git-hook`](../integrations/git-hook.md) | Pre-commit gate running `verify --staged` | Once per project |
| [`init-oxlint`](../integrations/oxlint.md) | Run AI Guard in Oxlint | Projects that lint with Oxlint |
| [`scan-agent-config`](scan-agent-config.md) | Check agent instructions and MCP config | When adding or reviewing agent config |
| [`duplicates`](duplicates.md) | Report code a change copied from elsewhere in the repository | In pull requests; `--all` for an audit |
| [`badge`](badge.md) | Write a README badge with the scan result | Once, then in CI on pushes to the default branch |
| `changed --test-integrity` ([details](test-integrity.md)) | Flag weakened tests in a change | In pull requests |

---

## Common Options

| Command | Purpose | Common Options |
| :--- | :--- | :--- |
| `protect` | Set up everything in one step: install, agent hooks, pre-commit gate, agent-config check ([docs](protect.md)) | `--agent <list>`, `--manager <name>`, `--check-installs`, `--no-install`, `--no-agent-hooks`, `--no-git-hook`, `--dry-run`, `--json` |
| `run` | Scan your workspace using AI Guard AST rules | `--path <dir>`, `--strict`, `--security`, `--json`, `--sarif`, `--fail-on <level>`, `--max-warnings <n>`, `--inline-suppressions <mode>` |
| `changed` | Fast CI scan — only scans modified files in git | `--pr`, `--staged`, `--base <branch>`, `--baseline [file]`, `--integrity <off\|report\|enforce>`, `--test-integrity`, `--inline-suppressions <mode>`, `--strict`, `--sarif`, `--sarif-output <file>`, `--fail-on <level>` |
| `verify` | One verdict for the current change ([docs](verify.md)) | `--base <ref>`, `--staged`, `--preset <name>`, `--strict`, `--json` |
| `verify-deps` | Check npm and PyPI packages before they are installed ([docs](verify-deps.md)) | `[packages...]`, `--base <ref>`, `--staged`, `--all`, `--pypi`, `--json`, `--sarif`, `--fail-on <level>`, `--no-openssf` |
| `scan-agent-config` | Scan agent instructions and MCP config ([docs](scan-agent-config.md)) | `--path <dir>`, `--json`, `--sarif`, `--fail-on <level>`, `--update-lock` |
| `duplicates` | Report code a change copied from elsewhere in the repository ([docs](duplicates.md)) | `--base <ref>`, `--staged`, `--all`, `--include-tests`, `--min-tokens <n>`, `--json`, `--sarif`, `--fail-on <level>` |
| `integrity` | Detect changes that weaken checks vs a base revision ([docs](../integrity.md)) | `--base <ref>`, `--pr`, `--staged`, `--enforce`, `--json`, `--sarif`, `--accept <fingerprints\|all>` |
| `init` | Automatically detect environment & configure ESLint | `--preset <name>`, `--flat`, `--dry-run`, `-y, --yes` |
| `init-hooks` | Hooks for Claude Code, Cursor and Codex ([docs](../integrations/agents.md)) | `--agent <list>`, `--check-installs`, `--no-stop-hook`, `--no-bash-guard`, `--dry-run` |
| `init-git-hook` | Pre-commit gate running `verify --staged` ([docs](../integrations/git-hook.md)) | `--manager <name>`, `--check-deps`, `--dry-run` |
| `init-oxlint` | Add AI Guard to `.oxlintrc.json` ([docs](../integrations/oxlint.md)) | `--preset <name>`, `--dry-run` |
| `init-context` | Generate prompt instruction files for AI coding agents | `-a, --all`, `--force`, `--dry-run`, `--rules <categories>` |
| `doctor` | Diagnose your ESLint, parser, and plugin environment | (No options needed — prints actionable diagnostic report) |
| `baseline` | Record existing findings, then report only new ones | `create`, `check`, `--fail-on <level>`, `--json`, `--mode <strict\|stable>`, `--preset <name>` |
| `badge` | Scan and write a README badge with the result ([docs](badge.md)) | `--path <dir>`, `--preset <name>`, `--output <file>`, `--json` |
| `report` | Generate an interactive standalone HTML audit report | `--path <dir>`, `--preset <name>`, `--output <file>`, `--no-open`, `--json` |
| `preset` | Interactively select and switch active preset in config | (Interactive prompt with automatic config patch & backup) |
| `ignore` | Add standard ignore paths (`.next`, `dist`, `build`) to config | (Patches flat config or legacy ignores safely) |

---

## Global Options

```
ai-guard [command] --help     Show help for any command
ai-guard --version            Print version
```

---

## Quick Examples

```bash
# Zero config — scan current directory
npx ai-guard run

# Scan a specific path
npx ai-guard run --path src/api

# Scan a single file
npx ai-guard run --path src/api/users.ts

# Strict mode (all 33 rules at error)
npx ai-guard run --strict

# Security scan only
npx ai-guard run --security

# CI mode — JSON output, fail if any warnings
npx ai-guard run --json --max-warnings 0

# Set up ESLint config automatically
npx ai-guard init

# Generate rules for Claude Code, Cursor, and Copilot
npx ai-guard init-context --all

# Debug setup issues
npx ai-guard doctor

# Gradual adoption baseline
npx ai-guard baseline --save
npx ai-guard baseline --check
```

---

## Exit Codes

| Code | Meaning |
|---|---|
| `0` | No errors found (warnings may exist) |
| `1` | Errors found, or `--max-warnings` exceeded |
| `2` | Nothing was checked, or some files were not: an explicitly named file matched an ignore pattern, a file could not be parsed, or `changed` could not diff against its base (unknown branch, base not fetched) |

---

## Next Steps

- [run →](run.md) — Full `run` command documentation
- [init →](init.md) — Setting up ESLint integration
- [init-context →](init-context.md) — Generating rules for AI agents
- [doctor →](doctor.md) — Diagnosing setup issues
- [preset →](preset.md) — Switching recommended/strict/security presets
- [ignore →](ignore.md) — Adding default ignore patterns
- [baseline →](baseline.md) — Tracking only newly introduced issues
- [Getting Started Guide →](../guides/getting-started.md)
