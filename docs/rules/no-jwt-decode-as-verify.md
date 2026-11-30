# no-jwt-decode-as-verify

**Category:** Security | **Severity:** `warn` (recommended, security), `error` (strict) | **Confidence:** medium

---

## What it does

Flags `decode()` from `jsonwebtoken` in a file that never calls `verify()`. It understands default, namespace and named imports (including renamed ones) and `require`.

## Why it matters

`jwt.decode()` only base64-decodes the token. It does not check the signature, the expiry or the algorithm. If the result decides who the user is, anyone can write a token with any user id or `role: "admin"` and be let in. AI tools use `decode` because it needs no secret and makes the "invalid signature" error go away.

## ❌ Bad

```js
import jwt from 'jsonwebtoken';

export function requireUser(req) {
  const user = jwt.decode(req.headers.authorization.slice(7));
  if (!user) throw new UnauthorizedError();
  return user;
}
```

## ✅ Good

```js
import jwt from 'jsonwebtoken';

export function requireUser(req) {
  try {
    return jwt.verify(req.headers.authorization.slice(7), process.env.JWT_SECRET, { algorithms: ['HS256'] });
  } catch (err) {
    throw new UnauthorizedError('Invalid token', { cause: err });
  }
}
```

## What it does not flag

- `decode()` in a file that also calls `verify()`, for example to read the `kid` header before choosing a key.
- Other libraries' decoders, such as `jwt-decode` in the browser, where the server verifies the token anyway.
- Tests.

## Configuration

This rule has no options.
