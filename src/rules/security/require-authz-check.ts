import { ESLintUtils, AST_NODE_TYPES } from '@typescript-eslint/utils';
import type { TSESTree } from '@typescript-eslint/utils';

const createRule = ESLintUtils.RuleCreator(
  (name) => `https://github.com/ai-guard-dev/eslint-plugin-ai-guard/blob/main/docs/rules/${name}.md`
);

const ROUTE_METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;
const AUTHZ_HELPER_NAMES = [
  'authorize',
  'authorise',
  'checkOwnership',
  'ensureOwner',
  'isOwner',
  'canAccess',
  'canModify',
  'hasAccess',
] as const;

/**
 * Middleware that checks a role, permission or ownership, not just a login:
 * `requireAdmin`, `requireRole('admin')`, `checkPermission(...)`, `authorize(...)`.
 */
const AUTHZ_MIDDLEWARE = /^(?:authori[sz]e\w*|(?:require|ensure|check|verify|has|is|only|restrict(?:To)?|can)\w*(?:admin|role|permission|owner|scope|staff|moderator|access))$/i;

/** Role fields read from the signed-in user: `req.user.isAdmin`, `req.user.role`. */
const USER_ROLE_FIELDS = new Set(['isadmin', 'admin', 'role', 'roles', 'permissions', 'isstaff', 'ismoderator', 'scopes']);

// ─── Context detection (shared with require-auth-middleware) ──────────────────
const ELECTRON_PATH_PATTERNS = [
  /[\\/]electron[\\/]/i, /[\\/]electron-main/i, /\bpreload\.js$/, /\bbackground\.js$/,
];
const INTERNAL_SCRIPT_PATTERNS = [
  /[\\/]scripts[\\/]/i, /[\\/]migrations?[\\/]/i, /[\\/]seeds?[\\/]/i,
  /[\\/]debug[\\/]/i, /\bseed\./i, /\bmigrat(?:e|ion)\./i, /\bsetup\./i,
];
function isElectronOrInternalFile(filePath: string): boolean {
  return (
    ELECTRON_PATH_PATTERNS.some((p) => p.test(filePath)) ||
    INTERNAL_SCRIPT_PATTERNS.some((p) => p.test(filePath))
  );
}

function isRouteRegistrationCall(node: TSESTree.CallExpression): boolean {
  if (
    node.callee.type !== AST_NODE_TYPES.MemberExpression ||
    node.callee.property.type !== AST_NODE_TYPES.Identifier
  ) {
    return false;
  }

  if (!ROUTE_METHODS.includes(node.callee.property.name as (typeof ROUTE_METHODS)[number])) {
    return false;
  }

  const firstArg = node.arguments[0];
  if (!firstArg) {
    return false;
  }

  return (
    (firstArg.type === AST_NODE_TYPES.Literal && typeof firstArg.value === 'string') ||
    (firstArg.type === AST_NODE_TYPES.TemplateLiteral && firstArg.expressions.length === 0)
  );
}

function getStaticPathArg(node: TSESTree.CallExpression): string | null {
  const firstArg = node.arguments[0];
  if (!firstArg) return null;

  if (firstArg.type === AST_NODE_TYPES.Literal && typeof firstArg.value === 'string') {
    return firstArg.value;
  }

  if (firstArg.type === AST_NODE_TYPES.TemplateLiteral && firstArg.expressions.length === 0) {
    return firstArg.quasis[0]?.value.cooked ?? null;
  }

  return null;
}

function getMemberPath(node: TSESTree.Node): string[] | null {
  if (node.type === AST_NODE_TYPES.Identifier) {
    return [node.name];
  }

  if (node.type !== AST_NODE_TYPES.MemberExpression || node.computed) {
    return null;
  }

  const objectPath = getMemberPath(node.object);
  if (!objectPath) {
    return null;
  }

  if (node.property.type !== AST_NODE_TYPES.Identifier) {
    return null;
  }

  return [...objectPath, node.property.name];
}

function hasPathPrefix(path: string[] | null, prefix: readonly string[]): boolean {
  if (!path || path.length < prefix.length) {
    return false;
  }

  for (let i = 0; i < prefix.length; i += 1) {
    if (path[i] !== prefix[i]) {
      return false;
    }
  }

  return true;
}

function isLikelyResourceIdPath(path: string[] | null): boolean {
  if (!path || path.length < 3) {
    return false;
  }

  if (!hasPathPrefix(path, ['req', 'params']) && !hasPathPrefix(path, ['req', 'body']) && !hasPathPrefix(path, ['req', 'query'])) {
    return false;
  }

  const last = path[path.length - 1].toLowerCase();
  return last === 'id' || last.endsWith('id');
}

