# no-permissive-cors

**Category:** Security | **Severity:** `warn` (recommended, security), `error` (strict) | **Confidence:** medium

---

## What it does

Flags CORS configuration that trusts every origin while allowing credentials:

- `cors({ origin: true, credentials: true })` and the same options for `@fastify/cors`, Socket.IO and others
- an origin callback that always allows: `origin: (origin, cb) => cb(null, true)`
- `origin: req.headers.origin` with `credentials: true`
- echoing the request's `Origin` header into `Access-Control-Allow-Origin` in a function that also sets `Access-Control-Allow-Credentials: true`

## Why it matters

With credentials allowed, the browser sends the user's cookies on cross-origin requests and lets the calling page read the response. If every origin is accepted, any website the user visits can call your API as that user and read their data. AI tools write this configuration to make a CORS error disappear during development.

## ❌ Bad

```js
app.use(cors({ origin: true, credentials: true }));

app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', req.headers.origin);
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  next();
});
```

## ✅ Good

```js
const allowed = ['https://app.example.com', 'https://admin.example.com'];
app.use(cors({ origin: allowed, credentials: true }));

app.use(cors({
  origin: (origin, cb) => cb(null, !origin || allowed.includes(origin)),
  credentials: true,
}));
```

## What it does not flag

- Every origin without credentials (`cors()`, `origin: true`, `origin: '*'`): a public API that does not use cookies.
- Allow-lists, environment-configured origins and callbacks that check the origin.
- Echoing the origin without `Access-Control-Allow-Credentials: true`.
- Tests.

## Configuration

This rule has no options.
