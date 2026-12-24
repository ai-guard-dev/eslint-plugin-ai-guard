# Security Policy

## Supported Versions

| Version | Supported |
|---------|-----------|
| 1.x (latest) | ✅ Active support |
| < 1.0 | ❌ No longer supported |

We recommend always using the latest patch release.

---

## Reporting a Security Vulnerability

**Please do not report security vulnerabilities via public GitHub issues.**

To report a vulnerability responsibly:

1. **Private report:** Open a [GitHub Security Advisory](https://github.com/ai-guard-dev/eslint-plugin-ai-guard/security/advisories/new)
   directly on the repository (private by default).

2. **Include in your report:**
   - A clear description of the vulnerability
   - Steps to reproduce (minimal code example if applicable)
   - The affected version(s)
   - Your assessment of severity and impact
   - Any suggested fix (optional but appreciated)

3. **Response time:** We aim to acknowledge reports within 48 hours and provide an
   initial assessment within 5 business days.

4. **Disclosure:** We follow a 90-day responsible disclosure policy. We will coordinate
   with you on timing before any public disclosure.

### How we handle a report

1. A maintainer acknowledges the report and reproduces it.
2. We agree on severity and affected versions with you, in the private advisory.
3. We prepare the fix privately, with a regression test.
4. We release the fix, then publish the advisory (with a CVE where it applies) and a
   changelog entry.
5. We credit you by name in the advisory and changelog, unless you ask to stay anonymous.

Either [maintainer](GOVERNANCE.md) can carry out every step.

---

## What to Expect

AI Guard parses the code it scans without running it, has no telemetry, and sends only
package names and versions to public registries and vulnerability databases, only for
package checks. It does not find every vulnerability, and it is not a sandbox. The full
requirements, threat model and limits are in the
[security assurance case](docs/assurance-case.md).

---

## Verifying a Release

Releases after 1.4.12 are signed. GitHub Actions builds the package file, signs it through
[Sigstore](https://www.sigstore.dev/), and attaches it to the GitHub release. The same file
is published to npm. The signing key is created for that one build and then discarded, so
there is no key to download: the signature is checked against this repository's identity.

With the [GitHub CLI](https://cli.github.com/) installed (replace the version):

```bash
npm pack eslint-plugin-ai-guard@1.4.13
gh attestation verify eslint-plugin-ai-guard-1.4.13.tgz --repo ai-guard-dev/eslint-plugin-ai-guard
```

The signature records the commit and workflow that built the file, which gives releases after
1.4.12 [SLSA](https://slsa.dev/spec/v1.0/levels) v1.0 Build Level 2 (our own assessment, based on
[GitHub's documentation](https://docs.github.com/en/actions/concepts/security/artifact-attestations)).

The signature is also attached to the GitHub release as `<package file>.intoto.jsonl`; pass it with
`--bundle` to use that copy. The command fails if the file was changed or was not built by this repository. Version
1.4.12 and earlier were published without a project signature.

---

## Scope

### In scope

- Vulnerabilities in the ai-guard ESLint plugin rules (false negatives for security rules)
- Vulnerabilities in the CLI (arbitrary code execution, path traversal, etc.)
- Vulnerabilities in the SARIF generation that could cause security information to be
  suppressed or misrepresented in GitHub Code Scanning
- Supply chain issues (malicious dependencies)

### Out of scope

- Vulnerabilities in projects that use ai-guard (report to those projects directly)
- False positives (open a public issue — these are not security vulnerabilities)
- Missing rule coverage for new AI-generated patterns (open a public issue or PR)
- Vulnerabilities in GitHub Actions or GitHub Code Scanning infrastructure
  (report to GitHub Security: https://github.com/security)

---

## Workflow Security Notes

### GitHub Actions

The official ai-guard GitHub Actions workflow requires `security-events: write` to upload
SARIF to GitHub Code Scanning. This permission is scoped to the security events API only
and does not grant write access to repository contents.

We recommend pinning action versions to a specific commit SHA in production workflows
to prevent supply chain attacks:

```yaml
# Instead of a tag, which can be moved:
- uses: github/codeql-action/upload-sarif@v4

# Pin the full commit SHA of the release you reviewed:
- uses: github/codeql-action/upload-sarif@<full-commit-sha> # v4
```

### AI-Generated Code Risks

ai-guard itself is designed to detect security issues in AI-generated code. However,
the tool cannot guarantee that it catches all AI-generated vulnerabilities. The rules
focus on the most consistently observed patterns from major AI coding assistants.

If you discover a new AI-generated security pattern that ai-guard misses, please
open a public issue with a code example — these are treated as feature requests, not
security vulnerabilities.

---

## Security-Relevant Rules

The following ai-guard rules are specifically designed to catch security vulnerabilities
in AI-generated code:

| Rule | Risk Caught |
|------|------------|
| `no-hardcoded-secret` | Credential exposure — API keys, tokens, passwords |
| `no-eval-dynamic` | Remote code execution via `eval()` or `new Function()` |
| `no-sql-string-concat` | SQL injection via string concatenation |
| `no-unsafe-deserialize` | Unsafe deserialization of untrusted input |
| `require-auth-middleware` | Missing authentication on API routes |
| `require-authz-check` | Missing authorization / ownership verification |

These rules have a `security-severity` field in SARIF output that GitHub uses to
classify findings in Code Scanning.
