import fs from 'fs';
import path from 'path';
import { ESLintUtils, AST_NODE_TYPES } from '@typescript-eslint/utils';
import type { TSESTree } from '@typescript-eslint/utils';

const createRule = ESLintUtils.RuleCreator(
  (name) => `https://github.com/ai-guard-dev/eslint-plugin-ai-guard/blob/main/docs/rules/${name}.md`
);

/**
 * HTTP methods that define routes in Express/Fastify.
 */
const HTTP_METHODS = new Set([
  'get', 'post', 'put', 'patch', 'delete', 'all', 'options', 'head',
]);

/**
 * Default authentication middleware names to look for.
 */
const DEFAULT_AUTH_MIDDLEWARE_NAMES = new Set([
  'authenticate',
  'requireAuth',
  'isAuthenticated',
  'verifyToken',
  'protect',
  'authorized',
  'authorize',
  'isAdmin',
  'ensureAuthenticated',
  'ensureLoggedIn',
  'auth',
  'authMiddleware',
  'requireLogin',
  'checkAuth',
  'validateToken',
  'passport.authenticate',
  'jwt',
  'requireSession',
]);

/**
 * First path segments that are commonly public and should not require auth.
 *
 * Matching is segment-exact (after stripping an `/api`, `/api/vN` or `/vN`
 * prefix and a file extension), so `/auth/login` and `/api/v1/health` are
 * public while `/authors`, `/publications` and `/devices/:id` are not.
 *
 * Debug, diagnostics, internal and dev routes are deliberately NOT listed:
 * an unauthenticated `/debug` or `/internal` endpoint in a production router
 * is exactly the gap this rule exists to catch. Files that are internal
 * tooling are suppressed at the file level instead (see INTERNAL_SCRIPT_PATTERNS).
 */
const PUBLIC_ROUTE_SEGMENTS = new Set([
  // health / probes
  'health', 'healthz', 'healthcheck', 'health-check', 'ping', 'status', 'metrics',
  'ready', 'readyz', 'readiness', 'live', 'livez', 'liveness',
  // authentication flows
  'auth', 'oauth', 'login', 'logout', 'signin', 'sign-in', 'signout', 'sign-out',
  'register', 'signup', 'sign-up', 'forgot', 'forgot-password', 'reset',
  'reset-password', 'password-reset', 'verify', 'verify-email', 'callback',
  // webhooks (typically verified by signature)
  'webhook', 'webhooks',
  // static and well-known files
  'public', 'assets', 'static', 'favicon', 'robots', 'sitemap', '.well-known',
  // API documentation
  'docs', 'api-docs', 'swagger', 'openapi', 'api-reference', 'reference', 'redoc', 'scalar',
  // GraphQL endpoints handle auth in resolvers/context
  'graphql',
]);

/**
 * Segments that make a route public wherever they appear: OAuth providers
 * redirect to `/auth/google/callback` or `/google/callback` before any
 * session exists.
 */
const PUBLIC_ANYWHERE_SEGMENTS = new Set(['callback', 'oauth', 'oauth2']);

/** Test files define throwaway routes to exercise handlers. */
const TEST_FILE_PATTERNS = [
  /\.(?:test|spec|e2e)\.[cm]?[jt]sx?$/i,
  /[\\/](?:__tests__|__mocks__|tests?|e2e)[\\/]/i,
];

/** `/api`, `/api/v2`, `/v1` — stripped before matching the first segment. */
const API_PREFIX_PATTERN = /^\/(?:api(?:\/v\d+)?|v\d+)(?=\/|$)/i;

// ─── Context detection helpers ─────────────────────────────────────────────────
//
// These heuristics determine whether the current file is likely an internal
// or localhost-only service where auth requirements are different from a
// production API. False positives in these contexts erode trust.

/**
 * Path segments that suggest an Electron app main/preload/renderer process.
 * In Electron apps, localhost routes serve the renderer — auth is unnecessary.
 */
const ELECTRON_PATH_PATTERNS = [
  /[\\/]electron[\\/]/i,
  /[\\/]electron-main/i,
  /[\\/]electron-preload/i,
  /\bmain\.js$/,
  /\bpreload\.js$/,
  /\bbackground\.js$/,
  /\belectron\.js$/,
];

/**
 * File name patterns for internal tooling, scripts, and dev utilities.
 * These files are never exposed in production — auth is not relevant.
 */
const INTERNAL_SCRIPT_PATTERNS = [
  /[\\/]scripts[\\/]/i,
  /[\\/]tools[\\/]/i,
  /[\\/]migrations?[\\/]/i,
  /[\\/]seeds?[\\/]/i,
  /[\\/]fixtures[\\/]/i,
  /[\\/]dev[\\/]/i,
  /[\\/]debug[\\/]/i,
  /[\\/]diagnostics[\\/]/i,
  /\bdebug[-_]server/i,
  /\bdev[-_]server/i,
  /\bcheck[-_]server/i,
  /\blocal[-_]server/i,
  /\bseed\./i,
  /\bmigrate?\./i,
  /\bsetup\./i,
  /\bscaffold\./i,
  /\binit\./i,
  /\bbootstrap\./i,
];

function isElectronFile(filePath: string): boolean {
  return ELECTRON_PATH_PATTERNS.some((p) => p.test(filePath));
}

function isInternalScript(filePath: string): boolean {
  return INTERNAL_SCRIPT_PATTERNS.some((p) => p.test(filePath));
}

