# AI Guard for Claude Code (directory edition)

![AI Guard](icon.png)

AI Guard adds deterministic checks for AI-written JavaScript and TypeScript to Claude Code. Claude runs the open-source [`eslint-plugin-ai-guard`](https://github.com/ai-guard-dev/eslint-plugin-ai-guard) CLI (MIT) on your changes, fixes what it finds, and reruns until the change verifies.

It catches floating promises, async callbacks passed to array methods, empty catch blocks, hardcoded secrets, SQL built by string concatenation, dynamic `eval`, missing auth middleware, removed or skipped tests, and loosened lint or coverage settings. It also checks npm packages before they are installed: names that do not exist, typosquats and security placeholders.

This edition contains only skills (instructions for Claude). It ships no hooks, no MCP server and no dependencies. Claude runs AI Guard with Bash, so **every command goes through your normal Claude Code permission prompt.**

## Skills

| Skill | What it does |
| --- | --- |
| `/ai-guard:verify-changes [path] [preset]` | Runs `ai-guard verify` (or `run` for a path), fixes each finding, reruns until the change verifies, and reports weakened tests and other disclosures. Claude can also use it on its own after editing JS/TS code |
| `/ai-guard:check-packages <package...>` | Runs `ai-guard verify-deps` before a dependency is added: blocks names that do not exist and look-alikes of popular packages |
| `/ai-guard:setup [options]` | When you ask for automatic checks, shows `ai-guard protect --dry-run` and, only after you agree, installs AI Guard in your project with hooks and a pre-commit gate |

## Requirements

- Node.js 20 or later, with `npx` on your `PATH`
- Git, for checking changes
- Network access to the npm registry the first time `npx` fetches `eslint-plugin-ai-guard@1.4.8`

You do not need ESLint or an ESLint configuration in your project.

## What it runs and accesses

- **Runs:** `npx` with the pinned package `eslint-plugin-ai-guard@1.4.8` (and `@typescript-eslint/parser`, so TypeScript files can be parsed), or the copy already installed in your project. Each run is a Bash command you approve.
- **Reads:** JS/TS files, `package.json` files and agent configuration in your project, and Git history for the change.
- **Network:** `npx` downloads the package from the npm registry. `check-packages` sends package names to `registry.npmjs.org`. The analysis itself sends nothing and has no telemetry.
- **Writes:** nothing, except files Claude edits to fix findings and, with `/ai-guard:setup` after you confirm it, the setup that `protect` lists in its dry run.

## Want checks to run automatically?

Automatic checks after every edit need hooks, which this edition does not include. Either run `/ai-guard:setup`, which adds AI Guard to your project, or install the full plugin (hooks plus an MCP server) from the AI Guard marketplace:

```bash
claude plugin marketplace add ai-guard-dev/eslint-plugin-ai-guard
claude plugin install ai-guard@ai-guard-plugins
```

More: [documentation](https://github.com/ai-guard-dev/eslint-plugin-ai-guard#readme) · [rules](https://github.com/ai-guard-dev/eslint-plugin-ai-guard/tree/main/docs/rules) · [issues](https://github.com/ai-guard-dev/eslint-plugin-ai-guard/issues) · [getaiguard.dev](https://getaiguard.dev/)

## License

MIT. See [LICENSE.md](LICENSE.md).