const NO_USER_VARS: ReadonlySet<string> = new Set();

/** `req.user…`, or a variable holding the signed-in user (`const user = c.get('user')`). */
function isReqUserPath(path: string[] | null, userVars: ReadonlySet<string> = NO_USER_VARS): boolean {
  return hasPathPrefix(path, ['req', 'user']) || (path !== null && userVars.has(path[0]));
}

/** Context keys Hono auth middleware sets. */
const HONO_USER_KEYS = new Set(['user', 'jwtPayload', 'session', 'userId', 'auth', 'currentUser']);

/** Hono: `c.get('user')`, `c.get('jwtPayload')`, `c.var.user`. */
function isHonoUserRead(node: TSESTree.Node): boolean {
  if (
    node.type === AST_NODE_TYPES.CallExpression &&
    node.callee.type === AST_NODE_TYPES.MemberExpression &&
    !node.callee.computed &&
    node.callee.object.type === AST_NODE_TYPES.Identifier &&
    node.callee.property.type === AST_NODE_TYPES.Identifier &&
    node.callee.property.name === 'get'
  ) {
    const key = node.arguments[0];
    return key?.type === AST_NODE_TYPES.Literal && typeof key.value === 'string' && HONO_USER_KEYS.has(key.value);
  }
  const path = node.type === AST_NODE_TYPES.MemberExpression ? getMemberPath(node) : null;
  return path !== null && path.length === 3 && path[1] === 'var' && HONO_USER_KEYS.has(path[2]);
}

function mentionsReqUser(node: TSESTree.Node, userVars: ReadonlySet<string> = NO_USER_VARS): boolean {
  if (node.type === AST_NODE_TYPES.MemberExpression && isReqUserPath(getMemberPath(node), userVars)) return true;
  if (node.type === AST_NODE_TYPES.Identifier && userVars.has(node.name)) return true;
  if (isHonoUserRead(node)) return true;
  for (const [key, value] of Object.entries(node) as Array<[string, unknown]>) {
    if (key === 'parent') continue;
    const children = Array.isArray(value) ? value : [value];
    for (const child of children) {
      if (child && typeof child === 'object' && 'type' in child && mentionsReqUser(child as TSESTree.Node, userVars)) return true;
    }
  }
  return false;
}

/**
 * Variables that hold the signed-in user or its fields:
 * `const user = req.user`, `const user = c.get('user')`,
 * `const { sub } = c.get('jwtPayload')`.
 */
function collectUserVars(root: TSESTree.Node): Set<string> {
  const vars = new Set<string>();
  const visit = (node: TSESTree.Node): void => {
    if (node.type === AST_NODE_TYPES.VariableDeclarator && node.init) {
      let init: TSESTree.Node = node.init;
      if (init.type === AST_NODE_TYPES.AwaitExpression) init = init.argument;
      if (isHonoUserRead(init) || isReqUserPath(getMemberPath(init)) || isSessionLookup(init)) {
        if (node.id.type === AST_NODE_TYPES.Identifier) vars.add(node.id.name);
        if (node.id.type === AST_NODE_TYPES.ObjectPattern) {
          for (const p of node.id.properties) {
            if (p.type === AST_NODE_TYPES.Property && p.value.type === AST_NODE_TYPES.Identifier) vars.add(p.value.name);
          }
        }
      }
    }
    for (const [key, value] of Object.entries(node) as Array<[string, unknown]>) {
      if (key === 'parent') continue;
      const children = Array.isArray(value) ? value : [value];
      for (const child of children) if (child && typeof child === 'object' && 'type' in child) visit(child as TSESTree.Node);
    }
  };
  visit(root);
  return vars;
}

/** Calls that return the signed-in user or session: `auth()`, `getCurrentUser()`, `Consumer.getStytchSession(c)`. */
const SESSION_LOOKUP = /^(?:auth|currentUser|(?:get|fetch|load|require|verify|validate)\w*(?:User|Session|Auth|Claims|Identity|Principal|Viewer))$/;

function isSessionLookup(node: TSESTree.Node): boolean {
  if (node.type !== AST_NODE_TYPES.CallExpression) return false;
  const callee = node.callee;
  const name =
    callee.type === AST_NODE_TYPES.Identifier ? callee.name
      : callee.type === AST_NODE_TYPES.MemberExpression && !callee.computed && callee.property.type === AST_NODE_TYPES.Identifier ? callee.property.name
        : null;
  return name !== null && SESSION_LOOKUP.test(name);
}