// ─── Rule ─────────────────────────────────────────────────────────────────────

export const requireAuthMiddleware = createRule({
  name: 'require-auth-middleware',
  meta: {
    type: 'suggestion',
    docs: {
      description:
        'Require authentication on Express, Fastify and Hono routes, Next.js App Router route handlers that change data, and tRPC mutations. AI tools frequently generate route handlers without auth, creating unprotected endpoints.',
    },
    fixable: undefined,
    schema: [
      {
        type: 'object',
        properties: {
          authMiddlewareNames: {
            type: 'array',
            items: { type: 'string' },
            description: 'Additional custom middleware names to recognize as authentication middleware.',
          },
          allowElectronApps: {
            type: 'boolean',
            description: 'Suppress findings in Electron main/preload files (default: true). Electron localhost routes do not need web auth middleware.',
          },
          allowInternalScripts: {
            type: 'boolean',
            description: 'Suppress findings in internal tooling files (migration, seed, debug, dev-server). These are never production-exposed (default: true).',
          },
          internalPathPatterns: {
            type: 'array',
            items: { type: 'string' },
            description: 'Additional file path patterns to treat as internal (suppressed).',
          },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      missingAuth:
        'Route `{{method}} {{path}}` appears to lack authentication middleware. Verify that auth is applied at the router level, or add middleware (e.g., `protect`, `authenticate`) to the handler chain.',
      missingAuthRouteHandler:
        'Route handler `{{method}} {{path}}` has no visible authentication check. Call your auth helper first (e.g. `auth()`, `getServerSession()`, `currentUser()`) and return 401 when there is no user, or protect the path in middleware.ts.',
      publicMutation:
        'tRPC mutation `{{name}}` uses `publicProcedure` and never reads `ctx.session` or `ctx.user`, so anyone can call it. Use `protectedProcedure`, or check the session in the resolver, unless it is meant to be public.',
    },
  },
  defaultOptions: [{}] as [
    {
      authMiddlewareNames?: string[];
      allowElectronApps?: boolean;
      allowInternalScripts?: boolean;
      internalPathPatterns?: string[];
    }
  ],
  create(context, [options]) {
    const allowElectronApps = options.allowElectronApps !== false; // default true
    const allowInternalScripts = options.allowInternalScripts !== false; // default true
    const customNames = new Set(options.authMiddlewareNames ?? []);
    const allAuthNames = new Set([...DEFAULT_AUTH_MIDDLEWARE_NAMES, ...customNames]);
    const extraPatterns = (options.internalPathPatterns ?? []).map(compileInternalPathPattern);

    const filePath = context.filename ?? context.getFilename?.() ?? '';

    // ── File-level context suppression ─────────────────────────────────────
    // Suppress entirely for files that are known non-production contexts.
    // This eliminates the most common false-positive sources without any
    // AST analysis overhead.

    if (allowElectronApps && isElectronFile(filePath)) {
      return {}; // Electron main/preload — localhost routes don't need web auth
    }

    if (allowInternalScripts && isInternalScript(filePath)) {
      return {}; // Internal tooling — not production-exposed
    }

    if (extraPatterns.some((p) => p.test(filePath))) {
      return {}; // User-defined internal path
    }

    if (TEST_FILE_PATTERNS.some((p) => p.test(filePath))) {
      return {}; // Routes in tests exercise handlers; they are never served
    }

    const sourceCode = context.sourceCode ?? context.getSourceCode();

    /**
     * Middleware passed through a variable: `const view = [isVerifiedUser,
     * requirePermission('orders.view')]` then `router.get('/x', view, h)`.
     * Only a `const` initialised with an array or a single middleware is
     * followed, one level deep.
     */
    function isAuthArg(arg: TSESTree.Node): boolean {
      if (isAuthMiddleware(arg, allAuthNames)) return true;
      if (arg.type !== AST_NODE_TYPES.Identifier) return false;
      const init = resolveConstInit(arg);
      return init !== null && init.type !== AST_NODE_TYPES.Identifier && isAuthMiddleware(init, allAuthNames);
    }

    function resolveConstInit(id: TSESTree.Identifier): TSESTree.Node | null {
      let scope: ReturnType<typeof sourceCode.getScope> | null = sourceCode.getScope(id);
      while (scope) {
        const variable = scope.set.get(id.name);
        if (variable) {
          const def = variable.defs[0];
          if (
            variable.defs.length === 1 &&
            def?.type === 'Variable' &&
            def.parent?.type === AST_NODE_TYPES.VariableDeclaration &&
            def.parent.kind === 'const' &&
            def.node.type === AST_NODE_TYPES.VariableDeclarator &&
            def.node.init
          ) {
            return def.node.init;
          }
          return null;
        }
        scope = scope.upper;
      }
      return null;
    }

    // ── Route analysis ────────────────────────────────────────────────────

    // Track blanket auth per router object (router.use(protect),
    // fastify.addHook('onRequest', fastify.authenticate)).
    // Key = router variable name. Value = 'all' when auth covers every later
    // route on that router, or the mount prefixes it covers
    // (router.use('/admin', protect)). Keying by name prevents auth state
    // leaking across different router instances.
    const routerAuthScopes = new Map<string, 'all' | string[]>();

    function recordBlanketAuth(routerName: string, prefix: string | null): void {
      const existing = routerAuthScopes.get(routerName);
      if (existing === 'all') return;
      const normalized = prefix === null ? '' : normalizeMountPrefix(prefix);
      if (normalized === '') {
        routerAuthScopes.set(routerName, 'all');
        return;
      }
      routerAuthScopes.set(routerName, [...(existing ?? []), normalized]);
    }

    function isCoveredByBlanketAuth(routerName: string | null, pathStr: string | null): boolean {
      if (!routerName) return false;
      const scope = routerAuthScopes.get(routerName);
      if (!scope) return false;
      if (scope === 'all') return true;
      // Dynamic path on a router with prefix-scoped auth: we cannot tell which
      // prefix applies, so stay silent rather than guess.
      if (pathStr === null) return true;
      return scope.some((prefix) => pathStr === prefix || pathStr.startsWith(`${prefix}/`));
    }

    /** `const api = new Hono()` (or `new Hono().basePath('/api')`): a router whatever its name. */
    function isHonoRouterIdentifier(obj: TSESTree.Node): boolean {
      if (obj.type !== AST_NODE_TYPES.Identifier) return false;
      let init = resolveConstInit(obj);
      while (
        init?.type === AST_NODE_TYPES.CallExpression &&
        init.callee.type === AST_NODE_TYPES.MemberExpression &&
        init.callee.property.type === AST_NODE_TYPES.Identifier &&
        init.callee.property.name === 'basePath'
      ) {
        init = init.callee.object;
      }
      return (
        init?.type === AST_NODE_TYPES.NewExpression &&
        init.callee.type === AST_NODE_TYPES.Identifier &&
        HONO_CLASSES.has(init.callee.name)
      );
    }

    function isRoute(node: TSESTree.CallExpression): boolean {
      if (isRouteDefinition(node)) return true;
      return (
        node.callee.type === AST_NODE_TYPES.MemberExpression &&
        node.callee.property.type === AST_NODE_TYPES.Identifier &&
        HTTP_METHODS.has(node.callee.property.name) &&
        isHonoRouterIdentifier(node.callee.object)
      );
    }

    // ── Next.js App Router route handlers (app/**/route.ts) ────────────────
    const nextRoute = nextRoutePath(filePath);
    const checkNextRoute = nextRoute !== null && !isPublicRoute(nextRoute) && !hasNextMiddleware(filePath);

    function checkRouteHandler(method: string, at: TSESTree.Node, value: TSESTree.Node | null | undefined): void {
      if (!NEXT_MUTATING_METHODS.has(method) || !value || nextRoute === null) return;
      let fn: TSESTree.Node = value;
      // export const POST = withAuth(async (req) => …): an auth wrapper protects it
      if (fn.type === AST_NODE_TYPES.CallExpression) {
        if (isAuthMiddleware(fn, allAuthNames) || callNameIsAuthLookup(fn)) return;
        const inner = fn.arguments.find(
          (a) => a.type === AST_NODE_TYPES.ArrowFunctionExpression || a.type === AST_NODE_TYPES.FunctionExpression,
        );
        if (!inner) return; // some other wrapper we cannot see into
        fn = inner;
      }
      if (
        fn.type !== AST_NODE_TYPES.FunctionDeclaration &&
        fn.type !== AST_NODE_TYPES.FunctionExpression &&
        fn.type !== AST_NODE_TYPES.ArrowFunctionExpression
      ) {
        return;
      }
      if (bodyHasAuthCheck(fn.body, allAuthNames)) return;
      context.report({ node: at, messageId: 'missingAuthRouteHandler', data: { method, path: nextRoute } });
    }

    return {
      ExportNamedDeclaration(node) {
        if (!checkNextRoute) return;
        const decl = node.declaration;
        if (decl?.type === AST_NODE_TYPES.FunctionDeclaration && decl.id) {
          checkRouteHandler(decl.id.name, decl.id, decl);
        } else if (decl?.type === AST_NODE_TYPES.VariableDeclaration) {
          for (const d of decl.declarations) {
            if (d.id.type === AST_NODE_TYPES.Identifier) checkRouteHandler(d.id.name, d.id, d.init);
          }
        }
      },

      CallExpression(node) {
        // tRPC: publicProcedure.input(...).mutation(async ({ ctx, input }) => …)
        const trpc = publicMutationName(node, allAuthNames, sourceCode.getText.bind(sourceCode));
        if (trpc !== null) {
          context.report({ node: node.callee, messageId: 'publicMutation', data: { name: trpc } });
          return;
        }

        // router.use(protect) / router.use('/admin', protect) — blanket auth
        const blanket = getBlanketAuth(node, allAuthNames);
        if (blanket) {
          const routerName = getRouterObjectName(node);
          if (routerName) {
            recordBlanketAuth(routerName, blanket.prefix);
          }
          return;
        }

        // Check for: router.get('/path', handler) or app.post('/path', handler)
        if (!isRoute(node)) return;

        const callee = node.callee as TSESTree.MemberExpression;
        const method = (callee.property as TSESTree.Identifier).name;
        const args = node.arguments;

        // `router.route('/x').get(mw, handler)`: the path is in `.route()` and
        // every argument but the last is middleware. Otherwise the first
        // argument is the path.
        const chainPath = getRouteChainPath(callee.object);
        if (chainPath === undefined && args.length < 2) return;
        if (args.length < 1) return;
        const pathStr = chainPath === undefined ? getPathString(args[0]) : chainPath;

        // Skip routes covered by router-level auth registered earlier
        if (isCoveredByBlanketAuth(getRouterObjectName(node), pathStr)) return;

        // Skip public routes
        if (pathStr && isPublicRoute(pathStr)) return;

        // A router (not the app itself) in routes/health.js, routes/auth.ts, …
        const objectName = getRouterObjectName(node)?.toLowerCase();
        if (objectName && !['app', 'server', 'fastify'].includes(objectName) && isPublicRouterFile(filePath)) return;

        // Check if any argument between the path and the final handler is an
        // auth middleware. For Fastify this includes the route options object.
        const middlewareArgs = args.slice(chainPath === undefined ? 1 : 0, -1);
        const hasAuth = middlewareArgs.some((arg) => isAuthArg(arg));
        if (hasAuth) return;

        // A handler that reads `req.user` without checking it relies on auth
        // that already ran, typically where the router is mounted
        // (`app.use('/api/shop', protect, shopRouter)` in another file).
        const handler = args[args.length - 1];
        if (handlerReadsAuthenticatedUser(handler)) return;

        context.report({
          node,
          messageId: 'missingAuth',
          data: {
            method: method.toUpperCase(),
            path: pathStr || '<dynamic>',
          },
        });
      },
    };
  },
});

/**
 * Compile a user-supplied `internalPathPatterns` entry. An invalid regular
 * expression becomes an error that names the rule and option instead of a
 * bare SyntaxError from deep inside the lint run.
 */
function compileInternalPathPattern(pattern: string): RegExp {
  try {
    return new RegExp(pattern, 'i');
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(
      `ai-guard/require-auth-middleware: invalid regular expression in "internalPathPatterns": ${JSON.stringify(pattern)} (${reason})`,
    );
  }
}

/**
 * Receivers that register HTTP routes: `app`, `router`, `fastify`, `server`,
 * and names containing `router` or ending in `routes` (`adminRouter`,
 * `userRoutes`). Generic names such as `api` or `client` are excluded because
 * they are usually HTTP clients (`api.get('/users', config)`).
 */
function isRouterLikeName(name: string): boolean {
  const lower = name.toLowerCase();
  return (
    lower === 'app' ||
    lower === 'router' ||
    lower === 'fastify' ||
    lower === 'server' ||
    lower.includes('router') ||
    lower.endsWith('routes')
  );
}

function isRouteDefinition(node: TSESTree.CallExpression): boolean {
  if (node.callee.type !== AST_NODE_TYPES.MemberExpression) return false;
  if (node.callee.property.type !== AST_NODE_TYPES.Identifier) return false;

  const methodName = node.callee.property.name;
  if (!HTTP_METHODS.has(methodName)) return false;

  // The object should be a router/app-like identifier
  const obj = node.callee.object;
  if (obj.type === AST_NODE_TYPES.Identifier) {
    return isRouterLikeName(obj.name);
  }
  // Also handle: express.Router() chains
  if (obj.type === AST_NODE_TYPES.CallExpression) return isRouterProducingCall(obj);

  return false;
}

/**
 * Calls whose result registers routes: `Router()`, `express.Router()`,
 * `express()`, `app.route('/x')`, and route chains (`router.route('/x').get(h).post(h)`).
 * Any other call result is not a router: `createCache().get(key, fallback)`,
 * `axios.create().get(url, config)`.
 */
function isRouterProducingCall(call: TSESTree.CallExpression): boolean {
  const callee = call.callee;
  if (callee.type === AST_NODE_TYPES.Identifier) return callee.name === 'Router' || callee.name === 'express';
  if (callee.type !== AST_NODE_TYPES.MemberExpression || callee.property.type !== AST_NODE_TYPES.Identifier) return false;
  const method = callee.property.name;
  if (method === 'Router') return true;
  if (method === 'route') {
    const owner = callee.object;
    return (owner.type === AST_NODE_TYPES.Identifier && isRouterLikeName(owner.name)) ||
      (owner.type === AST_NODE_TYPES.CallExpression && isRouterProducingCall(owner));
  }
  // A chained route definition: app.route('/x').get(h).post(h)
  return HTTP_METHODS.has(method) && isRouteDefinition(call);
}

/**
 * For a route chain receiver (`router.route('/x')`, or `router.route('/x').get(h)`
 * when `.post()` is chained after it), the path given to `.route()`; `null` if
 * that path is dynamic; `undefined` when the receiver is not a route chain.
 */
function getRouteChainPath(receiver: TSESTree.Node): string | null | undefined {
  let current: TSESTree.Node = receiver;
  while (current.type === AST_NODE_TYPES.CallExpression && current.callee.type === AST_NODE_TYPES.MemberExpression) {
    const prop = current.callee.property;
    if (prop.type === AST_NODE_TYPES.Identifier && prop.name === 'route') {
      const first = current.arguments[0];
      return first ? getPathString(first) : null;
    }
    if (prop.type !== AST_NODE_TYPES.Identifier || !HTTP_METHODS.has(prop.name)) return undefined;
    current = current.callee.object;
  }
  return undefined;
}

/** Fastify lifecycle hooks that run before the handler and can enforce auth. */
const FASTIFY_AUTH_HOOKS = new Set(['onRequest', 'preParsing', 'preValidation', 'preHandler']);

/**
 * Detect router-level auth:
 *   router.use(protect)                                → { prefix: null }
 *   router.use('/admin', protect)                      → { prefix: '/admin' }
 *   fastify.addHook('onRequest', fastify.authenticate) → { prefix: null }
 */
function getBlanketAuth(
  node: TSESTree.CallExpression,
  authNames: Set<string>,
): { prefix: string | null } | null {
  if (node.callee.type !== AST_NODE_TYPES.MemberExpression) return null;
  if (node.callee.property.type !== AST_NODE_TYPES.Identifier) return null;
  const method = node.callee.property.name;

  if (method === 'use') {
    if (!node.arguments.some((arg) => isAuthMiddleware(arg, authNames))) return null;
    const first = node.arguments[0];
    // A dynamic mount path cannot be scoped — treat it as covering the router.
    return { prefix: first ? getPathString(first) : null };
  }

  if (method === 'addHook') {
    const [hookName, hookFn] = node.arguments;
    if (
      hookName?.type === AST_NODE_TYPES.Literal &&
      typeof hookName.value === 'string' &&
      FASTIFY_AUTH_HOOKS.has(hookName.value) &&
      hookFn &&
      isAuthMiddleware(hookFn, authNames)
    ) {
      return { prefix: null };
    }
  }

  return null;
}

/** Strip trailing slashes and Hono's `/*` so `/admin/`, `/admin/*` and `/admin` scope the same routes. */
function normalizeMountPrefix(prefix: string): string {
  return prefix.replace(/\/?\*$/, '').replace(/\/+$/, '');
}

/**
 * Extract the variable name of the router/app object from a call expression
 * like `router.use(...)` or `app.get(...)`.
 *
 * Returns the identifier name (e.g., "router", "app", "adminRouter") or null
 * if the object is not a simple identifier (e.g., `express.Router().get(...)`).
 *
 * This is used to associate router.use(auth) with subsequent route definitions
 * on the same router, preventing auth state from leaking across routers.
 */
function getRouterObjectName(node: TSESTree.CallExpression): string | null {
  if (node.callee.type !== AST_NODE_TYPES.MemberExpression) return null;
  const obj = node.callee.object;
  if (obj.type === AST_NODE_TYPES.Identifier) {
    return obj.name;
  }
  // express.Router().use(...) — no simple name to track
  return null;
}

/**
 * Recognize a member reference as auth middleware:
 *   fastify.authenticate, app.verifyToken → property name is an auth name
 *   passport.authenticate                 → dotted name is an auth name
 *   auth.required, authMiddleware.jwt     → object name is an auth name
 * `auth.optional`-style references are excluded: they let anonymous
 * requests through.
 */
function isAuthMemberReference(node: TSESTree.MemberExpression, authNames: Set<string>): boolean {
  if (node.computed || node.property.type !== AST_NODE_TYPES.Identifier) return false;
  const propertyName = node.property.name;
  if (authNames.has(propertyName) || looksLikeAuthName(propertyName)) return true;

  if (node.object.type !== AST_NODE_TYPES.Identifier) return false;
  const objectName = node.object.name;
  if (authNames.has(`${objectName}.${propertyName}`)) return true;
  return authNames.has(objectName) && propertyName !== 'optional';
}

function isAuthMiddleware(node: TSESTree.Node, authNames: Set<string>): boolean {
  // Direct identifier: protect, authenticate, authenticateToken, etc.
  if (node.type === AST_NODE_TYPES.Identifier) {
    return authNames.has(node.name) || looksLikeAuthName(node.name);
  }

  // Member reference: fastify.authenticate, auth.required
  if (node.type === AST_NODE_TYPES.MemberExpression) {
    return isAuthMemberReference(node, authNames);
  }

  // Middleware array: router.get('/x', [requireAuth, validate], handler)
  if (node.type === AST_NODE_TYPES.ArrayExpression) {
    return node.elements.some(
      (el) => el !== null && el.type !== AST_NODE_TYPES.SpreadElement && isAuthMiddleware(el, authNames),
    );
  }

  // Fastify-style options object: { preHandler: authenticate, onRequest: [fastify.authenticate] }
  if (node.type === AST_NODE_TYPES.ObjectExpression) {
    for (const prop of node.properties) {
      if (
        prop.type === AST_NODE_TYPES.Property &&
        prop.key.type === AST_NODE_TYPES.Identifier &&
        FASTIFY_AUTH_HOOKS.has(prop.key.name)
      ) {
        if (isAuthMiddleware(prop.value, authNames)) return true;
      }
    }
  }

  // Call expression: authenticate('jwt'), authorize('admin'), passport.authenticate('jwt')
  if (node.type === AST_NODE_TYPES.CallExpression) {
    if (node.callee.type === AST_NODE_TYPES.Identifier) {
      return authNames.has(node.callee.name) || looksLikeAuthName(node.callee.name);
    }
    if (node.callee.type === AST_NODE_TYPES.MemberExpression) {
      return isAuthMemberReference(node.callee, authNames);
    }
  }

  return false;
}

/** Words that name authentication or authorization on their own. */
const AUTH_WORDS = new Set([
  'auth', 'authn', 'authz', 'authed', 'authenticate', 'authenticated', 'authentication',
  'authorize', 'authorized', 'authorization', 'jwt', 'protect', 'protected',
]);
/** `verify|require|is|… + token|user|admin|role|…`: verifyJWT, requireAdmin, isLoggedIn. */
const GUARD_VERBS = new Set(['verify', 'validate', 'check', 'require', 'ensure', 'is', 'has', 'must']);
const GUARD_SUBJECTS = new Set([
  'token', 'jwt', 'session', 'user', 'login', 'logged', 'admin', 'role', 'roles',
  'permission', 'permissions', 'access', 'apikey', 'key', 'owner', 'scope', 'scopes', 'signed',
]);
/** Middleware that lets anonymous requests through (optionalAuth, softAuth). */
const PERMISSIVE_WORDS = new Set(['optional', 'maybe', 'soft', 'try']);

/**
 * Whether a middleware name says it enforces auth: authenticateToken,
 * verifyAccessToken, requireRole, restrictTo, adminOnly, withAuth, authGuard.
 * Words are split on camelCase and separators, so `getAuthors` and
 * `authorName` do not match.
 */
function looksLikeAuthName(name: string): boolean {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((w) => w.toLowerCase());
  if (words.length === 0 || words.some((w) => PERMISSIVE_WORDS.has(w))) return false;
  if (words.some((w) => AUTH_WORDS.has(w))) return true;
  if (words[0] === 'restrict') return true;
  if (words.includes('admin') && words.includes('only')) return true;
  return GUARD_VERBS.has(words[0]) && words.slice(1).some((w) => GUARD_SUBJECTS.has(w));
}

/**
 * Router files are mounted under their own name by convention
 * (`app.use('/api/health', require('./routes/health'))`), so a router in
 * `routes/health.js` or `routes/auth.routes.ts` serves public paths.
 */
function isPublicRouterFile(filePath: string): boolean {
  const base = filePath.split(/[/\\]/).pop() ?? '';
  const segment = base
    .replace(/\.[cm]?[jt]sx?$/i, '')
    .replace(/[.\-_]?(routes?|router|controller)$/i, '')
    .toLowerCase();
  return segment !== '' && PUBLIC_ROUTE_SEGMENTS.has(segment);
}

function getPathString(node: TSESTree.Node): string | null {
  if (node.type === AST_NODE_TYPES.Literal && typeof node.value === 'string') {
    return node.value;
  }
  if (node.type === AST_NODE_TYPES.TemplateLiteral) {
    if (node.expressions.length === 0 && node.quasis.length === 1) {
      return node.quasis[0].value.cooked ?? null;
    }
    if (node.quasis.length > 0) {
      return node.quasis[0].value.cooked ?? null;
    }
  }
  return null;
}

/**
 * Whether a route handler dereferences the authenticated user: `req.user._id`,
 * `req.user.id`, `request.user!.sub`, or destructures from `req.user`. A bare
 * `if (!req.user)` check does not count: that handler may be enforcing auth
 * itself, or may be public with optional auth.
 */
function handlerReadsAuthenticatedUser(handler: TSESTree.Node | undefined): boolean {
  if (
    !handler ||
    (handler.type !== AST_NODE_TYPES.ArrowFunctionExpression && handler.type !== AST_NODE_TYPES.FunctionExpression)
  ) {
    return false;
  }
  const reqParam = handler.params[0];
  if (!reqParam || reqParam.type !== AST_NODE_TYPES.Identifier) return false;
  const reqName = reqParam.name;
  let found = false;
  const visit = (node: TSESTree.Node | null | undefined, depth: number): void => {
    if (!node || found || depth > 60) return;
    if (
      node.type === AST_NODE_TYPES.MemberExpression &&
      !node.computed &&
      node.object.type === AST_NODE_TYPES.MemberExpression &&
      isReqUser(node.object, reqName)
    ) {
      found = true;
      return;
    }
    if (node.type === AST_NODE_TYPES.TSNonNullExpression && node.expression.type === AST_NODE_TYPES.MemberExpression && isReqUser(node.expression, reqName)) {
      found = true;
      return;
    }
    // Hono: c.get('jwtPayload'), c.get('user'), c.var.user
    if (isHonoUserRead(node, reqName)) {
      found = true;
      return;
    }
    if (
      node.type === AST_NODE_TYPES.VariableDeclarator &&
      node.id.type === AST_NODE_TYPES.ObjectPattern &&
      node.init?.type === AST_NODE_TYPES.MemberExpression &&
      isReqUser(node.init, reqName)
    ) {
      found = true;
      return;
    }
    for (const key of Object.keys(node) as (keyof typeof node)[]) {
      if (key === 'parent') continue;
      const value = node[key] as unknown;
      if (Array.isArray(value)) {
        for (const child of value) if (child && typeof child === 'object' && 'type' in child) visit(child as TSESTree.Node, depth + 1);
      } else if (value && typeof value === 'object' && 'type' in value) {
        visit(value as TSESTree.Node, depth + 1);
      }
    }
  };
  visit(handler.body, 0);
  return found;
}

/** `c.get('user')` / `c.get('jwtPayload')` / `c.var.session`: a value Hono auth middleware set. */
export function isHonoUserRead(node: TSESTree.Node, ctxName: string): boolean {
  if (
    node.type === AST_NODE_TYPES.CallExpression &&
    node.callee.type === AST_NODE_TYPES.MemberExpression &&
    !node.callee.computed &&
    node.callee.object.type === AST_NODE_TYPES.Identifier &&
    node.callee.object.name === ctxName &&
    node.callee.property.type === AST_NODE_TYPES.Identifier &&
    node.callee.property.name === 'get'
  ) {
    const key = node.arguments[0];
    return key?.type === AST_NODE_TYPES.Literal && typeof key.value === 'string' && HONO_USER_KEYS.has(key.value);
  }
  return (
    node.type === AST_NODE_TYPES.MemberExpression &&
    !node.computed &&
    node.property.type === AST_NODE_TYPES.Identifier &&
    HONO_USER_KEYS.has(node.property.name) &&
    node.object.type === AST_NODE_TYPES.MemberExpression &&
    !node.object.computed &&
    node.object.object.type === AST_NODE_TYPES.Identifier &&
    node.object.object.name === ctxName &&
    node.object.property.type === AST_NODE_TYPES.Identifier &&
    node.object.property.name === 'var'
  );
}

function isReqUser(node: TSESTree.MemberExpression, reqName: string): boolean {
  return (
    !node.computed &&
    node.object.type === AST_NODE_TYPES.Identifier &&
    node.object.name === reqName &&
    node.property.type === AST_NODE_TYPES.Identifier &&
    node.property.name === 'user'
  );
}

function isPublicRoute(pathStr: string): boolean {
  const trimmed = pathStr.trim();
  // Root and SPA fallbacks
  if (trimmed === '' || trimmed === '/' || trimmed === '*' || trimmed === '/*') return true;

  const withSlash = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  const rest = withSlash.replace(API_PREFIX_PATTERN, '');
  // `/api` or `/api/v1` on its own is an API index, not a known public route
  if (rest === '' || rest === '/') return false;

  const segments = rest.slice(1).split('/').map((seg) => seg.toLowerCase());
  if (segments.some((seg) => PUBLIC_ANYWHERE_SEGMENTS.has(seg))) return true;
  const firstSegment = segments[0];
  // favicon.ico → favicon, robots.txt → robots, openapi.json → openapi
  const baseName = firstSegment.replace(/\.[a-z0-9]+$/, '');
  // `/webhook-verification`, `/webhooks_stripe`: webhooks are verified by signature
  if (/^webhooks?[-_]/.test(firstSegment)) return true;
  return PUBLIC_ROUTE_SEGMENTS.has(firstSegment) || PUBLIC_ROUTE_SEGMENTS.has(baseName);
}

// ─── Hono ─────────────────────────────────────────────────────────────────────

/** Classes whose instances register routes like Express: `const api = new Hono()`. */
const HONO_CLASSES = new Set(['Hono', 'OpenAPIHono']);

/** Context keys Hono auth middleware sets: `c.get('jwtPayload')`, `c.get('user')`, `c.var.session`. */
const HONO_USER_KEYS = new Set(['user', 'jwtPayload', 'session', 'userId', 'auth', 'currentUser']);

// ─── Next.js App Router route handlers ────────────────────────────────────────

/** Route handler exports that change data. GET/HEAD/OPTIONS often serve public data. */
const NEXT_MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * The URL path of an App Router route handler (`app/api/users/[id]/route.ts`
 * → `/api/users/[id]`), without route groups and parallel-route slots; null
 * for any other file.
 */
function nextRoutePath(filePath: string): string | null {
  const posix = filePath.replace(/\\/g, '/');
  if (/\/node_modules\//.test(posix)) return null;
  const match = /(?:^|\/)app\/((?:[^/]+\/)*)route\.[cm]?[jt]sx?$/.exec(posix);
  if (!match) return null;
  const segments = match[1].split('/').filter((s) => s !== '' && !/^\(.*\)$/.test(s) && !s.startsWith('@'));
  return `/${segments.join('/')}`;
}

const MIDDLEWARE_FILE = /^(?:middleware|proxy)\.[cm]?[jt]s$/;
const middlewareCache = new Map<string, boolean>();

/**
 * Whether the Next.js project has a `middleware.ts` (Next.js 16: `proxy.ts`)
 * at its root or in `src/`. Its matcher may protect any route, which a rule
 * reading one file cannot check, so route handlers are then not reported.
 */
function hasNextMiddleware(filePath: string): boolean {
  let dir = path.dirname(path.resolve(filePath));
  const seen: string[] = [];
  let found = false;
  for (;;) {
    const cached = middlewareCache.get(dir);
    if (cached !== undefined) {
      found = cached;
      break;
    }
    seen.push(dir);
    if ([dir, path.join(dir, 'src')].some((d) => listDir(d).some((f) => MIDDLEWARE_FILE.test(f)))) {
      found = true;
      break;
    }
    const parent = path.dirname(dir);
    if (listDir(dir).includes('package.json') || parent === dir) break;
    dir = parent;
  }
  for (const d of seen) middlewareCache.set(d, found);
  return found;
}

function listDir(dir: string): string[] {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

/** Calls that look up the signed-in user: auth(), getServerSession(), currentUser(), supabase.auth.getUser(). */
const AUTH_LOOKUP_CALLS = new Set([
  'auth', 'currentUser', 'getServerSession', 'getServerAuthSession', 'getKindeServerSession', 'getIronSession',
  'withApiAuthRequired', 'getAccessToken', 'validateRequest', 'getAuth', 'protect',
]);
const AUTH_LOOKUP_PATTERN =
  /^(?:get|fetch|load|read|validate|verify|require|ensure|check|assert)(?:Server|Current|Auth|Logged[Ii]n|Signed[Ii]n|Session|Request)?(?:User|Session|Auth|Token|Claims|Viewer|Me|Principal|Identity|Account)(?:OrThrow|OrRedirect|FromRequest|FromCookies?|FromHeaders?)?$/;

function calleeName(call: TSESTree.CallExpression): string | null {
  const callee = call.callee;
  if (callee.type === AST_NODE_TYPES.Identifier) return callee.name;
  if (callee.type === AST_NODE_TYPES.MemberExpression && !callee.computed && callee.property.type === AST_NODE_TYPES.Identifier) {
    return callee.property.name;
  }
  return null;
}

function callNameIsAuthLookup(call: TSESTree.CallExpression): boolean {
  const name = calleeName(call);
  return name !== null && (AUTH_LOOKUP_CALLS.has(name) || AUTH_LOOKUP_PATTERN.test(name));
}

/**
 * Whether a handler body visibly checks who is calling: an auth lookup
 * (`await auth()`, `getServerSession(authOptions)`), an auth-named helper
 * (`requireAdmin()`, `verifyToken(req)`), or reading the Authorization or
 * API-key header (cron and machine-to-machine routes).
 */
function bodyHasAuthCheck(root: TSESTree.Node, authNames: Set<string>): boolean {
  let found = false;
  const visit = (node: TSESTree.Node, depth: number): void => {
    if (found || depth > 200) return;
    if (node.type === AST_NODE_TYPES.CallExpression) {
      const name = calleeName(node);
      if (callNameIsAuthLookup(node) || (name !== null && (authNames.has(name) || looksLikeAuthName(name)))) {
        found = true;
        return;
      }
    }
    if (node.type === AST_NODE_TYPES.Literal && typeof node.value === 'string' && /^(?:authorization|x-api-key|x-cron-secret)$/i.test(node.value)) {
      found = true;
      return;
    }
    for (const key of Object.keys(node) as (keyof typeof node)[]) {
      if (key === 'parent') continue;
      const value = node[key] as unknown;
      if (Array.isArray(value)) {
        for (const child of value) if (child && typeof child === 'object' && 'type' in child) visit(child as TSESTree.Node, depth + 1);
      } else if (value && typeof value === 'object' && 'type' in value) {
        visit(value as TSESTree.Node, depth + 1);
      }
    }
  };
  visit(root, 0);
  return found;
}

// ─── tRPC ─────────────────────────────────────────────────────────────────────

/** Procedure names that are public by purpose: login, signup, newsletter, contact form. */
const PUBLIC_MUTATION_WORDS = new Set([
  'login', 'logout', 'signin', 'signup', 'sign', 'register', 'forgot', 'reset', 'verify', 'confirm', 'otp', 'magic',
  'subscribe', 'unsubscribe', 'newsletter', 'waitlist', 'contact', 'feedback', 'track', 'webhook', 'auth', 'public',
]);

/** The resolver reads the session: `ctx.session`, `ctx.user?.id`, `({ ctx: { session } })`, `const { user } = ctx`. */
const READS_CTX_USER = /\bctx\s*\??\.\s*(?:session|user|userId|auth|clerk|currentUser)\b|\bctx\s*:\s*\{[^}]*\b(?:session|user|userId|auth)\b|\{[^}]*\b(?:session|user|userId|auth)\b[^}]*\}\s*=\s*ctx\b/;

/**
 * For `publicProcedure….mutation(resolver)` (or `t.procedure….mutation`)
 * with no auth middleware in the chain and no session read in the resolver,
 * the procedure's name; otherwise null.
 */
function publicMutationName(
  node: TSESTree.CallExpression,
  authNames: Set<string>,
  getText: (n: TSESTree.Node) => string,
): string | null {
  const callee = node.callee;
  if (callee.type !== AST_NODE_TYPES.MemberExpression || callee.property.type !== AST_NODE_TYPES.Identifier) return null;
  if (callee.property.name !== 'mutation') return null;

  // Walk the builder chain back to its root, looking for .use(authMiddleware)
  let current: TSESTree.Node = callee.object;
  while (current.type === AST_NODE_TYPES.CallExpression && current.callee.type === AST_NODE_TYPES.MemberExpression) {
    const prop = current.callee.property;
    if (prop.type === AST_NODE_TYPES.Identifier && prop.name === 'use' && current.arguments.some((a) => isAuthMiddleware(a, authNames))) {
      return null;
    }
    current = current.callee.object;
  }
  const isPublicRoot =
    (current.type === AST_NODE_TYPES.Identifier && current.name === 'publicProcedure') ||
    (current.type === AST_NODE_TYPES.MemberExpression &&
      !current.computed &&
      current.property.type === AST_NODE_TYPES.Identifier &&
      current.property.name === 'procedure' &&
      current.object.type === AST_NODE_TYPES.Identifier &&
      current.object.name === 't');
  if (!isPublicRoot) return null;

  const resolver = node.arguments[0];
  if (
    !resolver ||
    (resolver.type !== AST_NODE_TYPES.ArrowFunctionExpression && resolver.type !== AST_NODE_TYPES.FunctionExpression)
  ) {
    return null;
  }
  if (READS_CTX_USER.test(getText(resolver)) || bodyHasAuthCheck(resolver.body, authNames)) return null;

  const parent = node.parent;
  const name =
    parent?.type === AST_NODE_TYPES.Property && !parent.computed && parent.key.type === AST_NODE_TYPES.Identifier
      ? parent.key.name
      : null;
  if (name !== null) {
    const words = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/[^A-Za-z0-9]+/).map((w) => w.toLowerCase());
    if (words.some((w) => PUBLIC_MUTATION_WORDS.has(w))) return null;
  }
  return name ?? '<anonymous>';
}

export default requireAuthMiddleware;
