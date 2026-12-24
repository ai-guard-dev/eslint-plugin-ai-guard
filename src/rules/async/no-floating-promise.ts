import { ESLintUtils, AST_NODE_TYPES } from '@typescript-eslint/utils';
import type { TSESLint, TSESTree } from '@typescript-eslint/utils';

const createRule = ESLintUtils.RuleCreator(
  (name) => `https://github.com/ai-guard-dev/eslint-plugin-ai-guard/blob/main/docs/rules/${name}.md`
);

const KNOWN_PROMISE_FACTORIES = new Set([
  'fetch',
]);

const PROMISE_STATIC_METHODS = new Set([
  'resolve',
  'reject',
  'all',
  'allSettled',
  'race',
  'any',
]);

interface TypeCheckerLike {
  getTypeAtLocation(node: unknown): unknown;
  typeToString(type: unknown): string;
  getPromisedTypeOfPromise?(type: unknown): unknown;
}

interface ProgramLike {
  getTypeChecker(): TypeCheckerLike;
}

interface ParserServicesLike {
  program?: ProgramLike;
  esTreeNodeToTSNodeMap?: {
    get(node: TSESTree.Node): unknown;
  };
}

interface VariableLike {
  name: string;
  defs?: Array<{ type?: string; node?: TSESTree.Node }>;
}

interface ScopeLike {
  upper: ScopeLike | null;
  set?: Map<string, VariableLike>;
  variables?: VariableLike[];
}

interface AsyncBindingInfo {
  isAsync: boolean;
  hasInternalErrorHandling: boolean;
}

function isAstNode(value: unknown): value is TSESTree.Node {
  return typeof value === 'object' && value !== null && 'type' in value;
}

function nodeHasCatchClause(node: TSESTree.Node): boolean {
  // Found a try/catch at this level
  if (node.type === AST_NODE_TYPES.TryStatement && !!node.handler) {
    return true;
  }

  // Do not traverse into nested function bodies — a try/catch inside a
  // nested function does NOT provide error handling for the enclosing
  // function's floating promise. This mirrors the nested-function boundary
  // behavior used by containsAwaitExpression() in no-async-without-await.
  if (
    node.type === AST_NODE_TYPES.FunctionDeclaration ||
    node.type === AST_NODE_TYPES.FunctionExpression ||
    node.type === AST_NODE_TYPES.ArrowFunctionExpression
  ) {
    return false;
  }

  for (const [key, value] of Object.entries(node as unknown as Record<string, unknown>)) {
    if (key === 'parent') continue;

    if (Array.isArray(value)) {
      for (const item of value) {
        if (isAstNode(item) && nodeHasCatchClause(item)) {
          return true;
        }
      }
      continue;
    }

    if (isAstNode(value) && nodeHasCatchClause(value)) {
      return true;
    }
  }

  return false;
}

/**
 * Check if a CallExpression's callee is known async via local declarations.
 */
function isAsyncFunctionLike(node: TSESTree.Node | undefined): boolean {
  if (!node) return false;
  if (node.type === AST_NODE_TYPES.FunctionDeclaration) {
    return node.async;
  }
  if (
    node.type === AST_NODE_TYPES.FunctionExpression ||
    node.type === AST_NODE_TYPES.ArrowFunctionExpression
  ) {
    return node.async;
  }
  if (
    node.type === AST_NODE_TYPES.VariableDeclarator &&
    node.init &&
    (node.init.type === AST_NODE_TYPES.FunctionExpression ||
      node.init.type === AST_NODE_TYPES.ArrowFunctionExpression)
  ) {
    return node.init.async;
  }
  return false;
}

