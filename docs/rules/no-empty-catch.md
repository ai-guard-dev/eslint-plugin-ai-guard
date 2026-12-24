# no-empty-catch

**Category:** Error Handling | **Severity:** `error` (recommended, strict)

---

## What it does

Flags `catch` blocks that contain no statements and no explanatory comment. An empty catch block catches an error and immediately discards it, hiding failures from the rest of the application.

Empty promise rejection handlers are the same thing and are flagged too: `promise.catch(() => {})`, `promise.catch(function () {})` and `promise.then(onFulfilled, () => {})`. The same comment rule applies: an explaining comment inside the handler is accepted, a TODO is not. Handlers that return a value (`.catch(() => null)`) are left to `no-silent-fallback`.

## Why it matters

Empty catch blocks are the most common AI-generated error handling pattern. AI tools frequently generate scaffolding code with `try/catch` structures where the catch body is left empty — either as a placeholder or because the training data included examples where errors were intentionally silenced.

In production, this means a database write fails, an API call times out, or a file operation errors — and your application continues as if nothing happened. Users see incorrect data or missing UI state with no error in any log.

## ❌ Bad Example

```typescript
// The error is caught and immediately discarded
async function saveUser(data: User) {
  try {
    await db.users.insert(data);
  } catch (e) {
    // ← nothing here — the error silently disappears
  }
}
```

## ✅ Good Example

```typescript
// Log the error
async function saveUser(data: User) {
  try {
    await db.users.insert(data);
  } catch (err) {
    console.error('Failed to save user:', err);
    throw err; // re-throw so the caller knows
  }
}

// Or use a typed error handler
try {
  await fetchData();
} catch (err) {
  if (err instanceof NetworkError) {
    return { error: 'Network unavailable', retry: true };
  }
  throw err;
}

// Intentionally ignored errors can be documented explicitly
try {
  await maybeCleanup();
} catch {
  // intentionally ignored: cleanup is best-effort
}
```

## Best-effort cleanup

These empty handlers are not reported:

- releasing something, where a second error would only hide the first: `await client.end().catch(() => {})`, `reader.cancel().catch(() => {})`, `try { await server.close(); } catch {}` (methods such as `end`, `close`, `cancel`, `stop`, `destroy`, `disconnect`, `abort`, `kill`, `release`, `dispose`, `unlink`, `rm`);
- a telemetry beacon: `fetch(url, { keepalive: true }).catch(() => {})`;
- an empty handler explained by a comment at the end of the same line: `audio.play().catch(() => {}); // browsers block autoplay until the user clicks`.

A comment on the line above does not count, because it usually describes the statement, not the swallowed error. `load().then(setData).catch(() => {})` is still reported.

## No automatic fix

This rule has no automatic fix, on purpose. A fix that filled the block with a comment would make the finding disappear while the error is still swallowed, and an AI agent running `--fix` would do exactly that.

For the same reason, a comment that starts with `TODO`, `FIXME` or `XXX` does not count as an explanation:

```typescript
try {
  await runTask();
} catch (e) { /* TODO: handle error */ } // still reported
```

A tool directive does not count either, because it says nothing about the error:

```typescript
try {
  await runTask();
} catch {
  // eslint-disable-next-line
} // still reported
```

A directive with a reason does: `// eslint-disable-line no-empty -- storage is optional in private mode`. A reason that is only filler (`-- ok`, `-- ignore`, `-- needed`) does not.

Editors offer one suggestion, applied by a person: rethrow the error (`catch (e) { throw e; }`; a `catch {}` without a binding becomes `catch (error) { throw error; }`).

## How to fix

At minimum, **log the error**. Preferably:

1. Log with context (`console.error` or your logger)
2. Re-throw if the caller needs to know
3. Return a typed error value if this is expected to fail
4. If silencing is truly intentional, add a comment explaining why: `// intentionally ignoring — event is best-effort`

## Configuration

This rule has no options. It is enabled at `error` level in `recommended` and `strict` presets.
