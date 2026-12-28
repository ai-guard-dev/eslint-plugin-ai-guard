---
title: How to stop an AI agent from skipping or deleting tests
description: Block Claude Code, Codex or Cursor when it skips, deletes or weakens a test instead of fixing the code. Free, local, one command.
---

# How do I stop an AI agent from skipping or deleting tests?

Compare the agent's change with the version it started from, and stop it from finishing when an existing test was skipped or removed. AI Guard does this for Claude Code, Codex and Cursor. Set it up with one command:

```bash
npx eslint-plugin-ai-guard protect            # add --dry-run to preview
```

It is free, runs on your machine and calls no AI model. It covers Jest, Vitest, Mocha, Playwright, pytest and unittest.

## Example

The discount in a shop is broken, so a test fails. The agent adds one word:

```diff
- it('applies the discount', () => {
+ it.skip('applies the discount', () => {
```

The test run is green, and the discount is still broken. AI Guard reports what changed:

```text
$ npx ai-guard integrity
  1 high-confidence, 0 advisory finding(s)
  HIGH      src/cart.test.js:4  integrity-test-skipped
            Skipped the existing test "applies the discount"; it no longer runs.
```

With the Claude Code hook on, the agent is told this when it tries to finish and is sent back to fix the code. Once the test runs again and the code is fixed, nothing is reported.

## What is blocked and what is only reported

| Change | Result |
|---|---|
| An existing test gets `.skip`, `xit`, `xtest`, `.fixme` or `@pytest.mark.skip` | Blocked |
| `.only` is added, so other tests in the file stop running | Blocked |
| Tests are deleted and the change runs fewer tests | Blocked |
| A coverage threshold is lowered, or a CI test step is removed | Blocked |
| Assertions are removed or loosened inside a test that still runs | Reported, not blocked |

"Blocked" applies to `integrity --enforce` and the agent hooks. A plain `npx ai-guard integrity` only reports. The default pre-commit check blocks `.only`, and reports skipped or deleted tests without blocking them. Moved and renamed tests are matched and not reported.

## Where to run it

| Where | Command |
|---|---|
| Agent hooks and pre-commit | `npx eslint-plugin-ai-guard protect` |
| Terminal | `npx ai-guard integrity --enforce` |
| A whole branch, or CI | `npx ai-guard integrity --base main --enforce`, or the [GitHub Action](../github-actions.md) with `integrity: enforce` |

CI needs the full Git history (`fetch-depth: 0` in `actions/checkout`).

## Is a rule in CLAUDE.md enough?

A written rule asks the agent not to skip tests. It does not check whether it did. Keep the rule, and add a check that reads the actual change.

## What if the skip is intended?

Accept that one finding with `npx ai-guard integrity --accept <fingerprint>`. The acceptance is saved in a file that reviewers see in the pull request.

## What it does not catch

- The agent hook stops the agent once for each set of findings. If the agent finishes anyway, `integrity --enforce` in CI is the next hard stop, so use it too.
- It cannot judge whether a rewritten assertion is as strong as the old one, so those changes are only reported.
- Tests behind a custom wrapper, such as `const myTest = test.extend(...)`, are not recognized.
- It does not tell you whether the code is right. Your tests do that. AI Guard checks that they still run.

In a test on 12 real repositories, it caught 69 of 70 planted test weakenings ([method and data](../evidence.md)).

See also: [every check and its limits](../integrity.md) · [Claude Code hooks](../integrations/claude-code.md)
