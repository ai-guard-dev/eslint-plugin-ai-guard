# no-insecure-random

**Category:** Security | **Severity:** `warn` (recommended, security), `error` (strict) | **Confidence:** medium

---

## What it does

Flags `Math.random()` when its result becomes a value that must be unguessable: a variable, property or function named like a token, secret, password, one-time code (OTP), nonce, salt, CSRF token, API key, session id, or a reset, invite, verification or magic-link code.

The rule follows the value through the expression that builds it, including callbacks: `Array.from({ length: 8 }, () => chars[Math.floor(Math.random() * n)]).join('')` assigned to `inviteCode` is reported.

## Why it matters

`Math.random()` is not a cryptographic random number generator. Its output comes from a fast, seeded generator whose state can be recovered from a few outputs, so tokens made with it can be predicted. AI tools write `Math.random().toString(36).slice(2)` for tokens because it is short and works without imports.

## ❌ Bad

```js
const resetToken = Math.random().toString(36).substring(2);
const otp = Math.floor(100000 + Math.random() * 900000);
function generateApiKey() {
  return 'sk_' + Math.random().toString(36).slice(2);
}
```

## ✅ Good

```js
import crypto from 'node:crypto';

const resetToken = crypto.randomBytes(32).toString('hex');
const otp = crypto.randomInt(100000, 1000000);
const apiKey = 'sk_' + crypto.randomBytes(24).toString('base64url');

// Browser:
const bytes = crypto.getRandomValues(new Uint8Array(32));
```

## What it does not flag

- Values that are not secrets: React list `key`s, display ids, delays and jitter, colours, shuffles, sampling.
- Names that contain a secret word but describe something else: `tokenIndex`, `saltLength`, `retryDelay`.
- Tests and seed scripts.

## Configuration

This rule has no options.
