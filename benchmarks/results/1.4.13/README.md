# 1.4.13 results: how this run was done

Measured on 25 December 2026 with `eslint-plugin-ai-guard@1.4.13` from npm, on Windows 11 with Node.js 22.14.0. The scripts are described in [benchmarks/README.md](../../README.md). What differs from it:

- **`lint-recommended.json`** covers the same 25 apps, at the same commits, as the 1.4.11 and `after-fixes` runs. 1.4.11 could not check out two of them (`ergrato-dev/bc-expressjs`, `211985lxy/aimarkting`), so leave those out when comparing with it.
- **`fresh-sample/`** is a second corpus: ranks 26 to 50 of the same hash order. The 1.4.12 fixes were made from the 1.4.11 review sample, so that sample cannot measure precision fairly.
- **The labels in `fresh-sample/lint-review-recommended.json` were drafted by Claude (AI)** from the surrounding source. No person has confirmed them yet. One committed third-party API key is redacted from the context.
- **`malicious.json`** reads the newest OpenSSF reports from a git clone, because `gh` was not installed. A first run under heavy network load left 13 packages unchecked; the whole benchmark was repeated on a quiet network and only that run is kept.
- **`integrity-history.json`** has not been reviewed: every `verdict` is still `null`.
- **`agent-workflows.json`** is missing: it needs GitHub code search, so `gh` signed in.
- Some scans ran at the same time, so `durationMs` values are not comparable with other releases.
