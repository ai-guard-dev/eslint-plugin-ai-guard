# Rules Reference

All 27 rules provided by `eslint-plugin-ai-guard`, organized by category.

---

## 🟠 Reliability

| Rule | Recommended | Strict | Description |
|---|---|---|---|
| [no-empty-catch](no-empty-catch.md) | `error` | `error` | Empty catch blocks silently discard errors; a TODO-only comment is not an explanation (no automatic fix, by design) |
| [no-broad-exception](no-broad-exception.md) | `warn` | `error` | `catch (e: any)` loses all type information |
| [no-catch-log-rethrow](no-catch-log-rethrow.md) | `off` | `error` | Log-then-rethrow adds noise, no recovery |
| [no-catch-without-use](no-catch-without-use.md) | `off` | `error` | Catch parameter declared but never used |
| [no-silent-fallback](no-silent-fallback.md) | `warn` | `error` | Hardcoded fallbacks for secret env vars; `catch { return [] }` around awaited I/O |
| [no-unvalidated-cast](no-unvalidated-cast.md) | `off` | `error` | `res.json()`, `JSON.parse` or `req.body` cast to a type without validation |

## 🟡 Async Stability

| Rule | Recommended | Strict | Description |
|---|---|---|---|
| [no-floating-promise](no-floating-promise.md) | `error` | `error` | Async call without `await` or `.catch()` (no automatic fix, by design; editor suggestions) |
| [no-async-array-callback](no-async-array-callback.md) | `warn` | `error` | `array.map(async ...)` returns `Promise[]`, not values |
| [no-await-in-loop](no-await-in-loop.md) | `warn` | `error` | Independent sequential `await` in loops — intent-aware; `Promise.all` offered as an editor suggestion |
| [no-async-without-await](no-async-without-await.md) | `warn` | `error` | `async` function that never uses `await` (safe autofix for simple bodies) |
| [no-redundant-await](no-redundant-await.md) | `off` | `error` | `return await` outside try/catch is redundant |

## 🔴 Security

| Rule | Recommended | Security | Strict | Description |
|---|---|---|---|---|
| [no-hardcoded-secret](no-hardcoded-secret.md) | `error` | `error` | `error` | API keys / passwords in source code (`process.env` offered as an editor suggestion) |
| [no-eval-dynamic](no-eval-dynamic.md) | `error` | `error` | `error` | `eval()` or `new Function()` with dynamic content |
| [no-sql-string-concat](no-sql-string-concat.md) | `warn` | `error` | `error` | SQL queries built with string concatenation (builder-aware to reduce false positives) |
| [no-unsafe-deserialize](no-unsafe-deserialize.md) | `warn` | `warn` | `error` | `JSON.parse()` on untrusted input without validation |
| [require-auth-middleware](require-auth-middleware.md) | `warn` | `warn` | `error` | Express/Fastify routes without auth middleware |
| [require-authz-check](require-authz-check.md) | `warn` | `warn` | `error` | No ownership check when accessing resources by ID |
| [no-client-exposed-secret](no-client-exposed-secret.md) | `error` | `error` | `error` | Server secrets behind public bundler prefixes, in `"use client"` files, or in browser LLM clients |
| [no-invisible-unicode](no-invisible-unicode.md) | `error` | `error` | `error` | Bidi overrides, zero-width characters and hidden tag text (safe autofix) |
| [no-unsanitized-html](no-unsanitized-html.md) | `warn` | `error` | `error` | Dynamic values in `innerHTML` / `dangerouslySetInnerHTML` without a sanitizer |
| [no-undeclared-import](no-undeclared-import.md) | `warn` | `warn` | `error` | Imports of packages not in package.json (hallucinated or phantom) |
| [no-insecure-random](no-insecure-random.md) | `warn` | `warn` | `error` | `Math.random()` for tokens, passwords, one-time codes and other secrets |
| [no-jwt-decode-as-verify](no-jwt-decode-as-verify.md) | `warn` | `warn` | `error` | `jsonwebtoken` `decode()` used without `verify()` anywhere in the file |
| [no-permissive-cors](no-permissive-cors.md) | `warn` | `warn` | `error` | CORS that accepts every origin while allowing credentials |

## 🔵 AI Patterns

| Rule | Recommended | Strict | Description |
|---|---|---|---|
| [no-dead-branch](no-dead-branch.md) | `warn` | `error` | `if (true)`, `x===x`, `x&&!x` — AI scaffolding leftovers that create dead code |
| [no-duplicate-logic-block](no-duplicate-logic-block.md) | `off` | `error` | Copy-pasted logic blocks that should be extracted |
| [no-console-in-handler](no-console-in-handler.md) | `off` | `error` | `console.*` inside HTTP route handlers |
| [no-placeholder-implementation](no-placeholder-implementation.md) | `warn` | `error` | Elided code, TODO-only stubs, not-implemented bodies, mock data in production |
| [no-unknown-export](no-unknown-export.md) | `warn` | `error` | Named imports, subpaths and default imports the installed package does not export (`import { useQueryState } from 'react-router'`) |
| [no-stale-api](no-stale-api.md) | `warn` | `error` | APIs the installed package version has removed (`ReactDOM.render` on React 19, `useHistory` on React Router 6, the openai v3 client) |
| [no-tautological-assertion](no-tautological-assertion.md) | `warn` | `error` | Assertions that always pass |
| [no-assertionless-test](no-assertionless-test.md) | `warn` | `error` | Test cases with no assertion |
| [no-test-env-branch](no-test-env-branch.md) | `warn` | `error` | Production code that returns a canned result under tests |

---

## Preset Comparison

| Preset | Use Case | All 27 Rules? |
|---|---|---|
| `recommended` | Start here — low noise, high-value rules enabled | No — off/warn for noisy rules |
| `strict` | Maximum enforcement — mature codebase | Yes — all at `error` |
| `security` | Security audit focus | Security rules only |
| `agent` | AI agent workflows (PostToolUse hooks) | 8 high-signal rules at `error` |
