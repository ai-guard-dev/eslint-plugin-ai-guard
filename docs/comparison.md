# AI Guard and other linters

Which AI Guard rules have an equivalent in ESLint core or typescript-eslint. Use AI Guard next to them, not instead of them.

| Pattern | AI Guard Rule | ESLint Core | `@typescript-eslint` |
| :--- | :--- | :---: | :--- |
| **Floating Promises** (unawaited async call) | [`no-floating-promise`](./rules/no-floating-promise.md) | ❌ None | `@typescript-eslint/no-floating-promises` *(requires type info)* |
| **Async Array Callbacks** (`.map(async ...)`) | [`no-async-array-callback`](./rules/no-async-array-callback.md) | ❌ None | Partial: `no-misused-promises` *(requires type info)* |
| **Empty Catch Blocks** (swallowed errors) | [`no-empty-catch`](./rules/no-empty-catch.md) | `no-empty` *(weaker)* | ❌ None |
| **Hardcoded Secrets / API Tokens** | [`no-hardcoded-secret`](./rules/no-hardcoded-secret.md) | ❌ None | ❌ None |
| **Raw SQL String Concatenation** | [`no-sql-string-concat`](./rules/no-sql-string-concat.md) | ❌ None | ❌ None |
| **Missing Route Auth Middleware** | [`require-auth-middleware`](./rules/require-auth-middleware.md) | ❌ None | ❌ None |
| **Missing Route Authorization Checks** | [`require-authz-check`](./rules/require-authz-check.md) | ❌ None | ❌ None |
| **Dynamic `eval()` / `new Function()`** | [`no-eval-dynamic`](./rules/no-eval-dynamic.md) | `no-eval` *(blanket ban)* | ❌ None |
| **Unsafe `JSON.parse(req.body)`** | [`no-unsafe-deserialize`](./rules/no-unsafe-deserialize.md) | ❌ None | ❌ None |
| **Async Without Await** | [`no-async-without-await`](./rules/no-async-without-await.md) | `require-await` | `require-await` *(type-aware)* |
| **Sequential Await in Loop** | [`no-await-in-loop`](./rules/no-await-in-loop.md) | `no-await-in-loop` *(no fix)* | ❌ None |
| **Dead Code Branches (`if (true)`)** | [`no-dead-branch`](./rules/no-dead-branch.md) | ❌ None | ❌ None |
| **Secrets exposed to the browser** (`NEXT_PUBLIC_*_SECRET`) | [`no-client-exposed-secret`](./rules/no-client-exposed-secret.md) | ❌ None | ❌ None |
| **Trojan Source / hidden Unicode instructions** | [`no-invisible-unicode`](./rules/no-invisible-unicode.md) | Partial: `no-irregular-whitespace` *(whitespace only)* | ❌ None |
| **Hallucinated / undeclared packages** | [`no-undeclared-import`](./rules/no-undeclared-import.md) | ❌ None | ❌ None |
| **Unsanitized HTML sinks (XSS)** | [`no-unsanitized-html`](./rules/no-unsanitized-html.md) | ❌ None | ❌ None |
| **Hardcoded secret fallbacks** | [`no-silent-fallback`](./rules/no-silent-fallback.md) | ❌ None | ❌ None |
| **Elided / stubbed code left by agents** | [`no-placeholder-implementation`](./rules/no-placeholder-implementation.md) | Partial: `no-warning-comments` *(TODO text only)* | ❌ None |

> [!TIP]
> **Minimal Type-Information Dependency:** 32 of 33 AI Guard rules operate in pure syntax/scope-analysis mode without `projectService` or `tsconfig.json`. The `no-floating-promise` rule optionally uses TypeScript parser services for higher recall on cross-module Promise calls, with syntax/scope-based heuristics as a zero-config fallback.