/** Calls whose arguments are output, not a query: logging and sending the response. */
const OUTPUT_CALLS = new Set(['log', 'info', 'debug', 'warn', 'error', 'trace', 'json', 'send', 'render', 'text', 'html', 'body', 'write', 'end', 'status', 'redirect', 'sendStatus']);

/**
 * A call that receives the signed-in user's identity, scoping the operation to
 * that user: `db.post.delete({ where: { id, authorId: user.id } })`,
 * `Post.findOne({ _id: req.params.id, owner: req.user._id })`,
 * `todoService(env, user_id).delete(id)`.
 */
function isUserScopedCall(node: TSESTree.Node, userVars: ReadonlySet<string>): boolean {
  if (node.type !== AST_NODE_TYPES.CallExpression) return false;
  const callee = node.callee;
  const name =
    callee.type === AST_NODE_TYPES.Identifier ? callee.name
      : callee.type === AST_NODE_TYPES.MemberExpression && !callee.computed && callee.property.type === AST_NODE_TYPES.Identifier ? callee.property.name
        : null;
  if (name !== null && OUTPUT_CALLS.has(name)) return false;
  return node.arguments.some((arg) => mentionsReqUser(arg, userVars));
}

/** Hono: `c.req.param('id')`, `c.req.param('postId')`, or every param with `c.req.param()`. */
function isHonoResourceIdRead(node: TSESTree.Node): boolean {
  if (node.type !== AST_NODE_TYPES.CallExpression) return false;
  const path = getMemberPath(node.callee);
  if (!path || path.length < 3 || path[path.length - 2] !== 'req' || path[path.length - 1] !== 'param') return false;
  const key = node.arguments[0];
  if (!key) return true;
  return key.type === AST_NODE_TYPES.Literal && typeof key.value === 'string' && /id$/i.test(key.value);
}

/** Name of a middleware argument: `requireAdmin` or `requireRole('admin')`. */
function middlewareName(node: TSESTree.Node): string | null {
  if (node.type === AST_NODE_TYPES.Identifier) return node.name;
  if (node.type === AST_NODE_TYPES.CallExpression) return middlewareName(node.callee);
  if (node.type === AST_NODE_TYPES.MemberExpression && node.property.type === AST_NODE_TYPES.Identifier) return node.property.name;
  return null;
}

function containsAuthorizationHelper(node: TSESTree.Node): boolean {
  if (
    node.type === AST_NODE_TYPES.CallExpression &&
    ((node.callee.type === AST_NODE_TYPES.Identifier &&
      AUTHZ_HELPER_NAMES.includes(node.callee.name as (typeof AUTHZ_HELPER_NAMES)[number])) ||
      (node.callee.type === AST_NODE_TYPES.MemberExpression &&
        node.callee.property.type === AST_NODE_TYPES.Identifier &&
        AUTHZ_HELPER_NAMES.includes(node.callee.property.name as (typeof AUTHZ_HELPER_NAMES)[number])))
  ) {
    return true;
  }

  const entries = Object.entries(node) as Array<[string, unknown]>;
  for (const [key, value] of entries) {
    if (key === 'parent') continue;

    if (Array.isArray(value)) {
      for (const child of value) {
        if (child && typeof child === 'object' && 'type' in child) {
          if (containsAuthorizationHelper(child as TSESTree.Node)) return true;
        }
      }
      continue;
    }

    if (value && typeof value === 'object' && 'type' in value) {
      if (containsAuthorizationHelper(value as TSESTree.Node)) return true;
    }
  }

  return false;
}

