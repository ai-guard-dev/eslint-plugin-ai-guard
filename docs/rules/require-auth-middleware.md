# require-auth-middleware

**Category:** Security | **Severity:** `warn` (recommended, security), `error` (strict)

---

## What it does

Flags Express, Fastify and Hono route definitions (`router.get`, `app.post`, `fastify.delete`, …) where no recognized authentication middleware runs before the route handler. It also checks Next.js App Router route handlers and tRPC mutations (see below).

**Route receivers** recognized: `app`, `router`, `fastify`, `server`, names containing `router` (`adminRouter`) or ending in `routes` (`userRoutes`), and `express.Router()` chains. Generic names such as `api` or `client` are ignored because they are usually HTTP clients (`api.get('/users', config)`).

**Auth middleware** is recognized when it appears between the path and the handler as:

| Shape | Example |
|---|---|
| Identifier | `router.get('/me', requireAuth, handler)` |
| Call | `passport.authenticate('jwt')`, `authorize('admin')` |
| Member reference | `fastify.authenticate`, `auth.required` (but not `auth.optional`) |
| Array | `router.post('/x', [requireAuth, validate], handler)` |
| Fastify route options | `{ onRequest: [fastify.authenticate] }` — also `preParsing`, `preValidation`, `preHandler` |

Default names: `authenticate`, `requireAuth`, `isAuthenticated`, `verifyToken`, `protect`, `authorized`, `authorize`, `isAdmin`, `ensureAuthenticated`, `ensureLoggedIn`, `auth`, `authMiddleware`, `requireLogin`, `checkAuth`, `validateToken`, `passport.authenticate`, `jwt`, `requireSession`, plus anything in `authMiddlewareNames`.

Other names are recognized by their words (split on camelCase, `_` and `-`): an auth word (`auth`, `authenticate`, `authorize`, `jwt`, `protect`, …), or a guard verb (`verify`, `check`, `require`, `ensure`, `is`, `has`) with a subject (`token`, `session`, `user`, `admin`, `role`, `permission`, …) such as `verifyToken`, `requireRole`, `checkPermission`, `ensureAdmin`. Names containing `optional`, `maybe`, `soft` or `try` are not auth. This applies to identifiers, calls and members (`middleware.authenticateToken`). Words are whole, so `getAuthors` and `authorName` are not auth, and `validateBody`, `rateLimit`, `cors()` and `upload.single()` are not either.

**Router-level auth** registered *before* a route covers it:

- `router.use(protect)` — every later route on `router`
- `router.use('/admin', protect)` — later routes whose path is `/admin` or starts with `/admin/` (not `/administrators`)
- `fastify.addHook('onRequest', fastify.authenticate)` — every later route on `fastify` (also `preParsing`, `preValidation`, `preHandler`)

Auth is tracked per receiver name, so `adminRouter.use(auth)` does not cover `publicRouter`. Routes registered *before* the `use()` call are still reported, matching Express ordering.

**Public routes** are skipped by their first path segment, after removing an `/api`, `/api/vN` or `/vN` prefix and a file extension. Matching is segment-exact: `/auth/login`, `/api/v1/health` and `/favicon.ico` are public; `/authors/:id`, `/publications` and `/devices/:id` are not.

Public segments: health and probes (`health`, `healthz`, `healthcheck`, `health-check`, `ping`, `status`, `metrics`, `ready`, `readyz`, `readiness`, `live`, `livez`, `liveness`), auth flows (`auth`, `oauth`, `login`, `logout`, `signin`, `sign-in`, `signout`, `sign-out`, `register`, `signup`, `sign-up`, `forgot`, `forgot-password`, `reset`, `reset-password`, `password-reset`, `verify`, `verify-email`, `callback`), `webhook(s)`, static files (`public`, `assets`, `static`, `favicon`, `robots`, `sitemap`, `.well-known`), docs (`docs`, `api-docs`, `swagger`, `openapi`) and `graphql`, plus `/`, `*` and `/*`.

**Public router files**: routes on a router (not on `app`, `server` or `fastify`) in a file whose name is a public segment are skipped, because Express routers are mounted under their file name: `routes/health.js`, `routes/auth.routes.ts`, `routes/webhooks.controller.js`. `routes/customers.js` and `routes/authors.js` are still checked.

`/debug`, `/diagnostics`, `/internal` and `/dev` routes are **not** treated as public: an unauthenticated debug or internal endpoint in a production router is exactly what this rule should surface. Files that are internal tooling (dev servers, scripts, migrations, seeds, Electron main/preload) are skipped at the file level instead.

## Why it matters

AI tools generate route handlers focused on the business logic — the CRUD operations, the database queries, the response formatting. The authentication middleware is a separate concern that often gets omitted, especially when the AI is generating a new route based on an existing pattern that didn't show the full middleware chain.

The result is endpoints that are fully functional but completely unauthenticated. Anyone with a browser or `curl` can access them.

## ❌ Bad Example

```typescript
// No auth middleware — anyone can access this endpoint
router.get('/users/:id/profile', async (req, res) => {
  const user = await User.findById(req.params.id);
  res.json(user);
});

// No auth on sensitive admin route
app.post('/admin/delete-user', async (req, res) => {
  await User.deleteById(req.body.userId);
  res.json({ success: true });
});
```

## ✅ Good Example

```typescript
// Auth middleware comes before the handler
router.get('/users/:id/profile', authenticate, async (req, res) => {
  const user = await User.findById(req.params.id);
  res.json(user);
});

// Multiple middleware — auth first
app.post('/admin/delete-user',
  requireAuth,
  requireRole('admin'),
  async (req, res) => {
    await User.deleteById(req.body.userId);
    res.json({ success: true });
  }
);

// Using a router-level middleware (also ok)
const adminRouter = express.Router();
adminRouter.use(requireAuth); // applies to all routes below
adminRouter.post('/delete-user', async (req, res) => { /* ... */ });
```

