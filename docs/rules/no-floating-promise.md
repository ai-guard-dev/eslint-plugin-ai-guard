# no-floating-promise

**Category:** Async Correctness | **Severity:** `error` (recommended, strict)

---

## What it does

Flags async function calls that are not `await`ed and have no `.catch()` handler attached — known as "floating promises." The call is made, but its result (including any rejection) is silently discarded.

What counts as handled:

- `await`, `return`, assignment, or `void` (an explicit fire-and-forget)
- `.catch(handler)` or `.then(onFulfilled, onRejected)` as the last call in the chain
- `.finally(fn)` after one of those, because `.finally` passes its receiver's outcome through

A `.then(onFulfilled)` or `.finally(fn)` alone does not handle a rejection, so `save().then(done)` is reported. It is only reported when the chain starts at a known promise (a local `async` function or method, `fetch`, `Promise.*`, a well-known async SDK, or a promise type from type information), so non-promise `.then` APIs such as Cypress chains are not flagged. A `fetch` that the file defines itself as a function clearly returning no promise is not treated as the global one.

The rule also covers `this.save()` calling an async method of the same class, optional calls (`save?.()`), and calls whose value a statement discards: `ready && save()`, `ok ? save() : retry()`, `log(), save()`.

### Well-known async SDKs (no type information needed)

Without type-aware linting the rule cannot see what a library returns, so it knows these clients:

| SDK | Recognised client | Example |
| :--- | :--- | :--- |
| Prisma | `prisma`, `this.prisma`, or a variable set to `new PrismaClient()` | `prisma.user.create(…)`, `prisma.$transaction(…)` |
| axios | `axios`, or a variable set to `axios.create()` | `axios.post(…)`, `api.get(…)`, `axios({ … })` |
| Stripe | `stripe`, `this.stripe`, or `new Stripe()` | `stripe.customers.create(…)` |
| OpenAI | `openai`, or `new OpenAI()` / `new AzureOpenAI()` | `openai.chat.completions.create(…)` |
| Anthropic | `anthropic`, or `new Anthropic()` (also Bedrock and Vertex) | `anthropic.messages.create(…)` |
| Node promise modules | anything imported from `fs/promises`, `timers/promises`, `dns/promises`, `stream/promises`, `readline/promises` | `writeFile(…)`, `fsp.rm(…)` |

Only the SDK's async method names count (`create`, `findMany`, `get`, `retrieve` and so on), so `cache.get(k)` or `map.delete(k)` are never reported, and neither are synchronous SDK calls such as `stripe.webhooks.constructEvent` or `axios.isAxiosError`. A function parameter named `prisma` or `axios` is not trusted, since it could hold anything.

## Why it matters

When an async function rejects and nothing is listening, Node.js silently ignores it. There is no error in the console, no stack trace, no crash — the failure simply disappears.

This is one of the most common patterns in AI-generated backend code because AI models learn from examples that often show only the "happy path." The `await` is omitted, the promise floats, and the bug only surfaces in production when data is missing or a user action silently fails.

## ❌ Bad Example

```typescript
// No await — if sendEmail rejects, the error is silently lost
function createUser(data: UserData) {
  sendWelcomeEmail(data.email); // ← floating promise
  return db.users.create(data);
}

// Common AI pattern: calling async functions inside callbacks
router.post('/order', (req, res) => {
  processPayment(req.body); // ← floating promise — payment may fail silently
  res.json({ status: 'ok' });
});
```

## ✅ Good Example

```typescript
// Await the async call
async function createUser(data: UserData) {
  await sendWelcomeEmail(data.email);
  return db.users.create(data);
}

// Or handle errors explicitly using .catch()
router.post('/order', (req, res) => {
  processPayment(req.body)
    .then(() => res.json({ status: 'ok' }))
    .catch((err) => {
      console.error('Payment failed:', err);
      res.status(500).json({ error: 'Payment processing failed' });
    });
});
```

## No automatic fix

This rule has no automatic fix, on purpose. Prefixing every call with `void` would make the finding disappear while rejections are still lost, and an AI agent running `--fix` would do exactly that.

Editors offer suggestions, applied by a person one at a time:

- **Await it** — offered inside an `async` function, where `await` is valid.
- **Mark it as intentionally not awaited** — prefixes `void`. Errors from the call are still lost, so use it only for a real fire-and-forget call.

## How to fix

1. Add `await` before the async call (requires the parent function to be `async`)
2. Attach `.catch((err) => ...)` to handle the rejection explicitly
3. Store the promise in a variable and handle it before the function returns
4. If fire-and-forget is intentional, make it explicit with `void`

## Configuration

This rule has no options. It is enabled at `error` level in `recommended` and `strict` presets.

```js
// eslint.config.mjs
rules: {
  'ai-guard/no-floating-promise': 'error',
}
```