function collectBodySignals(node: TSESTree.Node): { hasResourceIdAccess: boolean; hasOwnershipCheck: boolean } {
  let hasResourceIdAccess = false;
  let hasOwnershipCheck = false;
  const userVars = collectUserVars(node);

  const walk = (current: TSESTree.Node): void => {
    if (isHonoResourceIdRead(current)) {
      hasResourceIdAccess = true;
    }
    if (isUserScopedCall(current, userVars)) {
      hasOwnershipCheck = true;
    }
    // const { id } = req.params; const { postId } = req.body
    if (
      current.type === AST_NODE_TYPES.VariableDeclarator &&
      current.id.type === AST_NODE_TYPES.ObjectPattern &&
      current.init
    ) {
      const path = getMemberPath(current.init.type === AST_NODE_TYPES.AwaitExpression ? current.init.argument : current.init);
      if (
        path !== null && path.length === 2 && path[0] === 'req' && ['params', 'body', 'query'].includes(path[1]) &&
        current.id.properties.some((p) => p.type === AST_NODE_TYPES.Property && !p.computed && p.key.type === AST_NODE_TYPES.Identifier && /id$/i.test(p.key.name))
      ) {
        hasResourceIdAccess = true;
      }
    }

    if (
      current.type === AST_NODE_TYPES.BinaryExpression &&
      ['===', '==', '!==', '!='].includes(current.operator)
    ) {
      const leftPath = getMemberPath(current.left);
      const rightPath = getMemberPath(current.right);

      const leftIsUser = isReqUserPath(leftPath, userVars);
      const rightIsUser = isReqUserPath(rightPath, userVars);
      const leftIsResource = isLikelyResourceIdPath(leftPath);
      const rightIsResource = isLikelyResourceIdPath(rightPath);

      if ((leftIsUser && rightIsResource) || (rightIsUser && leftIsResource)) {
        hasOwnershipCheck = true;
      }
      // `resource.ownerId.toString() === req.user._id.toString()`, `req.user.isAdmin === true`
      if (mentionsReqUser(current.left, userVars) !== mentionsReqUser(current.right, userVars)) {
        hasOwnershipCheck = true;
      }
    }

    if (current.type === AST_NODE_TYPES.MemberExpression) {
      const path = getMemberPath(current);
      if (isLikelyResourceIdPath(path)) {
        hasResourceIdAccess = true;
      }
      if (path && isReqUserPath(path) && path.length === 3 && USER_ROLE_FIELDS.has(path[2].toLowerCase())) {
        hasOwnershipCheck = true;
      }
    }

    if (containsAuthorizationHelper(current)) {
      hasOwnershipCheck = true;
    }

    const entries = Object.entries(current) as Array<[string, unknown]>;
    for (const [key, value] of entries) {
      if (key === 'parent') continue;

      if (Array.isArray(value)) {
        for (const child of value) {
          if (child && typeof child === 'object' && 'type' in child) {
            walk(child as TSESTree.Node);
          }
        }
        continue;
      }

      if (value && typeof value === 'object' && 'type' in value) {
        walk(value as TSESTree.Node);
      }
    }
  };

  walk(node);

  // An id that is only echoed back (`c.text('Your ID is ' + id)`) reads no
  // resource. Require it to reach a query, loader or service call.
  return { hasResourceIdAccess: hasResourceIdAccess && idReachesQuery(node), hasOwnershipCheck };
}

/** `req.params.id`, `req.body.postId`, `c.req.param('id')`, or a variable holding one. */
function mentionsResourceId(node: TSESTree.Node, idVars: ReadonlySet<string>): boolean {
  if (isHonoResourceIdRead(node)) return true;
  if (node.type === AST_NODE_TYPES.MemberExpression && isLikelyResourceIdPath(getMemberPath(node))) return true;
  if (node.type === AST_NODE_TYPES.Identifier && idVars.has(node.name)) return true;
  for (const [key, value] of Object.entries(node) as Array<[string, unknown]>) {
    if (key === 'parent') continue;
    const children = Array.isArray(value) ? value : [value];
    for (const child of children) {
      if (child && typeof child === 'object' && 'type' in child && mentionsResourceId(child as TSESTree.Node, idVars)) return true;
    }
  }
  return false;
}

/**
 * Whether a resource id reaches a call that is not output: `getPost(id)`,
 * `db.post.delete({ where: { id } })`, `Post.findById(req.params.id)`.
 * Ids are followed through variables (`const id = c.req.param('id')`,
 * `const { id } = req.params`).
 */
function idReachesQuery(root: TSESTree.Node): boolean {
  const idVars = new Set<string>();
  const collect = (node: TSESTree.Node): void => {
    if (node.type === AST_NODE_TYPES.VariableDeclarator && node.init) {
      let init: TSESTree.Node = node.init;
      if (init.type === AST_NODE_TYPES.AwaitExpression) init = init.argument;
      const path = getMemberPath(init);
      const wholeParams = (path !== null && path.length === 2 && path[0] === 'req' && ['params', 'body', 'query'].includes(path[1])) ||
        (init.type === AST_NODE_TYPES.CallExpression && isHonoResourceIdRead(init) && init.arguments.length === 0);
      if (node.id.type === AST_NODE_TYPES.Identifier && mentionsResourceId(init, idVars)) idVars.add(node.id.name);
      if (node.id.type === AST_NODE_TYPES.ObjectPattern && wholeParams) {
        for (const p of node.id.properties) {
          if (p.type === AST_NODE_TYPES.Property && p.value.type === AST_NODE_TYPES.Identifier && /id$/i.test(p.value.name)) idVars.add(p.value.name);
        }
      }
    }
    for (const [key, value] of Object.entries(node) as Array<[string, unknown]>) {
      if (key === 'parent') continue;
      const children = Array.isArray(value) ? value : [value];
      for (const child of children) if (child && typeof child === 'object' && 'type' in child) collect(child as TSESTree.Node);
    }
  };
  collect(root);

  let found = false;
  const visit = (node: TSESTree.Node): void => {
    if (found) return;
    if (
      (node.type === AST_NODE_TYPES.CallExpression || node.type === AST_NODE_TYPES.NewExpression) &&
      !isHonoResourceIdRead(node) &&
      !isOutputCall(node) &&
      node.arguments.some((arg) => mentionsResourceId(arg, idVars))
    ) {
      found = true;
      return;
    }
    // Indexing a collection by the id: posts[req.params.id]
    if (node.type === AST_NODE_TYPES.MemberExpression && node.computed && mentionsResourceId(node.property, idVars)) {
      found = true;
      return;
    }
    for (const [key, value] of Object.entries(node) as Array<[string, unknown]>) {
      if (key === 'parent') continue;
      const children = Array.isArray(value) ? value : [value];
      for (const child of children) if (child && typeof child === 'object' && 'type' in child) visit(child as TSESTree.Node);
    }
  };
  visit(root);
  return found;
}

