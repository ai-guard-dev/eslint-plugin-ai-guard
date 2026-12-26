# no-async-without-await

**Category:** Async Correctness | **Severity:** `warn` (recommended), `error` (strict)

---

## What it does

Flags functions declared with the `async` keyword that never use `await` in their body — including arrow functions and function expressions.

It does not flag functions whose caller needs a promise, where `async` is the simplest way to return one:

- functions passed to a call, such as mocks and stubs: `vi.fn(async () => 1)`, `mock.mockImplementation(async () => rows)`;
- property values of an object literal that implement a Promise-returning interface: `{ findFirst: async () => null }`;
- functions assigned to a property, a typed variable or a typed class field: `env.lookupKey = async () => null`, `const handler: Middleware = async (ctx) => {…}`;
- class methods that declare `Promise<…>`, or that belong to a class with `implements`;
- exported functions that declare `Promise<…>`, because callers in other files rely on it;
- functions that `throw`, where `async` turns the throw into a rejection: `async () => { throw new Error('unavailable') }`.

Test files are skipped. Other functions that never await are still reported, including unexported ones that declare `Promise<…>`: all their callers are in the same file, so `async` can simply be removed.

## Why it matters

The `async` keyword changes a function's return type to `Promise<T>`. If an `async` function never uses `await`, it's wrapping a synchronous result in a promise unnecessarily. This creates misleading function signatures, forces all callers to `await` a call that doesn't actually do async work, and adds slight overhead.

AI tools add `async` defensively — "it might need to be async later" or because the pattern they copied was async. The result is functions that look async but aren't.

## ❌ Bad Example

```typescript
// async but never awaits — synchronous function masquerading as async
async function getUserName(user: User): Promise<string> {
  return user.firstName + ' ' + user.lastName; // ← no await, no async needed
}

// Causes callers to unnecessarily await a sync operation
const name = await getUserName(user); // ← await is pointless here
```

## ✅ Good Example

```typescript
// Remove async — it's a synchronous function
function getUserName(user: User): string {
  return user.firstName + ' ' + user.lastName;
}

const name = getUserName(user); // ← no await needed
```

## Safe autofix

This rule supports a safe autofix for simple function bodies by inserting an explicit `await`.

```typescript
// Before
const run = async () => doWork();

// After
const run = async () => await (doWork());
```

For complex multi-statement functions, the rule reports without autofix.

## How to fix

Remove the `async` keyword. If the function is expected to become async in the future, that's fine — add `async` when you add the first `await`.

## Configuration

| Option | Default | Meaning |
|--------|---------|---------|
| `ignorePassThroughWrappers` | `true` | Skip async functions that return a call's promise (`async function getUser(id) { return api.get(id); }`). Set `false` to report them (`asyncPassThrough`). |
| `ignoreHandlerFunctions` | `true` | Skip functions named `handle*` or `on*` in `.tsx`/`.jsx` files. |
| `allowedFunctionNames` | `[]` | More function names to skip, on top of HTTP method names. |
| `frameworkFiles` | `[]` | More file globs where async without await is allowed. `next.config.*` and framework route files are built in. |

```js
'ai-guard/no-async-without-await': ['warn', { ignorePassThroughWrappers: false }]
```
