import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll } from 'vitest';
import { ruleTester } from '../helpers/rule-tester';
import { requireAuthMiddleware } from '../../src/rules/security/require-auth-middleware';

// Next.js projects on disk: one without middleware, one with middleware.ts, one with src/proxy.ts.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-guard-auth-frameworks-'));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

function nextProject(name: string, extra: Record<string, string> = {}): string {
  const dir = path.join(root, name);
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, dependencies: { next: '15.3.0' } }));
  for (const [file, content] of Object.entries(extra)) fs.writeFileSync(path.join(dir, file), content);
  return dir;
}
const bare = nextProject('bare');
const withMiddleware = nextProject('with-middleware', { 'middleware.ts': 'export { auth as middleware } from "./auth";' });
const withProxy = nextProject('with-proxy', { 'src/proxy.ts': 'export function proxy() {}' });
const route = (dir: string, p: string): string => path.join(dir, p);

// ─── Next.js App Router route handlers ───────────────────────────────────────

ruleTester.run('require-auth-middleware (Next.js route handlers)', requireAuthMiddleware, {
  valid: [
    // Auth lookups
    { code: 'export async function POST(req) { const session = await auth(); if (!session) return new Response(null, { status: 401 }); }', filename: route(bare, 'app/api/posts/route.ts') },
    { code: 'export async function DELETE(req) { const s = await getServerSession(authOptions); }', filename: route(bare, 'app/api/posts/[id]/route.ts') },
    { code: 'export async function PATCH() { const user = await currentUser(); }', filename: route(bare, 'src/app/api/profile/route.ts') },
    { code: 'export async function PUT() { const { data } = await supabase.auth.getUser(); }', filename: route(bare, 'app/api/todos/route.ts') },
    { code: 'export async function POST(req) { await requireAdmin(req); }', filename: route(bare, 'app/api/admin/route.ts') },
    // Cron / machine routes check the Authorization header
    { code: "export async function POST(req) { if (req.headers.get('authorization') !== `Bearer ${process.env.CRON_SECRET}`) return new Response(null, { status: 401 }); }", filename: route(bare, 'app/api/cron/sync/route.ts') },
    // Wrapped in an auth helper
    { code: 'export const POST = withAuth(async (req) => Response.json({}));', filename: route(bare, 'app/api/items/route.ts') },
    // Reads are often public
    { code: 'export async function GET() { return Response.json(await db.product.findMany()); }', filename: route(bare, 'app/api/products/route.ts') },
    // Public paths: auth flows, webhooks, health
    { code: 'export async function POST(req) { return handlers.POST(req); }', filename: route(bare, 'app/api/auth/[...nextauth]/route.ts') },
    { code: 'export async function POST(req) { const event = stripe.webhooks.constructEvent(body, sig, secret); }', filename: route(bare, 'app/api/webhooks/stripe/route.ts') },
    { code: 'export async function POST() { return Response.json({ ok: true }); }', filename: route(bare, 'app/(marketing)/api/health/route.ts') },
    // middleware.ts / proxy.ts may protect the route
    { code: 'export async function POST(req) { await db.post.create({ data: await req.json() }); }', filename: route(withMiddleware, 'app/api/posts/route.ts') },
    { code: 'export async function DELETE(req) { await db.post.deleteMany(); }', filename: route(withProxy, 'src/app/api/posts/route.ts') },
    // Not a route handler file
    { code: 'export async function POST(req) { await db.post.create({}); }', filename: route(bare, 'app/api/posts/handler.ts') },
    { code: 'export async function POST(req) { await db.post.create({}); }', filename: route(bare, 'pages/api/route.ts') },
    // A wrapper we cannot see into
    { code: 'export const POST = handler;', filename: route(bare, 'app/api/x/route.ts') },
  ],
  invalid: [
    {
      code: 'export async function POST(req) {\n  const body = await req.json();\n  await db.post.create({ data: body });\n}',
      filename: route(bare, 'app/api/posts/route.ts'),
      errors: [{
        message: 'Route handler `POST /api/posts` has no visible authentication check. Call your auth helper first (e.g. `auth()`, `getServerSession()`, `currentUser()`) and return 401 when there is no user, or protect the path in middleware.ts.',
      }],
    },
    {
      code: 'export const DELETE = async (req, { params }) => { await db.post.delete({ where: { id: params.id } }); };',
      filename: route(bare, 'src/app/(dashboard)/api/posts/[id]/route.ts'),
      errors: [{ messageId: 'missingAuthRouteHandler', data: { method: 'DELETE', path: '/api/posts/[id]' } }],
    },
    {
      // Only the mutating export is reported
      code: 'export async function GET() { return Response.json([]); }\nexport async function PUT(req) { await save(await req.json()); }',
      filename: route(bare, 'app/api/settings/route.ts'),
      errors: [{ messageId: 'missingAuthRouteHandler', line: 2 }],
    },
    {
      // A logging wrapper is not auth
      code: 'export const PATCH = withLogging(async (req) => { await db.user.update({}); });',
      filename: route(bare, 'app/api/users/route.ts'),
      errors: [{ messageId: 'missingAuthRouteHandler' }],
    },
  ],
});

