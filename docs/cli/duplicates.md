# duplicates

Reports code a change copied from elsewhere in the repository, including copies with renamed variables and changed literals. It runs as part of [`verify`](verify.md) (and so the agent Stop hook and the pre-commit gate), where duplicates are disclosed but never block.

```bash
ai-guard duplicates                  # uncommitted changes vs HEAD
ai-guard duplicates --base main      # a branch vs its merge-base with main (pull requests)
ai-guard duplicates --staged         # what is about to be committed
ai-guard duplicates --all            # every clone in the repository (an audit)
ai-guard duplicates --json
ai-guard duplicates --sarif --sarif-output duplicates.sarif
```

| Option | Description |
|---|---|
| `--base <ref>` | Compare against the merge-base with this branch |
| `--staged` | Check only the staged content |
| `--all` | Report every clone in the repository, not only the change's |
| `--include-tests` | Also check test files, fixtures, stories and mocks |
| `--min-tokens <n>` | Minimum clone size in normalized tokens (default 50) |
| `--min-lines <n>` | Minimum clone size in lines of code (default 6) |
| `--json` | Output the report as JSON |
| `--sarif`, `--sarif-output <file>` | SARIF 2.1.0, `automationDetails.id: "ai-guard-duplicates"` (its own Code Scanning slot) |
| `--fail-on <level>` | `none` (default: report only) or `warning` (exit 1 when a duplicate is found) |

Exit codes: `0` no duplicates (or `--fail-on none`), `1` duplicates with `--fail-on warning`, `2` the analysis could not run.

## new-duplicate

> `src/billing/invoices.ts:40-58` — Function `summarizeInvoices` duplicates `src/billing/orders.ts:12-30` (summarize) (146 tokens, same structure; names and literals may differ).

Code that exists twice must be fixed twice, and the second fix is the one that gets forgotten. AI coding assistants copy and adapt existing code instead of reusing it far more often than people do: GitClear measured copy/pasted lines rising to 15.7% of changed code in 2026 while moved (refactored) code fell to 3.8%.

**Fix:** reuse the existing function, or extract a shared helper and call it from both places.

## How it works

1. **Tokens, not text.** Files are tokenized with real parsers (espree for JavaScript, typescript-estree for TypeScript and TSX). Comments and formatting disappear; identifiers become one token and literals another, so a copy with renamed variables or changed strings still matches. Imports, re-exports and type declarations are left out: they are legitimately repeated.
2. **Fingerprints.** Every 25-token window is hashed, and in each run of 20 consecutive hashes the smallest is kept (winnowing, the algorithm behind Stanford's MOSS). This guarantees that any two places sharing a run of 44 or more identical tokens share a fingerprint, so no clone above the 50-token minimum is missed by the sampling.
3. **Confirmed, maximal matches.** A shared fingerprint is checked token by token (hash collisions cannot produce a finding) and extended in both directions to the longest identical region. Within one file, two copies may not overlap.
4. **Only what the change added.** A region is reported when most of its lines were added by the change, against a copy anywhere in the repository. Editing one line inside code that was already duplicated is not a new duplicate. When both copies are new, the pair is reported once, at the later location.

### What is not reported

| Pattern | Why |
|---|---|
| Clones under 50 tokens or 6 lines of code (on either side) | Too small to be worth a helper |
| Fewer than 8 keywords and operators | Configuration and object-literal builders, not logic |
| Lists of values (`new Set(['a', 'b', ...])`, `{ a: 'x', b: 'y' }`) | Data |
| Regions mostly inside multi-line strings or templates | Text, not code: two functions returning different prompts look alike once literals are normalized |
| Fragments shared by 5 or more files that the change did not touch | Framework idioms (an ESLint rule's `meta` block, a command's option chain). A whole function copied whole is always reported. Code pasted into several new files never counts as an idiom. |
| Test files, fixtures, stories, mocks | Repeated setup is normal there; `--include-tests` includes them |
| `dist/`, `build/`, `node_modules/`, generated and minified files, `.d.ts` | Not source |

### Validation

`node scripts/validate-clones.mjs` builds a temporary repository from this project's `src/` and `cli/`, then adds copies of 40 real functions in four variants (exact, renamed identifiers, reformatted with comments, changed literals), copies interrupted every line, and 30 real functions from another code base (espree). Current result: 38 to 39 of 40 copies found in every variant (the sample shifts as the code base changes), no interrupted copy reported, no unrelated function reported. Every miss so far is a deliberate exclusion: functions that are mostly template text (an HTML or Markdown generator) or almost entirely one object literal, which the text and minimum-logic filters exclude.

## Performance

The first run tokenizes every candidate file (about 4 s for 140 files); results are cached per file by modification time and size in the system temp directory, so later runs only re-read changed files (under 1 s for the same repository). In `verify`, duplicate detection is skipped in repositories with more than 1,000 candidate files; `ai-guard duplicates` has no such limit (up to 20,000 files).
