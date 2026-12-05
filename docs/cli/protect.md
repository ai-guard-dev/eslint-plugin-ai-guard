# protect

One command that sets up everything AI Guard does for a project.

```bash
npx eslint-plugin-ai-guard protect             # install, agent hooks, pre-commit gate, agent-config check
npx eslint-plugin-ai-guard protect --dry-run   # show what would change
npx eslint-plugin-ai-guard protect --json      # machine-readable result, for agents
```

Use the package name (`eslint-plugin-ai-guard`) here: AI Guard is not installed yet, and a bare `npx ai-guard` would fetch an unrelated npm package called `ai-guard`. After `protect` has installed it, `npx ai-guard <command>` runs the project's copy.

It runs four steps, each using the command that owns it:

| Step | What it does | Same as |
|---|---|---|
| **Install** | Adds `eslint-plugin-ai-guard` as a devDependency with the project's package manager (npm, pnpm, Yarn or Bun). In a TypeScript project (`tsconfig.json`) it also adds `@typescript-eslint/parser`, without which the pre-commit gate cannot check `.ts` files. | `npm install --save-dev eslint-plugin-ai-guard` |
| **Agent hooks** | Every edit is checked and findings go back to the agent; the agent cannot finish with weakened tests or checks; commands that skip Git hooks need confirmation. | [`init-hooks`](../integrations/agents.md) |
| **Pre-commit gate** | Every commit runs `ai-guard verify --staged`, using husky, lefthook or simple-git-hooks when the project has one. | [`init-git-hook`](../integrations/git-hook.md) |
| **Agent config** | Read-only scan of `CLAUDE.md`, `AGENTS.md`, `.cursorrules`, skills and MCP config. | [`scan-agent-config`](scan-agent-config.md) |

Existing configuration is kept, and running `protect` again changes nothing.

## Which agents

Without `--agent`, `protect` configures the agents the project shows signs of using:

| Agent | Detected from |
|---|---|
| Claude Code | `.claude/`, `CLAUDE.md` |
| Codex | `.codex/`, `AGENTS.md` |
| Cursor | `.cursor/`, `.cursorrules` |

When none is found it sets up Claude Code. Choose explicitly with `--agent cursor,codex` or `--agent all`.

## Options

| Option | Description |
|---|---|
| `--agent <list>` | `claude`, `codex`, `cursor`, or `all` (default: detected) |
| `--manager <name>` | Git hook manager: `husky`, `lefthook`, `simple-git-hooks`, `pre-commit`, `git` (default: detected) |
| `--check-installs` | Also check npm and PyPI packages before agents install them (uses the npm registry and PyPI) |
| `--no-install` | Do not install anything |
| `--no-agent-hooks` | Skip the agent hooks |
| `--no-git-hook` | Skip the pre-commit gate |
| `--dry-run` | Show what would change without writing files or installing |
| `--json` | Print the result as JSON |

**Exit codes:** `0` set up (agent-config findings are reported but do not fail setup), `1` a step failed, such as the install, `2` invalid options.

## Notes

- With no hook manager, the pre-commit gate goes in `.git/hooks`, which is local to your clone. Add husky or lefthook to share it with your team, then run `protect` again.
- With the [pre-commit framework](https://pre-commit.com), `protect` prints the snippet to add to `.pre-commit-config.yaml`.
- Codex runs new project hooks only after you trust them: start Codex and run `/hooks`.