function getAsyncBindingInfo(node: TSESTree.Node | undefined): AsyncBindingInfo {
  if (!node) {
    return { isAsync: false, hasInternalErrorHandling: false };
  }

  if (node.type === AST_NODE_TYPES.FunctionDeclaration) {
    return {
      isAsync: node.async,
      hasInternalErrorHandling: node.body ? nodeHasCatchClause(node.body) : false,
    };
  }

  if (
    node.type === AST_NODE_TYPES.FunctionExpression ||
    node.type === AST_NODE_TYPES.ArrowFunctionExpression
  ) {
    return {
      isAsync: node.async,
      hasInternalErrorHandling:
        node.body.type === AST_NODE_TYPES.BlockStatement
          ? nodeHasCatchClause(node.body)
          : false,
    };
  }

  if (
    node.type === AST_NODE_TYPES.VariableDeclarator &&
    node.init &&
    (node.init.type === AST_NODE_TYPES.FunctionExpression ||
      node.init.type === AST_NODE_TYPES.ArrowFunctionExpression)
  ) {
    return {
      isAsync: node.init.async,
      hasInternalErrorHandling:
        node.init.body.type === AST_NODE_TYPES.BlockStatement
          ? nodeHasCatchClause(node.init.body)
          : false,
    };
  }

  return { isAsync: false, hasInternalErrorHandling: false };
}

function findVariableInScope(scope: ScopeLike, name: string): VariableLike | null {
  const fromMap = scope.set?.get(name);
  if (fromMap) {
    return fromMap;
  }

  if (scope.variables) {
    const fromArray = scope.variables.find((v) => v.name === name);
    if (fromArray) {
      return fromArray;
    }
  }

  return null;
}

function isIdentifierBoundToAsyncFunction(
  identifier: TSESTree.Identifier,
  context: Readonly<Parameters<ReturnType<typeof createRule>['create']>[0]>,
): AsyncBindingInfo {
  let scope = context.sourceCode.getScope(identifier) as unknown as ScopeLike | null;

  while (scope) {
    const variable = findVariableInScope(scope, identifier.name);
    if (variable) {
      // Only function and variable definitions can bind an async function. A
      // parameter's definition node is its enclosing function, so without this
      // a callback parameter of an async function looked async itself.
      const defs = (variable.defs ?? []).filter((d) => d.type === 'FunctionName' || d.type === 'Variable');
      for (const def of defs) {
        const info = getAsyncBindingInfo(def.node);
        if (info.isAsync) {
          return info;
        }
      }

      if ((variable.defs ?? []).length === 0 && isAsyncFunctionLike(variable as unknown as TSESTree.Node)) {
        return getAsyncBindingInfo(variable as unknown as TSESTree.Node);
      }

      return { isAsync: false, hasInternalErrorHandling: false };
    }
    scope = scope.upper;
  }

  return { isAsync: false, hasInternalErrorHandling: false };
}

function isLocallyAsyncCallee(
  node: TSESTree.CallExpression,
  context: Readonly<Parameters<ReturnType<typeof createRule>['create']>[0]>,
): AsyncBindingInfo {
  if (node.callee.type === AST_NODE_TYPES.Identifier) {
    const info = isIdentifierBoundToAsyncFunction(node.callee, context);
    if (info.isAsync) {
      return info;
    }
  }

  if (
    (node.callee.type === AST_NODE_TYPES.FunctionExpression ||
      node.callee.type === AST_NODE_TYPES.ArrowFunctionExpression) &&
    node.callee.async
  ) {
    return {
      isAsync: true,
      hasInternalErrorHandling:
        node.callee.body.type === AST_NODE_TYPES.BlockStatement
          ? nodeHasCatchClause(node.callee.body)
          : false,
    };
  }

  return { isAsync: false, hasInternalErrorHandling: false };
}

const PLAIN_RETURN_TYPES = new Set<string>([
  AST_NODE_TYPES.TSVoidKeyword, AST_NODE_TYPES.TSNumberKeyword, AST_NODE_TYPES.TSStringKeyword,
  AST_NODE_TYPES.TSBooleanKeyword, AST_NODE_TYPES.TSUndefinedKeyword, AST_NODE_TYPES.TSNullKeyword,
]);

const PLAIN_VALUES = new Set<string>([
  AST_NODE_TYPES.Literal, AST_NODE_TYPES.TemplateLiteral, AST_NODE_TYPES.BinaryExpression,
  AST_NODE_TYPES.UnaryExpression, AST_NODE_TYPES.UpdateExpression, AST_NODE_TYPES.ArrayExpression,
  AST_NODE_TYPES.ObjectExpression,
]);