function isOutputCall(node: TSESTree.CallExpression | TSESTree.NewExpression): boolean {
  const callee = node.callee;
  const name =
    callee.type === AST_NODE_TYPES.Identifier ? callee.name
      : callee.type === AST_NODE_TYPES.MemberExpression && !callee.computed && callee.property.type === AST_NODE_TYPES.Identifier ? callee.property.name
        : null;
  return name !== null && OUTPUT_CALLS.has(name);
}

export const requireAuthzCheck = createRule({
  name: 'require-authz-check',
  meta: {
    type: 'suggestion',
    docs: {
      description:
        'Require a visible authorization/ownership check when route handlers access resource identifiers (e.g., req.params.id). AI tools often add auth middleware but forget per-resource authorization checks.',
    },
    fixable: undefined,
    schema: [],
    messages: {
      missingAuthz:
        'Handler accesses resource identifiers (e.g., req.params.id, c.req.param(\'id\')) without a visible authorization check. Load the resource and compare its owner with the signed-in user before returning or changing it (`if (post.authorId !== req.user.id) return res.sendStatus(403)`), or add role middleware such as `requireRole(\'admin\')`.',
    },
  },
  defaultOptions: [],
  create(context) {
    // Suppress in Electron/internal files — auth is not relevant in these contexts
    const filePath = context.filename ?? context.getFilename?.() ?? '';
    if (isElectronOrInternalFile(filePath)) return {};

    return {
      CallExpression(node) {
        if (!isRouteRegistrationCall(node)) {
          return;
        }

        const routePath = getStaticPathArg(node);
        const hasRouteIdParam = typeof routePath === 'string' && routePath.includes(':');

        // Middleware listed on the route, including arrays spread in (`...manage`).
        const middleware: TSESTree.Node[] = [];
        for (const arg of node.arguments.slice(1)) {
          const target = arg.type === AST_NODE_TYPES.SpreadElement ? arg.argument : arg;
          if (target.type === AST_NODE_TYPES.ArrayExpression) {
            for (const el of target.elements) if (el && el.type !== AST_NODE_TYPES.SpreadElement) middleware.push(el);
            continue;
          }
          if (target.type === AST_NODE_TYPES.Identifier) {
            const variable = context.sourceCode.getScope(node).references.find((r) => r.identifier === target)?.resolved;
            const def = variable?.defs[0]?.node;
            if (def?.type === AST_NODE_TYPES.VariableDeclarator && def.init?.type === AST_NODE_TYPES.ArrayExpression) {
              for (const el of def.init.elements) if (el && el.type !== AST_NODE_TYPES.SpreadElement) middleware.push(el);
              continue;
            }
          }
          middleware.push(target);
        }
        if (middleware.some((m) => AUTHZ_MIDDLEWARE.test(middlewareName(m) ?? ''))) return;

        for (const arg of node.arguments) {
          if (
            arg.type !== AST_NODE_TYPES.FunctionExpression &&
            arg.type !== AST_NODE_TYPES.ArrowFunctionExpression
          ) {
            continue;
          }

          if (arg.body.type !== AST_NODE_TYPES.BlockStatement) {
            continue;
          }

          const signals = collectBodySignals(arg.body);
          const isSensitive = hasRouteIdParam && signals.hasResourceIdAccess;

          if (isSensitive && !signals.hasOwnershipCheck) {
            context.report({
              node: arg,
              messageId: 'missingAuthz',
            });
          }
        }
      },
    };
  },
});

export default requireAuthzCheck;