// ─── Hono ────────────────────────────────────────────────────────────────────

ruleTester.run('require-auth-middleware (Hono)', requireAuthMiddleware, {
  valid: [
    // Router-level auth on a wildcard prefix
    { code: "const api = new Hono(); api.use('/admin/*', jwt({ secret })); api.post('/admin/users', (c) => c.json({}));" },
    { code: "const app = new Hono(); app.use('*', bearerAuth({ token })); app.delete('/posts/:id', (c) => c.json({}));" },
    // Per-route middleware
    { code: "const api = new Hono(); api.post('/posts', jwt({ secret }), (c) => c.json({}));" },
    // Handler reads what auth middleware set
    { code: "const api = new Hono(); api.post('/posts', (c) => { const payload = c.get('jwtPayload'); return c.json({ by: payload.sub }); });" },
    { code: "const api = new Hono(); api.put('/me', (c) => c.json(c.var.user));" },
    // Public paths
    { code: "const api = new Hono().basePath('/api'); api.get('/health', (c) => c.text('ok'));" },
    // Not a Hono instance: an HTTP client
    { code: "const api = createClient(); api.post('/posts', body, config);" },
  ],
  invalid: [
    {
      code: "const api = new Hono();\napi.post('/posts', (c) => c.json({}));",
      errors: [{ messageId: 'missingAuth', data: { method: 'POST', path: '/posts' }, line: 2 }],
    },
    {
      code: "const v1 = new Hono().basePath('/v1'); v1.delete('/users/:id', async (c) => c.json({}));",
      errors: [{ messageId: 'missingAuth' }],
    },
    {
      // Auth on /admin/* does not cover /posts
      code: "const api = new OpenAPIHono(); api.use('/admin/*', jwt({ secret })); api.post('/posts', (c) => c.json({}));",
      errors: [{ messageId: 'missingAuth' }],
    },
  ],
});

// ─── tRPC ────────────────────────────────────────────────────────────────────

ruleTester.run('require-auth-middleware (tRPC)', requireAuthMiddleware, {
  valid: [
    'export const postRouter = router({ delete: protectedProcedure.input(z.string()).mutation(({ ctx, input }) => ctx.db.post.delete({ where: { id: input } })) });',
    // Reads the session itself
    'const r = router({ update: publicProcedure.mutation(({ ctx }) => { if (!ctx.session) throw new TRPCError({ code: "UNAUTHORIZED" }); }) });',
    'const r = router({ update: publicProcedure.mutation(async ({ ctx: { user }, input }) => save(user.id, input)) });',
    'const r = router({ update: publicProcedure.mutation(async ({ ctx, input }) => { const { userId } = ctx; }) });',
    // Auth middleware in the chain
    'const r = router({ update: publicProcedure.use(isAuthed).mutation(({ input }) => save(input)) });',
    'const r = router({ update: t.procedure.use(enforceUserIsAuthed).mutation(({ input }) => save(input)) });',
    // Public by purpose
    'const r = router({ signUp: publicProcedure.input(schema).mutation(({ input }) => createUser(input)) });',
    'const r = router({ subscribeNewsletter: publicProcedure.mutation(({ input }) => add(input)) });',
    'const r = router({ sendContactMessage: publicProcedure.mutation(({ input }) => send(input)) });',
    // Queries are not checked
    'const r = router({ list: publicProcedure.query(({ ctx }) => ctx.db.post.findMany()) });',
  ],
  invalid: [
    {
      code: 'export const postRouter = router({\n  deletePost: publicProcedure.input(z.string()).mutation(({ ctx, input }) => ctx.db.post.delete({ where: { id: input } })),\n});',
      errors: [{
        message: 'tRPC mutation `deletePost` uses `publicProcedure` and never reads `ctx.session` or `ctx.user`, so anyone can call it. Use `protectedProcedure`, or check the session in the resolver, unless it is meant to be public.',
        line: 2,
      }],
    },
    {
      code: 'const r = t.router({ updateRole: t.procedure.input(schema).mutation(async ({ input }) => db.user.update(input)) });',
      errors: [{ messageId: 'publicMutation', data: { name: 'updateRole' } }],
    },
  ],
});
