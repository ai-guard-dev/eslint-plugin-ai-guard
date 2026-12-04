/**
 * require-auth-middleware: auth middleware is recognized by what its name
 * says, not only by an exact list. Real projects use `authenticateToken`,
 * `verifyJWT`, `requireRole('admin')`, `restrictTo('admin')`, … and every
 * route behind them was reported.
 *
 * A router file named after a public segment (`routes/health.js`,
 * `routes/auth.js`) is mounted under that segment by convention, so
 * `router.get('/info')` there is `/health/info`, as public as when the full
 * path is written out.
 */
import { ruleTester } from '../helpers/rule-tester';
import { requireAuthMiddleware } from '../../src/rules/security/require-auth-middleware';

const h = '(req, res) => res.json({})';

ruleTester.run('require-auth-middleware (middleware names)', requireAuthMiddleware, {
  valid: [
    ...[
      'authenticateToken', 'authenticateJWT', 'authenticateUser', 'verifyJWT', 'verifyAccessToken', 'verifyUser',
      'requireAdmin', 'requireRole("admin")', 'requireUser', 'requirePermission("posts:write")', 'isLoggedIn', 'isAuth',
      'ensureAdmin', 'checkJwt', 'checkRole("admin")', 'hasPermission("x")', 'restrictTo("admin")', 'adminOnly', 'customAuthCheck',
      'protectRoute', 'withAuth', 'authGuard', 'jwtAuth', 'apiKeyAuth', 'verifyApiKey', 'middleware.authenticateToken',
      '[validate(schema), authenticateToken]',
    ].map((mw) => ({ code: `router.get('/orders/:id', ${mw}, ${h});` })),
    // Router files mounted under a public segment
    { code: `router.get('/info', ${h});`, filename: '/app/server/routes/health.js' },
    { code: `router.post('/refresh-token', ${h});`, filename: '/app/src/routes/auth.routes.ts' },
    { code: `router.post('/stripe', ${h});`, filename: '/app/src/routes/webhooks.js' },
  ],
  invalid: [
    // Names that are not about authentication
    ...['validateBody(schema)', 'upload.single("file")', 'rateLimit', 'cors()', 'logger', 'getAuthors', 'authorName'].map((mw) => ({
      code: `router.get('/orders/:id', ${mw}, ${h});`,
      errors: [{ messageId: 'missingAuth' as const }],
    })),
    // The file name only counts for routers, and only for public segments
    { code: `app.get('/info', ${h});`, filename: '/app/server/routes/health.js', errors: [{ messageId: 'missingAuth' as const }] },
    { code: `router.delete('/:id', ${h});`, filename: '/app/server/routes/customers.js', errors: [{ messageId: 'missingAuth' as const }] },
    { code: `router.get('/me', ${h});`, filename: '/app/server/routes/authors.js', errors: [{ messageId: 'missingAuth' as const }] },
  ],
});
