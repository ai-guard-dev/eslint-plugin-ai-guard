# AI Guard for Claude Code (directory edition)

![AI Guard](.claude-plugin/icon.png)

AI Guard adds deterministic checks for AI-written JavaScript and TypeScript to Claude Code. Claude runs the open-source [`eslint-plugin-ai-guard`](https://github.com/ai-guard-dev/eslint-plugin-ai-guard) CLI (MIT) on your changes, fixes what it finds, and reruns until the change verifies.

It catches floating promises, async callbacks passed to array methods, empty catch blocks, hardcoded secrets, SQL built by string concatenation, dynamic `eval`, missing auth middleware, removed or skipped tests, and loosened lint or coverage settings. It also checks npm packages before they are installed: names that do not exist, typosquats and security placeholders.

This edition contains only skills (instructions for Claude). It ships no hooks, no MCP server and no dependencies. **Every command Claude runs goes through your normal Claude Code permission prompt.**

## Skills

| Skill | What it does |
| --- | --- |
| `/eslint-plugin-ai-guard:verify-changes [path] [preset]` | Runs AI Guard's `verify` (or `run` for a path), fixes each finding, reruns until the change verifies, and reports weakened tests and other disclosures. Claude can also use it on its own after editing JS/TS code |
| `/eslint-plugin-ai-guard:check-packages <package...>` | Runs AI Guard's `verify-deps` before a dependency is added: blocks names that do not exist and look-alikes of popular packages |
| `/eslint-plugin-ai-guard:setup [options]` | When you ask for automatic checks, shows what AI Guard's `protect` command would change and, only after you agree, adds AI Guard to your project with hooks and a pre-commit gate |

## Requirements

- Node.js 20 or later
- Git, for checking changes
- Access to the npm registry, where the AI Guard CLI (`eslint-plugin-ai-guard`, pinned to version 1.4.10) is published

You do not need ESLint or an ESLint configuration in your project.

## What it runs and accesses

- **Runs:** the AI Guard CLI, version 1.4.10 from the npm registry (with `@typescript-eslint/parser`, so TypeScript files can be parsed), or the copy already installed in your project. Each run is a command you approve.
- **Reads:** JS/TS files, `package.json` files and agent configuration in your project, and Git history for the change.
- **Network:** the CLI package comes from the npm registry. `check-packages` sends package names to `registry.npmjs.org`. The analysis itself sends nothing and has no telemetry.
- **Writes:** nothing, except files Claude edits to fix findings and, with `setup` after you confirm it, the changes that `protect` lists in its dry run.

## Want checks to run automatically?

Automatic checks after every edit need hooks, which this edition does not include. Run `/eslint-plugin-ai-guard:setup` to add AI Guard to your project, or see the [full plugin](https://github.com/ai-guard-dev/eslint-plugin-ai-guard/tree/main/plugins/ai-guard) (hooks plus an MCP server), which installs from the AI Guard repository's own marketplace.

More: [documentation](https://github.com/ai-guard-dev/eslint-plugin-ai-guard#readme) · [rules](https://github.com/ai-guard-dev/eslint-plugin-ai-guard/tree/main/docs/rules) · [issues](https://github.com/ai-guard-dev/eslint-plugin-ai-guard/issues) · [getaiguard.dev](https://getaiguard.dev/)

## License

MIT. See [LICENSE.md](LICENSE.md).
