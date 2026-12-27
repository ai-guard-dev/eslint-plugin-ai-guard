---
name: secure-project
description: Make a JavaScript, TypeScript or Python project written with AI coding tools safer. Previews and sets up AI Guard (open source) after the user agrees, scans the existing code, checks the dependencies, and lists the risks that need another tool or a person. Use when the user asks to secure a project, make it safe, add guardrails for Claude Code, Cursor or Codex, or stop an agent from skipping or weakening tests.
---

# Secure a project

AI Guard is the npm package `eslint-plugin-ai-guard` (MIT, https://github.com/ai-guard-dev/eslint-plugin-ai-guard). The npm package named `ai-guard` is an unrelated project, so use the full name until AI Guard is installed.

## 1. Preview, then ask

From the project root:

```bash
npx --yes eslint-plugin-ai-guard protect --dry-run
```

This downloads the package from npm and changes nothing in the project. Show the user what it would change, and say in plain words:

- it adds one development dependency (and a TypeScript parser when needed);
- it adds hooks that run on this computer after the agent edits files and before it finishes;
- it adds a check before each commit.

**Ask whether to go ahead. Set it up only if they agree.** If they decline, continue with step 3 and use `npx --yes eslint-plugin-ai-guard` in place of `npx ai-guard`.

## 2. Set it up

```bash
npx --yes eslint-plugin-ai-guard protect
```

Add `--check-installs` if the user also wants npm and PyPI packages checked before they are installed. It sends package names to the public registries, so ask first. Report any step that failed. In Codex, tell the user to run `/hooks` once and trust the new hooks.

## 3. Look at the code that is already there

```bash
npx ai-guard run --security    # JavaScript and TypeScript
npx ai-guard verify-deps       # packages the project declares (uses the network)
npm audit                      # known vulnerabilities, for npm projects
```

Read the code around each finding before changing it. Lint findings include false positives: fix the ones that are right and list the ones that look wrong. Do not disable rules, add ignore comments or skip tests to get a clean result.

## 4. Say what is not covered

AI Guard does not replace these, so tell the user which ones the project lacks:

- **Secrets in Git history:** a secret scanner such as Gitleaks or GitHub secret scanning.
- **Untrusted data followed across files:** CodeQL or Semgrep.
- **Python lint rules:** Ruff and Bandit. AI Guard covers Python tests, settings and packages.
- **Whether each access rule is right:** a person has to review who may call each route.

Finish with a short summary: what was set up, what was fixed, and what is still open. Never say the project is secure; say what was checked.