## Not reported

- Middleware passed through a `const`: `const view = [isVerifiedUser, requirePermission('orders.view')]; router.get('/orders', view, getOrders)`. A `let` binding can be reassigned and is not followed.
- Route chains are read correctly: in `router.route('/orders').get(requireAuth, getOrders)` the path comes from `.route()` and every argument but the handler is middleware. (Before, a chain with no middleware was never reported.)
- Handlers that dereference the authenticated user (`req.user.id`, `const { id } = req.user`). That only works when authentication already ran, typically where the router is mounted in another file. A handler that only checks `if (!req.user)` is still reported.
- Routes in test files, OAuth `callback` routes wherever the segment appears, `webhook-…` routes and API reference pages (`/api-reference`, `/redoc`, `/scalar`).

## How to fix

Add your authentication middleware before the route handler, or register it on the router with `router.use(auth)` / `fastify.addHook('onRequest', …)` before the routes it should cover. If your middleware has a project-specific name, add it to `authMiddlewareNames` instead of disabling the rule.

## Configuration

```js
rules: {
  'ai-guard/require-auth-middleware': ['warn', {
    // Extra names recognized as auth middleware (identifiers, callees,
    // member properties, or dotted names such as 'session.require')
    authMiddlewareNames: ['myCustomAuth'],
    // Skip Electron main/preload files (default: true)
    allowElectronApps: true,
    // Skip scripts/, tools/, migrations/, seeds/, dev-server files (default: true)
    allowInternalScripts: true,
    // Extra file-path regular expressions (case-insensitive) to skip
    internalPathPatterns: ['[\\\\/]admin-cli[\\\\/]'],
  }],
}
```

An invalid `internalPathPatterns` entry fails with an error that names the rule, the option and the offending pattern.

## Next.js App Router route handlers

In `app/**/route.ts` files, an exported `POST`, `PUT`, `PATCH` or `DELETE` handler is reported when its body shows no authentication check. `GET`, `HEAD` and `OPTIONS` are not checked, because they often serve public data.

A check is any of:

- an auth lookup: `auth()`, `getServerSession(…)`, `currentUser()`, `supabase.auth.getUser()`, `getToken(…)`, `getAuth(req)`, `validateRequest()`, or a call named like one (`getCurrentUser`, `requireUser`, `verifySession`);
- an auth-named helper: `requireAdmin(req)`, `verifyToken(req)`;
- reading the `Authorization`, `x-api-key` or `x-cron-secret` header (cron and machine-to-machine routes);
- an auth wrapper: `export const POST = withAuth(async (req) => …)`.

Public paths are skipped as for Express (`/api/auth/[...nextauth]`, `/api/webhooks/stripe`, `/api/health`). Route groups (`(dashboard)`) and parallel-route slots (`@modal`) are ignored when the path is worked out.

**When the project has a `middleware.ts` (Next.js 16: `proxy.ts`) at its root or in `src/`, route handlers are not checked.** Its `matcher` may protect any route, and a rule that reads one file cannot evaluate it.

```ts
// ❌ app/api/posts/[id]/route.ts
export async function DELETE(req, { params }) {
  await db.post.delete({ where: { id: params.id } });
}

// ✅
export async function DELETE(req, { params }) {
  const session = await auth();
  if (!session) return new Response(null, { status: 401 });
  await db.post.delete({ where: { id: params.id, authorId: session.user.id } });
}
```

## Hono

Hono apps use the same shape as Express and are checked the same way. In addition:

- any variable created with `new Hono()` or `new OpenAPIHono()` (also with `.basePath(…)`) is a router, whatever its name;
- `app.use('/admin/*', jwt({ secret }))` covers every route under `/admin`; `app.use('*', bearerAuth(…))` covers all of them;
- a handler that reads what auth middleware set (`c.get('jwtPayload')`, `c.get('user')`, `c.var.user`) is treated as protected.

## tRPC

A `publicProcedure….mutation(…)` (or `t.procedure….mutation(…)`) is reported when:

- no auth middleware is in the chain (`.use(isAuthed)` counts),
- the resolver never reads the session (`ctx.session`, `ctx.user`, `ctx.userId`, `ctx.auth`, or destructuring them from `ctx`), and
- the procedure name is not a public action: names containing `login`, `signUp`, `register`, `forgot`, `reset`, `verify`, `subscribe`, `newsletter`, `waitlist`, `contact`, `feedback` and similar are skipped.

Queries are not checked.

```ts
// ❌
deletePost: publicProcedure.input(z.string()).mutation(({ ctx, input }) => ctx.db.post.delete({ where: { id: input } })),

// ✅
deletePost: protectedProcedure.input(z.string()).mutation(({ ctx, input }) =>
  ctx.db.post.delete({ where: { id: input, authorId: ctx.session.user.id } })),
```

## Limitations

- Analysis is per file. A router mounted elsewhere behind auth (`app.use('/admin', requireAuth, adminRouter)` in another file) is not visible; protect the router itself with `router.use(requireAuth)` or suppress with a reason.
- Fastify plugin encapsulation is not modeled: an auth hook registered on `fastify` inside one plugin function is treated as covering later `fastify.*` routes in the same file.
- `fastify.route({ method, url, handler })` declarations are not checked.
- Auth is recognized by name. A middleware called `protect` that does not authenticate is still trusted.