/** Return statements of a function body, not of functions nested in it. */
function returnStatements(node: TSESTree.Node): TSESTree.ReturnStatement[] {
  if (node.type === AST_NODE_TYPES.ReturnStatement) return [node];
  if (/Function/.test(node.type) || node.type === AST_NODE_TYPES.ClassBody) return [];
  return Object.entries(node)
    .filter(([key]) => key !== 'parent')
    .flatMap(([, value]: [string, unknown]) => (Array.isArray(value) ? value : [value]))
    .filter(isAstNode)
    .flatMap(returnStatements);
}

/** A local function that clearly returns no promise. Anything unclear (it returns a call, say) is not. */
function isPlainFunction(def: TSESTree.Node | undefined): boolean {
  const fn = def?.type === AST_NODE_TYPES.VariableDeclarator ? def.init : def;
  if (
    fn?.type !== AST_NODE_TYPES.FunctionDeclaration &&
    fn?.type !== AST_NODE_TYPES.FunctionExpression &&
    fn?.type !== AST_NODE_TYPES.ArrowFunctionExpression
  ) return false;
  if (fn.async || fn.generator) return false;
  if (fn.returnType) return PLAIN_RETURN_TYPES.has(fn.returnType.typeAnnotation.type);
  if (fn.body.type !== AST_NODE_TYPES.BlockStatement) return PLAIN_VALUES.has(fn.body.type);
  return fn.body.body.flatMap(returnStatements).every((r) => r.argument === null || PLAIN_VALUES.has(r.argument.type));
}

/**
 * The name is a local function that returns no promise: `function fetch(id) { return id * 2; }`.
 * An imported or injected `fetch` (node-fetch, SvelteKit's `load({ fetch })`) still counts as the real one.
 */
function isShadowedByPlainFunction(identifier: TSESTree.Identifier, context: Ctx): boolean {
  let scope = context.sourceCode.getScope(identifier) as unknown as ScopeLike | null;
  for (; scope; scope = scope.upper) {
    const defs = findVariableInScope(scope, identifier.name)?.defs ?? [];
    if (defs.length > 0) return defs.every((d) => (d.type === 'FunctionName' || d.type === 'Variable') && isPlainFunction(d.node));
  }
  return false;
}

function isKnownPromiseFactoryCall(node: TSESTree.CallExpression, context: Ctx): boolean {
  if (node.callee.type === AST_NODE_TYPES.Identifier) {
    return KNOWN_PROMISE_FACTORIES.has(node.callee.name) && !isShadowedByPlainFunction(node.callee, context);
  }

  if (
    node.callee.type === AST_NODE_TYPES.MemberExpression &&
    node.callee.object.type === AST_NODE_TYPES.Identifier &&
    node.callee.object.name === 'Promise' &&
    node.callee.property.type === AST_NODE_TYPES.Identifier
  ) {
    return PROMISE_STATIC_METHODS.has(node.callee.property.name);
  }

  return false;
}

// ─── Well-known async SDKs ──────────────────────────────────────────────────
// Without type information the rule cannot see that `prisma.user.create()`
// returns a promise. These clients are recognised by name (`prisma`, `stripe`,
// `this.openai`) or by their construction (`const db = new PrismaClient()`),
// and only their async method names count, so other objects are unaffected.

interface SdkSpec {
  /** Method names that return a promise. */
  methods: ReadonlySet<string>;
  /** Fewest property accesses between the client and the method (`prisma.user.create` = 2). */
  minDepth: number;
  /** Methods called directly on the client (`prisma.$transaction`). */
  direct?: ReadonlySet<string>;
}

