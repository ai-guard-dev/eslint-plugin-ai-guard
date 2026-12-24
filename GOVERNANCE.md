# Governance

How AI Guard makes decisions, who has which role, and how the project carries on if a maintainer is unavailable.

## Roles

| Role | Who | Responsibilities |
|---|---|---|
| Lead maintainer | [@YashJadhav21](https://github.com/YashJadhav21) | Sets direction and the [roadmap](ROADMAP.md), makes the final call when maintainers disagree, publishes releases, answers security reports |
| Maintainer | [@Vaish16-code](https://github.com/Vaish16-code) | Reviews and merges changes, triages issues, publishes releases and answers security reports, also in the lead maintainer's absence |
| Contributor | Anyone who opens an issue or pull request | Follows [CONTRIBUTING.md](CONTRIBUTING.md) and the [code of conduct](CODE_OF_CONDUCT.md) |

## How decisions are made

- **Ordinary changes** (fixes, documentation, tests): one maintainer can merge once the checks pass.
- **Changes users will notice** (new rules, preset or severity changes, breaking changes): discussed in a public issue or pull request first. Maintainers aim for agreement.
- **Disagreement**: the lead maintainer decides and writes the reason in the issue or pull request.
- **Security reports**: handled privately as described in [SECURITY.md](SECURITY.md), then published.

## Becoming a maintainer

A contributor with several merged, good-quality changes can be invited by the existing maintainers. This page is updated whenever a role changes. Maintainers may step down at any time.

## Continuity

Both maintainers have administrator access to the GitHub repository and publishing rights for the [npm package](https://www.npmjs.com/package/eslint-plugin-ai-guard). Either one can, alone and within a week of losing the other:

- create and close issues, and accept changes;
- cut a release by following [the release steps](CONTRIBUTING.md#release-flow);
- answer private vulnerability reports.

Releases are signed by GitHub Actions with short-lived keys, so there is no signing key that could be lost with a person. The code is MIT-licensed, so anyone can also continue it as a fork.
