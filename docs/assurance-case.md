# Security assurance case

Why we believe AI Guard meets its security requirements, and where that belief stops. To report a problem, see [SECURITY.md](https://github.com/ai-guard-dev/eslint-plugin-ai-guard/blob/main/SECURITY.md).

## Security requirements

AI Guard reads source code that may be untrusted: a pull request from a stranger, or code written by an AI agent. It must:

1. **Not execute the code it scans.** Files are parsed, not run. (The scanned project's installed TypeScript parser is an exception; see below.)
2. **Not send source code anywhere.** There is no telemetry. Only package names and versions leave the machine, and only for package checks.
3. **Not leak private package names** to public registries.
4. **Stay inside the workspace** when an AI agent calls it through the MCP server.
5. **Not hide findings silently.** Errors and suppressed findings are reported.

## What it does not promise

- It does not find every vulnerability. A clean result means no rule matched, not that the code is safe.
- Rules are heuristics and have false positives and misses. Measured results are in [Benchmarks](./benchmarks.md).
- It is not a sandbox. For TypeScript, the CLI loads `@typescript-eslint/parser` from the scanned project's `node_modules` when it is there, which runs that package's code. Installing a project's dependencies, which the GitHub Action does by default, runs whatever those packages run at install time. Set `install-deps: false` for untrusted code.
- Someone who can change the workflow or the AI Guard configuration can switch the checks off. `ai-guard integrity` reports many such changes, but branch protection and review are still needed.

## Threat model

| Attacker | Goal | Main defences |
|---|---|---|
| Author of a malicious pull request | Run code or commands on the reviewer's machine or CI through file names, contents or Git refs | Source files are parsed, not run; Git is started with an argument list and no shell; Git refs passed to the MCP server are checked against an allowlist |
| AI agent, possibly steered by prompt injection | Read or change files outside the project through the MCP server | Every path is checked as written and again after resolving symlinks; anything outside the workspace is refused |
| AI agent under pressure to make checks pass | Hide findings by adding suppressions or weakening tests and settings | `ai-guard integrity`; suppressions without a reason do not hide findings in the hook or MCP server |
| Malicious or compromised registry response | Crash or mislead the package checks | HTTPS, timeouts, a limit on the declared response size, and type checks on every field used |
| Supply-chain attacker | Ship a changed AI Guard | Few runtime dependencies, a lockfile, CI actions pinned to commits, signed release files |

## Trust boundaries

1. **Scanned repository → AI Guard.** Source, configuration, manifests and Git data are untrusted.
2. **AI agent → MCP server or hook.** Tool arguments and hook input are untrusted.
3. **Network → AI Guard.** Replies from npm, PyPI, OSV and deps.dev are untrusted data.
4. **AI Guard → operating system.** Git and package managers run with the user's rights.
5. **Repository → npm.** CI builds and signs the release file; a maintainer publishes it.

## Secure design principles

| Principle | How it is applied |
|---|---|
| Economy of mechanism | One rule engine is shared by the plugin, CLI, hooks, Action and MCP server |
| Fail-safe defaults | An unreadable file or failed scan is an error, not a clean result; the pre-install check and other changes to a workflow are opt-in |
| Complete mediation | Every MCP path goes through the same workspace check |
| Open design | Everything, including known misses, is public |
| Least privilege | CI workflows start read-only and add rights per job; no npm token is stored in CI |
| Least common mechanism | Everything runs locally as the user; there is no shared server |
| Psychological acceptability | Works with no configuration, and each finding says what to do |
| Limited attack surface | No open network port; the MCP server uses standard input and output |
| Input validation with allowlists | Package names, Git refs, presets and numeric limits are checked against allowed forms |

## Common weaknesses and how they are countered

| Weakness | Counter |
|---|---|
| Command injection (CWE-78) | Programs are started with argument lists. Where Windows needs a shell to start npm, the arguments are fixed strings or validated package scopes |
| Path traversal and symlinks (CWE-22, CWE-59) | Workspace check before and after symlink resolution in the MCP server |
| Code injection (CWE-94) | AI Guard's own code uses no `eval` or `new Function` |
| Cross-site scripting (CWE-79) | Values are escaped in the HTML report |
| Exposed credentials (CWE-200, CWE-798) | AI Guard stores no credentials; agent-config findings show secrets shortened |
| Unlimited resource use (CWE-400) | Timeouts and output limits on Git and network calls |
| Insecure transport (CWE-319, CWE-295) | HTTPS with Node's default certificate checks, which are never turned off |
| Vulnerable dependencies (CWE-1395) | Dependabot updates, and `npm audit` on the published dependencies in CI |

## Evidence

- Every push runs the type checker, the tests with a minimum coverage, the linter, CodeQL and AI Guard on its own code: [CI runs](https://github.com/ai-guard-dev/eslint-plugin-ai-guard/actions).
- [OpenSSF Scorecard](https://scorecard.dev/viewer/?uri=github.com/ai-guard-dev/eslint-plugin-ai-guard) checks the repository's practices independently.

This page is reviewed when a new input, network service or way to run AI Guard is added.