const PRISMA: SdkSpec = {
  methods: new Set([
    'findMany', 'findUnique', 'findUniqueOrThrow', 'findFirst', 'findFirstOrThrow', 'create', 'createMany',
    'createManyAndReturn', 'update', 'updateMany', 'upsert', 'delete', 'deleteMany', 'count', 'aggregate', 'groupBy',
  ]),
  minDepth: 2,
  direct: new Set(['$transaction', '$executeRaw', '$executeRawUnsafe', '$queryRaw', '$queryRawUnsafe', '$connect', '$disconnect']),
};
const AXIOS: SdkSpec = {
  methods: new Set(['get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'request', 'postForm', 'putForm', 'patchForm']),
  minDepth: 1,
};
const STRIPE: SdkSpec = {
  methods: new Set(['create', 'retrieve', 'update', 'list', 'del', 'cancel', 'confirm', 'capture', 'search', 'pay', 'finalizeInvoice', 'sendInvoice', 'attach', 'detach', 'createLoginLink', 'constructEventAsync']),
  minDepth: 2,
};
const OPENAI: SdkSpec = {
  methods: new Set(['create', 'retrieve', 'list', 'del', 'delete', 'update', 'cancel', 'generate', 'edit', 'parse', 'createVariation']),
  minDepth: 2,
};
const ANTHROPIC: SdkSpec = {
  methods: new Set(['create', 'countTokens', 'retrieve', 'list', 'delete', 'cancel', 'parse', 'results']),
  minDepth: 2,
};

/** Client names that by convention hold one of these SDKs. */
const SDK_BY_NAME: ReadonlyMap<string, SdkSpec> = new Map([
  ['prisma', PRISMA],
  ['axios', AXIOS],
  ['stripe', STRIPE],
  ['openai', OPENAI],
  ['anthropic', ANTHROPIC],
]);

/** `new X()` that creates one of these clients. */
const SDK_BY_CLASS: ReadonlyMap<string, SdkSpec> = new Map([
  ['PrismaClient', PRISMA],
  ['Stripe', STRIPE],
  ['OpenAI', OPENAI],
  ['AzureOpenAI', OPENAI],
  ['Anthropic', ANTHROPIC],
  ['AnthropicBedrock', ANTHROPIC],
  ['AnthropicVertex', ANTHROPIC],
]);

/** Modules whose every exported function returns a promise. */
const PROMISE_MODULES = new Set(['fs/promises', 'node:fs/promises', 'timers/promises', 'node:timers/promises', 'dns/promises', 'node:dns/promises', 'stream/promises', 'node:stream/promises', 'readline/promises', 'node:readline/promises']);

interface DefLike { type?: string; node?: TSESTree.Node & { parent?: TSESTree.Node } }

/** The definition of `name` visible at `node`, if any. */
function findDefs(node: TSESTree.Node, name: string, context: Ctx): DefLike[] | null {
  let scope = context.sourceCode.getScope(node) as unknown as ScopeLike | null;
  while (scope) {
    const variable = findVariableInScope(scope, name);
    if (variable) return (variable.defs ?? []) as DefLike[];
    scope = scope.upper;
  }
  return null;
}

/** Module an identifier is imported from, or null. */
function importSource(defs: DefLike[] | null): string | null {
  const def = defs?.find((d) => d.type === 'ImportBinding');
  const decl = def?.node?.parent;
  return decl?.type === AST_NODE_TYPES.ImportDeclaration ? String(decl.source.value) : null;
}

/** The SDK a client expression (`prisma`, `this.stripe`, `db` from `new PrismaClient()`) refers to. */
function sdkForClient(client: TSESTree.Node, context: Ctx): SdkSpec | null {
  const node = unwrap(client);
  if (
    node.type === AST_NODE_TYPES.MemberExpression &&
    !node.computed &&
    node.object.type === AST_NODE_TYPES.ThisExpression &&
    node.property.type === AST_NODE_TYPES.Identifier
  ) {
    return SDK_BY_NAME.get(node.property.name) ?? null;
  }
  if (node.type !== AST_NODE_TYPES.Identifier) return null;
  const defs = findDefs(node, node.name, context);
  // A parameter or catch binding named `prisma` could be anything; only trust
  // the name for imports, module variables and unresolved globals.
  if (defs?.some((d) => d.type === 'Parameter' || d.type === 'CatchClause')) return null;
  const declarator = defs?.find((d) => d.type === 'Variable')?.node;
  if (declarator?.type === AST_NODE_TYPES.VariableDeclarator && declarator.init) {
    const init = unwrap(declarator.init);
    if (init.type === AST_NODE_TYPES.NewExpression && init.callee.type === AST_NODE_TYPES.Identifier) {
      const byClass = SDK_BY_CLASS.get(init.callee.name);
      if (byClass) return byClass;
    }
    // const api = axios.create({ baseURL })
    if (
      init.type === AST_NODE_TYPES.CallExpression &&
      init.callee.type === AST_NODE_TYPES.MemberExpression &&
      init.callee.object.type === AST_NODE_TYPES.Identifier &&
      init.callee.object.name === 'axios' &&
      init.callee.property.type === AST_NODE_TYPES.Identifier &&
      init.callee.property.name === 'create'
    ) {
      return AXIOS;
    }
  }
  return SDK_BY_NAME.get(node.name) ?? null;
}

/**
 * A call into a well-known async SDK: `prisma.user.create()`,
 * `axios.get()`, `stripe.customers.create()`, `openai.chat.completions.create()`,
 * `anthropic.messages.create()`, or any function from `fs/promises`.
 */
function isKnownSdkAsyncCall(node: TSESTree.CallExpression, context: Ctx): boolean {
  const callee = unwrap(node.callee);

  // axios(config) / a function imported from fs/promises
  if (callee.type === AST_NODE_TYPES.Identifier) {
    const defs = findDefs(callee, callee.name, context);
    const source = importSource(defs);
    if (source !== null && PROMISE_MODULES.has(source)) return true;
    return source === 'axios';
  }

  if (callee.type !== AST_NODE_TYPES.MemberExpression || callee.computed) return false;
  if (callee.property.type !== AST_NODE_TYPES.Identifier) return false;
  const method = callee.property.name;

  // Walk to the client: prisma.user.create → client `prisma`, depth 2
  let client: TSESTree.Node = unwrap(callee.object);
  let depth = 1;
  while (
    client.type === AST_NODE_TYPES.MemberExpression &&
    !client.computed &&
    client.object.type !== AST_NODE_TYPES.ThisExpression
  ) {
    client = unwrap(client.object);
    depth++;
  }

  // fsp.writeFile(...) where fsp is imported from fs/promises
  if (depth === 1 && client.type === AST_NODE_TYPES.Identifier) {
    const source = importSource(findDefs(client, client.name, context));
    if (source !== null && PROMISE_MODULES.has(source)) return true;
  }

  const sdk = sdkForClient(client, context);
  if (!sdk) return false;
  if (depth === 1 && sdk.direct?.has(method)) return true;
  return depth >= sdk.minDepth && sdk.methods.has(method);
}

function getParserServices(
  context: Readonly<Parameters<ReturnType<typeof createRule>['create']>[0]>,
): ParserServicesLike | null {
  const services = context.sourceCode.parserServices as unknown;
  if (!services || typeof services !== 'object') {
    return null;
  }

  return services as ParserServicesLike;
}

function isPromiseLikeByTypeInfo(
  node: TSESTree.CallExpression,
  context: Readonly<Parameters<ReturnType<typeof createRule>['create']>[0]>,
): boolean {
  const services = getParserServices(context);
  if (!services?.program || !services.esTreeNodeToTSNodeMap) {
    return false;
  }

  try {
    const tsNode = services.esTreeNodeToTSNodeMap.get(node);
    if (!tsNode) {
      return false;
    }

    const checker = services.program.getTypeChecker();
    const type = checker.getTypeAtLocation(tsNode);

    if (typeof checker.getPromisedTypeOfPromise === 'function') {
      if (checker.getPromisedTypeOfPromise(type)) {
        return true;
      }
    }

    const text = checker.typeToString(type).toLowerCase();
    return (
      text === 'promise' ||
      text.includes('promise<') ||
      text.includes('promiselike<') ||
      text.includes('thenable')
    );
  } catch {
    return false;
  }
}

type Ctx = Readonly<Parameters<ReturnType<typeof createRule>['create']>[0]>;

/**
 * - promise:      a promise whose rejection nothing handles
 * - handled:      the last link handles rejections (.catch(h), .then(f, r))
 * - self-handled: a local async function with its own try/catch (accepted
 *                 fire-and-forget, as for direct calls)
 * - unknown:      not known to be a promise
 */
type PromiseKind = 'promise' | 'handled' | 'self-handled' | 'unknown';

function unwrap(expr: TSESTree.Node): TSESTree.Node {
  let cur = expr;
  while (
    cur.type === AST_NODE_TYPES.ChainExpression ||
    cur.type === AST_NODE_TYPES.TSNonNullExpression ||
    cur.type === AST_NODE_TYPES.TSAsExpression ||
    cur.type === AST_NODE_TYPES.TSSatisfiesExpression
  ) {
    cur = cur.expression;
  }
  return cur;
}

/** The class body `this` refers to at `node`, or null (`this` rebinds in a plain function). */
function enclosingClassBody(node: TSESTree.Node): TSESTree.ClassBody | null {
  let cur = node.parent;
  while (cur) {
    if (cur.type === AST_NODE_TYPES.FunctionDeclaration) return null;
    if (cur.type === AST_NODE_TYPES.FunctionExpression && cur.parent?.type !== AST_NODE_TYPES.MethodDefinition) return null;
    if (cur.type === AST_NODE_TYPES.ClassBody) return cur;
    cur = cur.parent;
  }
  return null;
}

/** `this.save()` / `this.#save()` where `save` is an async member of the enclosing class. */
function thisMethodAsyncInfo(call: TSESTree.CallExpression): AsyncBindingInfo {
  const none = { isAsync: false, hasInternalErrorHandling: false };
  const callee = unwrap(call.callee);
  if (callee.type !== AST_NODE_TYPES.MemberExpression || callee.computed) return none;
  if (callee.object.type !== AST_NODE_TYPES.ThisExpression) return none;
  const prop = callee.property;
  if (prop.type !== AST_NODE_TYPES.Identifier && prop.type !== AST_NODE_TYPES.PrivateIdentifier) return none;
  const body = enclosingClassBody(call);
  if (!body) return none;
  for (const member of body.body) {
    if (member.type !== AST_NODE_TYPES.MethodDefinition && member.type !== AST_NODE_TYPES.PropertyDefinition) continue;
    if (member.computed || member.key.type !== prop.type || member.key.name !== prop.name) continue;
    if (member.type === AST_NODE_TYPES.MethodDefinition && member.kind !== 'method') continue;
    const fn = member.value;
    if (!fn || (fn.type !== AST_NODE_TYPES.FunctionExpression && fn.type !== AST_NODE_TYPES.ArrowFunctionExpression)) return none;
    return getAsyncBindingInfo(fn);
  }
  return none;
}

function promiseKind(expr: TSESTree.Node, context: Ctx): PromiseKind {
  const node = unwrap(expr);
  if (
    node.type === AST_NODE_TYPES.NewExpression &&
    node.callee.type === AST_NODE_TYPES.Identifier &&
    node.callee.name === 'Promise'
  ) {
    return 'promise';
  }
  if (node.type !== AST_NODE_TYPES.CallExpression) return 'unknown';

  const callee = unwrap(node.callee);
  if (
    callee.type === AST_NODE_TYPES.MemberExpression &&
    !callee.computed &&
    callee.property.type === AST_NODE_TYPES.Identifier &&
    ['then', 'catch', 'finally'].includes(callee.property.name)
  ) {
    const method = callee.property.name;
    // A rejection handler makes the chain handled, whatever the receiver is.
    if (method === 'catch' && node.arguments.length >= 1) return 'handled';
    if (method === 'then' && node.arguments.length >= 2) return 'handled';
    // .then(onFulfilled), .catch(): a rejection passes through, and a .then
    // callback can itself throw — so even after .catch(h) the chain is a
    // floating promise again. .finally(fn) passes its receiver's outcome
    // through, so it is exactly as handled as the receiver (typescript-eslint
    // treats it the same way). Only reported when the chain starts at a known
    // promise, so non-promise `.then` APIs (Cypress, jQuery) are not flagged.
    const receiver = promiseKind(callee.object, context);
    if (method === 'finally' && receiver !== 'unknown') return receiver;
    if (receiver !== 'unknown') return receiver === 'handled' ? 'promise' : receiver;
    return isPromiseLikeByTypeInfo(node, context) ? 'promise' : 'unknown';
  }

  // Promise.allSettled([...]) never rejects. A .then(cb) after it is still a
  // promise (cb can throw), as after .catch(h).
  if (
    callee.type === AST_NODE_TYPES.MemberExpression &&
    callee.object.type === AST_NODE_TYPES.Identifier &&
    callee.object.name === 'Promise' &&
    callee.property.type === AST_NODE_TYPES.Identifier &&
    callee.property.name === 'allSettled'
  ) {
    return 'handled';
  }

  const local = isLocallyAsyncCallee(node, context);
  const info = local.isAsync ? local : thisMethodAsyncInfo(node);
  if (info.isAsync) return info.hasInternalErrorHandling ? 'self-handled' : 'promise';
  if (isKnownPromiseFactoryCall(node, context) || isKnownSdkAsyncCall(node, context) || isPromiseLikeByTypeInfo(node, context)) return 'promise';
  return 'unknown';
}

/** Expressions whose value a statement discards: `a && b()`, `c ? b() : d()`, `a(), b()`. */
function discardedExpressions(expr: TSESTree.Node): TSESTree.Node[] {
  const node = unwrap(expr);
  if (node.type === AST_NODE_TYPES.LogicalExpression) {
    return [...discardedExpressions(node.left), ...discardedExpressions(node.right)];
  }
  if (node.type === AST_NODE_TYPES.ConditionalExpression) {
    return [...discardedExpressions(node.consequent), ...discardedExpressions(node.alternate)];
  }
  if (node.type === AST_NODE_TYPES.SequenceExpression) {
    return node.expressions.flatMap(discardedExpressions);
  }
  return [expr];
}

export const noFloatingPromise = createRule({
  name: 'no-floating-promise',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow calling an async function or Promise-returning function without awaiting or handling the result. AI tools frequently generate floating promises where errors disappear silently. There is no automatic fix, because marking a call with void would hide the finding without handling the error; editor suggestions offer await (inside an async function) or void for an intentional fire-and-forget call.',
    },
    hasSuggestions: true,
    schema: [],
    messages: {
      floatingPromise:
        'This async call is not awaited, returned, or error-handled (.catch). AI tools frequently generate floating promises, causing errors to be silently lost. Add `await`, `.catch()`, or assign the result.',
      addAwait: 'Await it.',
      markVoid: 'Mark it as intentionally not awaited (void). Errors from it will still be lost.',
    },
  },
  defaultOptions: [],
  create(context) {
    /** Suggestions for a floating call: await it where that is valid, or mark it with void. */
    function suggestions(statement: TSESTree.ExpressionStatement): TSESLint.ReportSuggestionArray<'addAwait' | 'markVoid'> {
      const raw = context.sourceCode.getText(statement.expression);
      // `void a && b()` would only void `a`
      const simple = [
        AST_NODE_TYPES.CallExpression, AST_NODE_TYPES.NewExpression, AST_NODE_TYPES.ChainExpression,
        AST_NODE_TYPES.MemberExpression, AST_NODE_TYPES.Identifier,
      ] as string[];
      const text = simple.includes(statement.expression.type) ? raw : `(${raw})`;
      const fn = context.sourceCode.getAncestors(statement).reverse().find((n) =>
        n.type === AST_NODE_TYPES.FunctionDeclaration
        || n.type === AST_NODE_TYPES.FunctionExpression
        || n.type === AST_NODE_TYPES.ArrowFunctionExpression);
      const inAsync = !!fn && 'async' in fn && fn.async;
      return [
        ...(inAsync ? [{ messageId: 'addAwait' as const, fix: (fixer: TSESLint.RuleFixer) => fixer.replaceText(statement.expression, `await ${text}`) }] : []),
        { messageId: 'markVoid' as const, fix: (fixer: TSESLint.RuleFixer) => fixer.replaceText(statement.expression, `void ${text}`) },
      ];
    }

    return {
      // Check ExpressionStatements — a promise whose value is discarded
      ExpressionStatement(node) {
        if (discardedExpressions(node.expression).some((e) => promiseKind(e, context) === 'promise')) {
          context.report({ node, messageId: 'floatingPromise', suggest: suggestions(node) });
        }
      },
    };
  },
});

export default noFloatingPromise;