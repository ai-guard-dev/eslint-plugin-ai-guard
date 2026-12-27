---
title: Claude Code Integration
description: Configure AI Guard hooks in Claude Code — edit feedback, a final check-integrity gate, and a Git-hook bypass guard
---

# Claude Code Integration

AI Guard integrates with [Claude Code](https://code.claude.com/docs/en/hooks) through hooks:

| Event | What AI Guard does |
|---|---|
| **PostToolUse** (`Edit\|MultiEdit\|Write`) | Lints the edited JS/TS file and checks that file for newly weakened checks. Findings are sent back to Claude. |
| **SessionStart** | Records the working tree as the session's [check-integrity](../integrity.md) base. |
| **Stop** | Before Claude finishes, runs check integrity on everything changed since the session started, then [verifies](../cli/verify.md) the lint findings and agent-config issues the session introduced. Each blocks stopping **once**. |
| **PreToolUse** (`Bash`, `PowerShell`) | Asks for confirmation before commands that skip Git hooks (`git commit --no-verify`, `HUSKY=0 git …`). With `--check-installs`, also checks the npm packages an install command would fetch. |

## Quick Setup

Ask Claude to do it:

> Set up AI Guard in this project. Run `npx eslint-plugin-ai-guard protect --dry-run`, show me what it would change, and run it without `--dry-run` once I agree.

[`protect`](../cli/protect.md) installs the package, adds the hooks and a pre-commit gate, and tests that the hook answers. To add only the hooks:

```bash
npm install --save-dev eslint-plugin-ai-guard
npx ai-guard init-hooks --agent claude
```

## As a Claude Code plugin

The plugin adds the MCP tools and the `/ai-guard:verify-changes` skill, and works in projects without AI Guard installed. Use the plugin or the project hooks above, not both.

```bash
claude plugin marketplace add ai-guard-dev/eslint-plugin-ai-guard
claude plugin install ai-guard@ai-guard-plugins
```

## How feedback reaches Claude

Claude Code only shows a hook's output to Claude when the hook uses the documented protocol. Plain text written to stdout by a hook that exits 0 goes to the debug log, and Claude never sees it. **AI Guard 1.4.2 and earlier printed findings this way, so they did not reach Claude.** Since 1.4.3 the hook always exits 0 and prints one JSON object:

**PostToolUse** — findings in the edited file:

```json
{
  "decision": "block",
  "reason": "AI Guard found 1 issue in the edited file:\n- src/api.ts:42:7 [ai-guard/no-empty-catch] Empty catch block …\n  Fix: Add error handling in the catch block, or at minimum log the error.",
  "hookSpecificOutput": {
    "hookEventName": "PostToolUse",
    "additionalContext": "AI Guard advisory (needs judgment, does not block): …"
  }
}
```

The edit has already happened when PostToolUse runs, so `"decision": "block"` does not undo it. It places the `reason` next to the tool result so Claude fixes the code in its next step. Lint findings and high-confidence weakenings use `reason`. Advisory signals use `additionalContext` only and are shown once per session.

**Stop** — the final gate:

```json
{
  "decision": "block",
  "reason": "AI Guard, before finishing: your changes weaken checks the project relies on (compared with the working tree at session start).\n- src/cart.test.ts:14 [integrity-test-skipped] Skipped the existing test \"cart > applies the discount\"; it no longer runs.\n  Fix: Remove `.skip`/`x` and fix the code or the test …"
}
```

The Stop hook also runs the checks from [`ai-guard verify`](../cli/verify.md) that check integrity does not cover: lint findings on lines the session added or edited (for example placeholder code or a canned return under a test runner), and issues in agent-config files such as `CLAUDE.md` and `.mcp.json`. These block once per finding, in the same `decision: "block"` form. Files you changed before the session started, and problems that were already in the code, are not attributed to Claude. Weakened tests are reported only by check integrity, never twice.

To avoid trapping Claude in a loop:

- Each unique set of high-confidence findings blocks **once per session**. If the same findings are still present at the next Stop, AI Guard lets Claude stop and shows the user a `systemMessage` instead. A new finding blocks again.
- Without a `session_id`, AI Guard never blocks when `stop_hook_active` is true.
- Advisory findings never block. They are shown to the user once as a `systemMessage`.
- Claude Code also caps consecutive Stop-hook continuations (8 by default).

If the analysis cannot run (for example, the recorded base no longer exists), the user sees a `systemMessage` saying so. AI Guard never reports a clean result it did not compute. Outside a Git repository, only lint feedback is given.

**PreToolUse (Bash, PowerShell)**:

```json
{
  "hookSpecificOutput": {
    "hookEventName": "PreToolUse",
    "permissionDecision": "ask",
    "permissionDecisionReason": "AI Guard: this command bypasses Git hooks (`--no-verify` skips Git hooks). Run the hooks and fix what they report instead."
  }
}
```

## Session base

At **SessionStart**, AI Guard snapshots the working tree (tracked and untracked files, honouring `.gitignore`) as a Git tree object. It writes through a temporary index file, so your index, stash and files are not modified. Changes you made before the session are therefore not attributed to Claude. If the SessionStart hook is not registered, the first hook event records `HEAD` instead.

Session state (base, finding sets that already blocked, advisories already shown) is stored under `<os tmpdir>/ai-guard/claude-sessions/`, keyed by a hash of the session ID and repository. Set `AI_GUARD_STATE_DIR` to change the location.

Use `--base <ref>` on the hook command to compare with a branch instead (for example `node_modules/.bin/ai-guard-hook --base main`).

## Accepting an intended weakening

If a weakening is intended (for example, a test is quarantined while an upstream bug is fixed), the user accepts it explicitly:

```bash
npx ai-guard integrity --accept <fingerprint>   # the #… value shown in the finding
```

A bare `--accept` accepts nothing; `--accept all` must be spelled out. When Claude tries to run `--accept` itself, the PreToolUse guard asks you first, and acceptances Claude writes into the baseline file with an edit tool block the Stop gate. This writes the finding's fingerprint to `.ai-guard-baseline.json`. Accepted findings no longer block, and the acceptance is visible in review. `--accept` is refused in CI.

## What gets checked on each edit

The `agent` preset (high-precision lint rules):

| Rule | Category | Confidence |
|------|----------|------------|
| `no-hardcoded-secret` | Security | High |
| `no-eval-dynamic` | Security | High |
| `no-empty-catch` | Reliability | High |
| `no-sql-string-concat` | Security | Medium |
| `no-floating-promise` | Async | High |
| `no-client-exposed-secret` | Security | High |
| `no-invisible-unicode` | Security | High |
| `no-undeclared-import` | Security | High |

Inline directives use the `require-reason` policy in the hook. `// eslint-disable-next-line ai-guard/no-empty-catch -- <reason>` hides a finding, but a directive without a reason does not, and Claude is told why.

The per-edit integrity check covers the edited file: new suppressions, skipped or focused tests, removed tests (advisory per file, because moves to other files can only be judged at Stop), and downgraded settings when the edited file is a config file (`tsconfig.json`, ESLint/Jest/Vitest config, `package.json`, a workflow, a husky hook).

## Package check before install

Off by default, because it uses the network. Turn it on with `npx ai-guard init-hooks --agent claude --check-installs` (it also updates an existing setup), with the plugin option **Check packages before install**, or with `AI_GUARD_CHECK_INSTALLS=1`.

Before Claude runs `npm install`, `pnpm add`, `yarn add`, `bun add`, `npx`, `pnpm dlx`, `npm create` and similar commands (Bash or PowerShell), AI Guard looks up each package on the npm registry. Python installs (`pip install`, `python -m pip install`, `uv add`, `uv pip install`, `uvx`, `pipx`, `poetry add`, `pdm add`, `pipenv install`, `rye add`) are looked up on PyPI, unless the project or the command uses another index:

| Result | What happens |
|---|---|
| The package or version doesn't exist, or npm replaced it with a security placeholder | **Denied.** Claude sees why ("does not exist on npm … Did you mean `express`?", or "`cv2` does not exist on PyPI … Install `opencv-python` instead") and fixes the name. Nothing is installed. |
| A look-alike of a popular package, or an install script, on a new or rarely used package | **You are asked** to confirm, and Claude is told why. |
| The version was published in the last 24 hours (`AI_GUARD_FRESH_HOURS`), and the package manager has no release cooldown that covers it | **You are asked**, with the setting that turns a cooldown on. If you decline, Claude installs the previous version or waits. |
| A single warning (deprecated, new, rarely used, a yanked Python release, a Python import name such as `jwt` instead of `pyjwt`) | The command runs; Claude gets a note. |
| Clean, private-registry packages, `npx` for a locally installed tool, no network | Nothing; the command runs. |

The checks are the same as [`verify-deps`](../cli/verify-deps.md). The hook gives up after 10 seconds and lets the command run.

## Commands

### `ai-guard init-hooks --agent claude`

```bash
npx ai-guard init-hooks --agent claude                  # all hooks
npx ai-guard init-hooks --agent claude --dry-run        # preview
npx ai-guard init-hooks --agent claude --local          # .claude/settings.local.json
npx ai-guard init-hooks --agent claude --no-stop-hook   # skip SessionStart + Stop (and the introduced-issues check)
npx ai-guard init-hooks --agent claude --no-bash-guard  # skip the PreToolUse command guard
npx ai-guard init-hooks --agent claude --check-installs # check packages before installs (uses the npm registry)
```

- Preserves existing settings and hooks, and is idempotent.
- An existing AI Guard hook under any matcher (including the legacy `Edit|Write` matcher) is kept. Running `init-hooks` or `protect` again on an older setup adds the missing events, and makes a command guard written by 1.4.14 or earlier cover the PowerShell tool as well.

**Generated configuration:**

The hooks run a small entry point that loads the engine only when there is something to check, and they work from any folder Claude is in. Setups written by earlier versions use `node_modules/.bin/ai-guard-hook` or `ai-guard claude-hook`, which keep working. Cursor and Codex: see [Agent hooks](agents.md).

```json
{
  "hooks": {
    "PostToolUse": [
      { "matcher": "Edit|MultiEdit|Write", "hooks": [{ "type": "command", "command": "node \"${CLAUDE_PROJECT_DIR}/node_modules/eslint-plugin-ai-guard/dist/cli/hook.js\" --agent claude" }] }
    ],
    "SessionStart": [
      { "hooks": [{ "type": "command", "command": "node \"${CLAUDE_PROJECT_DIR}/node_modules/eslint-plugin-ai-guard/dist/cli/hook.js\" --agent claude" }] }
    ],
    "Stop": [
      { "hooks": [{ "type": "command", "command": "node \"${CLAUDE_PROJECT_DIR}/node_modules/eslint-plugin-ai-guard/dist/cli/hook.js\" --agent claude" }] }
    ],
    "PreToolUse": [
      { "matcher": "Bash|PowerShell", "hooks": [{ "type": "command", "command": "node \"${CLAUDE_PROJECT_DIR}/node_modules/eslint-plugin-ai-guard/dist/cli/hook.js\" --agent claude" }] }
    ]
  }
}
```

### `ai-guard claude-hook`

> Internal command — invoked by Claude Code with the hook JSON on stdin.

| Option | Description |
|---|---|
| `--base <ref>` | Compare check integrity with `merge-base(HEAD, ref)` instead of the session start |
| `--bash-guard <ask\|deny\|off>` | Behaviour for commands that skip Git hooks (default `ask`) |
| `--file <path>` | Debug: lint one file and print findings as text |

- Always exits 0. Invalid or empty input and unsupported events produce no output.
- Debug logging goes to stderr with `AI_GUARD_DEBUG=1`.

## Verification status

The JSON output for every event is covered by automated protocol tests, including the built CLI over stdin/stdout. Behaviour inside a live Claude Code session (how the transcript displays `reason`, `additionalContext` and `systemMessage`, and the continuation cap) follows the [hooks reference](https://code.claude.com/docs/en/hooks) but is not exercised by the test suite. Verify it manually after upgrading:

1. Run `npx ai-guard init-hooks --agent claude`, start a session, and ask Claude to add an empty `catch {}`. Claude should receive the finding and fix it.
2. Ask Claude to make a failing test pass by adding `.skip`. When it tries to finish, the Stop hook should block once with the skip finding.
3. Ask Claude to commit with `--no-verify`. You should be asked to confirm.

## Removing the Hooks

`npx ai-guard protect --remove --agent claude` removes the AI Guard entries from `.claude/settings.json` and keeps your other hooks. Without `--agent` it removes the pre-commit gate too. To switch off one check instead, see [Turning a check off](../integrity.md#turning-a-check-off).

## Troubleshooting

### Hook not running

1. Verify the binary exists: `ls node_modules/.bin/ai-guard`
2. Check the settings file: `cat .claude/settings.json`
3. Run the hook manually: `echo '{"hook_event_name":"Stop","session_id":"t","cwd":"'"$PWD"'"}' | npx ai-guard claude-hook`
4. Enable debug logging: `AI_GUARD_DEBUG=1`

### Performance

See [Speed](agents.md#speed). The Stop check reads only the files changed since the session base, so its cost grows with the size of the change, not the repository.
