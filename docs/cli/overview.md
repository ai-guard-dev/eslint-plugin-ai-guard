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

# Strict mode (all 27 rules at error)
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
