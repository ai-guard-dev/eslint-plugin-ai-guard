---
name: check-packages
description: Check npm or PyPI packages with AI Guard before installing them. Catches names that do not exist (hallucinated packages, or Python import names such as cv2), typosquats of popular packages, npm security placeholders, install scripts, yanked Python releases and releases published in the last day. Use before running npm install, pnpm add, yarn add, bun add, npx, pip install, uv add, uvx, poetry add or pipx with a package you have not used in this project, and when asked whether a package is safe.
argument-hint: "<package> [package...]"
---

# Check packages before installing them

Run this before you add a dependency, so a package name you made up or mistyped is never installed.

Arguments: `$ARGUMENTS` (one or more package names, optionally with versions, such as `zod` or `left-pad@1.3.0`; for Python, `requests` or `django==5.1.4`).

## Ask before the first run

The pinned package is downloaded from the public npm registry and run on the user's computer. **Before the first run in a session, tell the user which package and version you will run (`eslint-plugin-ai-guard@1.4.12`, open source, MIT, https://github.com/ai-guard-dev/eslint-plugin-ai-guard) and that it sends the package names to the registry, and ask whether to go ahead.** If they decline, do not run it; say the change was not checked. Skip this question only when the project already has AI Guard installed (`node_modules/.bin/ai-guard` exists), because nothing new is downloaded then.

## Run the check

From the project root, with Bash, after the user agrees (the user's normal permission prompt applies too):

```bash
npx --yes eslint-plugin-ai-guard@1.4.12 verify-deps <package> [package...] --json
```

For Python packages (pip, uv, Poetry, pipx), add `--pypi`:

```bash
npx --yes eslint-plugin-ai-guard@1.4.12 verify-deps --pypi <package> [package...] --json
```

If the project already has AI Guard installed, `npx ai-guard verify-deps <package> --json` is the same. Never run a bare `npx ai-guard` in a project without it: that name is an unrelated npm package.

The check sends package names to `registry.npmjs.org`, or to `pypi.org` with `--pypi`. Do not run it on private package names the user has not agreed to send there. Packages the project installs from a private registry or another Python index are skipped.

## Read the result

The output has `packages[]`, each with `name`, `verdict` and `findings[]` (`check`, `severity`, `message`):

| `verdict` | What to do |
| --- | --- |
| `block` | Do not install it. If it has `similarTo`, or a finding asks "Did you mean …?", suggest that package, or ask the user |
| `warning` | Tell the user each finding (for example install scripts, or a release from the last day) and install only if they agree |
| `ok` | Install it |
| `skipped` | Not checked on purpose (for example a private-registry package); say so |
| `unchecked` | The lookup failed; say the package was not checked |

If the command fails (no network, registry error), say the package was not checked. Do not describe it as safe.

## Checking a whole change

To check every dependency a change adds to `package.json`, `requirements*.txt`, `pyproject.toml` or `Pipfile`:

```bash
npx --yes eslint-plugin-ai-guard@1.4.12 verify-deps --json
```
