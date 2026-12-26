import { ESLintUtils, AST_NODE_TYPES } from '@typescript-eslint/utils';
import type { TSESTree, TSESLint } from '@typescript-eslint/utils';
import path from 'path';
import { isTestFile } from '../../utils/file-context';

const createRule = ESLintUtils.RuleCreator(
  (name) => `https://github.com/ai-guard-dev/eslint-plugin-ai-guard/blob/main/docs/rules/${name}.md`
);

// ─── Framework file patterns ────────────────────────────────────────────────
// Files where async-without-await is a framework convention, not a mistake.
// Next.js App Router, middleware, and page conventions.

const FRAMEWORK_FILE_PATTERNS = [
  // Next.js App Router
  /[/\\]route\.(ts|js|tsx|jsx)$/,
  /[/\\]middleware\.(ts|js)$/,
  /[/\\]layout\.(tsx|jsx|ts|js)$/,
  /[/\\]page\.(tsx|jsx|ts|js)$/,
  /[/\\]loading\.(tsx|jsx|ts|js)$/,
  /[/\\]error\.(tsx|jsx|ts|js)$/,
  /[/\\]not-found\.(tsx|jsx|ts|js)$/,
  /[/\\]template\.(tsx|jsx|ts|js)$/,
  // Next.js Pages Router conventions
  /[/\\]_app\.(tsx|jsx)$/,
  /[/\\]_document\.(tsx|jsx)$/,
  // next.config.* — async rewrites()/headers()/redirects() hooks
  /[/\\]next\.config\.(js|mjs|cjs|ts|mts)$/,
];

// HTTP method export names — always valid async in route files
const HTTP_METHOD_EXPORTS = new Set([
  'GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS',
]);

// React UI file extensions — handle* functions are conventionally async
const REACT_FILE_EXTENSIONS = new Set(['.tsx', '.jsx']);

// Names that strongly suggest the function is an event handler by convention
const HANDLER_NAME_REGEX = /^(handle|on[A-Z])/;

// Names that suggest the function is middleware or a lifecycle hook
const MIDDLEWARE_NAME_REGEX = /^(use[A-Z]|middleware|interceptor|guard|beforeEach|afterEach)/;

// ─── Heuristics ─────────────────────────────────────────────────────────────

function containsAwaitExpression(node: TSESTree.Node): boolean {
  if (node.type === AST_NODE_TYPES.AwaitExpression) {
    return true;
  }

  if (node.type === AST_NODE_TYPES.ForOfStatement && node.await) {
    return true;
  }

  // Do not count await expressions inside nested functions.
  if (
    node.type === AST_NODE_TYPES.FunctionDeclaration ||
    node.type === AST_NODE_TYPES.FunctionExpression ||
    node.type === AST_NODE_TYPES.ArrowFunctionExpression
  ) {
    return false;
  }

  const entries = Object.entries(node) as Array<[string, unknown]>;
  for (const [key, value] of entries) {
    if (key === 'parent') {
      continue;
    }

    if (Array.isArray(value)) {
      for (const child of value) {
        if (child && typeof child === 'object' && 'type' in child) {
          if (containsAwaitExpression(child as TSESTree.Node)) {
            return true;
          }
        }
      }
      continue;
    }

    if (value && typeof value === 'object' && 'type' in value) {
      if (containsAwaitExpression(value as TSESTree.Node)) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Returns true if the function body is a single return statement that directly
 * calls a function (pass-through wrapper pattern).
 * Example: async function wrap() { return someApi(); }
 * These are intentionally async for Promise propagation — low-confidence finding.
 */
function isPassThroughWrapper(
  node:
    | TSESTree.FunctionDeclaration
    | TSESTree.FunctionExpression
    | TSESTree.ArrowFunctionExpression,
): boolean {
  if (node.body.type !== AST_NODE_TYPES.BlockStatement) {
    // Arrow with expression body: async () => foo()
    return returnsCall(node.body);
  }
  // Any return of a call: `async` keeps the result a promise on every path
  // and turns synchronous throws into rejections.
  return hasReturnOfCall(node.body);
}

function returnsCall(expr: TSESTree.Node): boolean {
  if (expr.type === AST_NODE_TYPES.CallExpression || expr.type === AST_NODE_TYPES.NewExpression) return true;
  if (expr.type === AST_NODE_TYPES.ChainExpression) return returnsCall(expr.expression);
  if (expr.type === AST_NODE_TYPES.TSAsExpression || expr.type === AST_NODE_TYPES.TSNonNullExpression) return returnsCall(expr.expression);
  if (expr.type === AST_NODE_TYPES.ConditionalExpression) return returnsCall(expr.consequent) || returnsCall(expr.alternate);
  if (expr.type === AST_NODE_TYPES.LogicalExpression) return returnsCall(expr.left) || returnsCall(expr.right);
  return false;
}

/** A `return <call>` in this function's own body (not in nested functions). */
function hasReturnOfCall(node: TSESTree.Node): boolean {
  if (node.type === AST_NODE_TYPES.ReturnStatement) return !!node.argument && returnsCall(node.argument);
  if (
    node.type === AST_NODE_TYPES.FunctionDeclaration ||
    node.type === AST_NODE_TYPES.FunctionExpression ||
    node.type === AST_NODE_TYPES.ArrowFunctionExpression ||
    node.type === AST_NODE_TYPES.ClassBody
  ) {
    return false;
  }
  for (const [key, value] of Object.entries(node as unknown as Record<string, unknown>)) {
    if (key === 'parent') continue;
    const children: unknown[] = Array.isArray(value) ? value : [value];
    for (const child of children) {
      if (child && typeof child === 'object' && 'type' in child && hasReturnOfCall(child as TSESTree.Node)) return true;
    }
  }
  return false;
}

/**
 * Returns true if the function body contains a try/catch block with a return
 * statement inside the try. This is a legitimate use of async — the function
 * needs to be async so that promise rejections from the returned value are
 * caught by the catch block.
 *
 * Pattern:
 *   async function f() {
 *     try { return somePromise(); }
 *     catch (e) { handleError(e); }
 *   }
 *
 * Without async, `return somePromise()` would bypass the catch entirely.
 */
function hasTryCatchWithReturn(
  node:
    | TSESTree.FunctionDeclaration
    | TSESTree.FunctionExpression
    | TSESTree.ArrowFunctionExpression,
): boolean {
  if (node.body.type !== AST_NODE_TYPES.BlockStatement) {
    return false;
  }

  for (const stmt of node.body.body) {
    if (stmt.type !== AST_NODE_TYPES.TryStatement) {
      continue;
    }

    // Must have a catch or finally handler
    if (!stmt.handler && !stmt.finalizer) {
      continue;
    }

    // Check if the try block contains a return statement
    const tryBlock = stmt.block;
    for (const tryStmt of tryBlock.body) {
      if (tryStmt.type === AST_NODE_TYPES.ReturnStatement) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Check if this is a framework-required async export.
 * Next.js App Router requires GET/POST/etc handlers to be async even if they
 * use synchronous APIs internally.
 */
function isFunctionExportedWithHttpMethodName(
  node:
    | TSESTree.FunctionDeclaration
    | TSESTree.FunctionExpression
    | TSESTree.ArrowFunctionExpression,
): boolean {
  // Named function declaration: export async function GET() {}
  if (node.type === AST_NODE_TYPES.FunctionDeclaration && node.id) {
    return HTTP_METHOD_EXPORTS.has(node.id.name);
  }

  // Variable declaration: export const GET = async () => {}
  if (node.parent?.type === AST_NODE_TYPES.VariableDeclarator) {
    const declarator = node.parent;
    if (
      declarator.id.type === AST_NODE_TYPES.Identifier &&
      HTTP_METHOD_EXPORTS.has(declarator.id.name)
    ) {
      return true;
    }
  }

  return false;
}

/**
 * The function's caller decides that it must return a promise: it is passed to a call
 * (`vi.fn(async () => 1)`, `mockImplementation(async () => …)`) or is a property of an
 * object literal implementing a Promise-returning interface (`{ findFirst: async () => … }`).
 */
function mustReturnPromise(
  node:
    | TSESTree.FunctionDeclaration
    | TSESTree.FunctionExpression
    | TSESTree.ArrowFunctionExpression,
): boolean {
  const parent = node.parent;
  if (!parent) return false;
  if (
    (parent.type === AST_NODE_TYPES.CallExpression || parent.type === AST_NODE_TYPES.NewExpression) &&
    parent.arguments.includes(node as TSESTree.CallExpressionArgument)
  ) {
    return true;
  }
  if (parent.type === AST_NODE_TYPES.Property && parent.value === node) return parent.parent?.type === AST_NODE_TYPES.ObjectExpression;
  // env.lookupKey = async () => null: the property's type asks for a promise.
  if (parent.type === AST_NODE_TYPES.AssignmentExpression) return parent.right === node && parent.left.type === AST_NODE_TYPES.MemberExpression;
  // const handler: Middleware = async (ctx) => { … }
  if (parent.type === AST_NODE_TYPES.VariableDeclarator && parent.id.typeAnnotation) return true;
  if (parent.type === AST_NODE_TYPES.PropertyDefinition && parent.typeAnnotation) return true;
  // A method that implements an interface or overrides a base class, or that declares Promise<…>.
  if (parent.type === AST_NODE_TYPES.MethodDefinition || parent.type === AST_NODE_TYPES.PropertyDefinition) {
    // espree, ESLint's default parser, leaves out TypeScript-only fields
    const owner = parent.parent.parent as { implements?: unknown[] };
    return (owner.implements?.length ?? 0) > 0 || declaresPromise(node);
  }
  // An exported function that declares Promise<…>: callers in other files rely on it.
  return declaresPromise(node) && isExported(node);
}

function declaresPromise(node: TSESTree.FunctionLike): boolean {
  const type = node.returnType?.typeAnnotation;
  return type?.type === AST_NODE_TYPES.TSTypeReference && type.typeName.type === AST_NODE_TYPES.Identifier && type.typeName.name === 'Promise';
}

function isExported(node: TSESTree.Node): boolean {
  const declaration = node.parent?.type === AST_NODE_TYPES.VariableDeclarator ? node.parent.parent : node;
  const parent = declaration?.parent;
  return parent?.type === AST_NODE_TYPES.ExportNamedDeclaration || parent?.type === AST_NODE_TYPES.ExportDefaultDeclaration;
}

/** A `throw` in this function's own body: `async` turns it into a rejection. */
function containsOwnThrow(node: TSESTree.Node): boolean {
  if (node.type === AST_NODE_TYPES.ThrowStatement) return true;
  if (
    node.type === AST_NODE_TYPES.FunctionDeclaration ||
    node.type === AST_NODE_TYPES.FunctionExpression ||
    node.type === AST_NODE_TYPES.ArrowFunctionExpression ||
    node.type === AST_NODE_TYPES.ClassBody
  ) {
    return false;
  }
  for (const [key, value] of Object.entries(node as unknown as Record<string, unknown>)) {
    if (key === 'parent') continue;
    const children: unknown[] = Array.isArray(value) ? value : [value];
    for (const child of children) {
      if (child && typeof child === 'object' && 'type' in child && containsOwnThrow(child as TSESTree.Node)) return true;
    }
  }
  return false;
}

/**
 * Get the function name for heuristic checks.
 */
function getFunctionName(
  node:
    | TSESTree.FunctionDeclaration
    | TSESTree.FunctionExpression
    | TSESTree.ArrowFunctionExpression,
): string | null {
  if (node.type === AST_NODE_TYPES.FunctionDeclaration && node.id) {
    return node.id.name;
  }

  if (node.parent?.type === AST_NODE_TYPES.VariableDeclarator) {
    const declarator = node.parent;
    if (declarator.id.type === AST_NODE_TYPES.Identifier) {
      return declarator.id.name;
    }
  }

  if (
    node.parent?.type === AST_NODE_TYPES.Property ||
    node.parent?.type === AST_NODE_TYPES.MethodDefinition
  ) {
    const parent = node.parent;
    if (
      'key' in parent &&
      parent.key.type === AST_NODE_TYPES.Identifier
    ) {
      return parent.key.name;
    }
  }

  return null;
}

// ─── Schema options ───────────────────────────────────────────────────────────

export interface RuleOptions {
  allowedFunctionNames?: string[];
  frameworkFiles?: string[];
  ignorePassThroughWrappers?: boolean;
  ignoreHandlerFunctions?: boolean;
}

export const noAsyncWithoutAwait = createRule<[RuleOptions], 'asyncWithoutAwait' | 'asyncPassThrough' | 'addAwait'>({
  name: 'no-async-without-await',
  meta: {
    type: 'suggestion',
    docs: {
      description:
        'Disallow async functions that never use await. AI tools frequently add async by default, creating misleading signatures and unnecessary Promise wrappers. Framework-specific async conventions (Next.js route handlers, React event handlers) are excluded.',
    },
    fixable: undefined,
    hasSuggestions: true,
    schema: [
      {
        type: 'object',
        properties: {
          allowedFunctionNames: {
            type: 'array',
            items: { type: 'string' },
            description: 'Additional function names to skip (on top of HTTP methods)',
          },
          frameworkFiles: {
            type: 'array',
            items: { type: 'string' },
            description: 'Additional file glob patterns where async-without-await is allowed',
          },
          ignorePassThroughWrappers: {
            type: 'boolean',
            description: 'Skip async functions that return a call (pass-through wrappers); false reports them as asyncPassThrough. Default: true.',
          },
          ignoreHandlerFunctions: {
            type: 'boolean',
            description: 'Skip functions named handle* or on* in .tsx/.jsx files. Default: true.',
          },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      asyncWithoutAwait:
        'Async function does not contain `await`. AI tools frequently add `async` unnecessarily, which can mislead callers and mask intent. Remove `async` or add proper await logic.',
      asyncPassThrough:
        'Async pass-through wrapper: it returns a promise without awaiting anything. Remove `async` and return the promise directly, unless you rely on `async` turning a synchronous throw into a rejection.',
      addAwait: 'Add `await` to the expression to make the async function meaningful.',
    },
  },
  defaultOptions: [{}],
  create(context, [options]) {
    const {
      allowedFunctionNames = [],
      ignorePassThroughWrappers = true,
      ignoreHandlerFunctions = true,
    } = options;

    // All HTTP methods + user-provided names are always skipped
    const skipNames = new Set([...HTTP_METHOD_EXPORTS, ...allowedFunctionNames]);

    // Check if we're in a framework file (suppress entirely)
    const filename = context.filename ?? context.getFilename?.() ?? '';
    // Test code is mocks and stand-ins that must match a promise-returning interface
    if (isTestFile(filename)) return {};
    const fileExt = path.extname(filename).toLowerCase();

    const isFrameworkFile = FRAMEWORK_FILE_PATTERNS.some((pattern) => pattern.test(filename));
    const isReactFile = REACT_FILE_EXTENSIONS.has(fileExt);

    function buildSuggestion(
      node:
        | TSESTree.FunctionDeclaration
        | TSESTree.FunctionExpression
        | TSESTree.ArrowFunctionExpression,
    ): TSESLint.SuggestionReportDescriptor<'addAwait'>[] | undefined {
      const sourceCode = context.sourceCode;

      // Only suggest adding await for expressions that could reasonably be
      // promises (CallExpression or MemberExpression). For literals,
      // identifiers, and other non-promise expressions, adding await is
      // semantically nonsensical (e.g. `return await (1)`) so we don't
      // offer the suggestion.
      if (node.body.type !== AST_NODE_TYPES.BlockStatement) {
        const body = node.body;
        if (
          body.type === AST_NODE_TYPES.CallExpression ||
          body.type === AST_NODE_TYPES.MemberExpression
        ) {
          const exprText = sourceCode.getText(body);
          return [{
            messageId: 'addAwait',
            fix: (fixer: TSESLint.RuleFixer) => fixer.replaceText(body, `await (${exprText})`),
          }];
        }
        return undefined;
      }

      if (node.body.body.length !== 1) {
        return undefined;
      }

      const onlyStatement = node.body.body[0];

      if (
        onlyStatement.type === AST_NODE_TYPES.ReturnStatement &&
        onlyStatement.argument &&
        onlyStatement.argument.type !== AST_NODE_TYPES.AwaitExpression
      ) {
        const arg = onlyStatement.argument;
        // Only suggest for call expressions or member expressions (potential promises)
        if (
          arg.type === AST_NODE_TYPES.CallExpression ||
          arg.type === AST_NODE_TYPES.MemberExpression
        ) {
          const returnValueText = sourceCode.getText(arg);
          return [{
            messageId: 'addAwait',
            fix: (fixer: TSESLint.RuleFixer) => fixer.replaceText(arg as TSESTree.Node, `await (${returnValueText})`),
          }];
        }
        return undefined;
      }

      if (onlyStatement.type === AST_NODE_TYPES.ExpressionStatement) {
        const expr = onlyStatement.expression;
        if (
          expr.type === AST_NODE_TYPES.CallExpression ||
          expr.type === AST_NODE_TYPES.MemberExpression
        ) {
          const exprText = sourceCode.getText(expr);
          return [{
            messageId: 'addAwait',
            fix: (fixer: TSESLint.RuleFixer) => fixer.replaceText(expr as TSESTree.Node, `await (${exprText})`),
          }];
        }
      }

      return undefined;
    }

    function reportIfNeeded(
      node:
        | TSESTree.FunctionDeclaration
        | TSESTree.FunctionExpression
        | TSESTree.ArrowFunctionExpression
    ): void {
      if (!node.async) {
        return;
      }

      // 1. Framework file suppression — entirely skip
      if (isFrameworkFile) {
        return;
      }

      // 2. HTTP method export suppression — GET/POST/etc are always async by convention
      if (isFunctionExportedWithHttpMethodName(node)) {
        return;
      }

      // 3. Function name suppression
      const funcName = getFunctionName(node);
      if (funcName && skipNames.has(funcName)) {
        return;
      }

      // 4. Middleware/lifecycle names — often async by convention
      if (funcName && MIDDLEWARE_NAME_REGEX.test(funcName)) {
        return;
      }

      // 5. React handler functions in .tsx/.jsx — handle* and on* are async by convention
      if (ignoreHandlerFunctions && isReactFile && funcName && HANDLER_NAME_REGEX.test(funcName)) {
        return;
      }

      // Check for await
      if (containsAwaitExpression(node.body)) {
        return;
      }

      // 6. The caller needs a promise (callbacks, mocks, interface implementations),
      //    or `async` turns a throw into a rejection.
      if (mustReturnPromise(node)) {
        return;
      }
      if (node.body.type === AST_NODE_TYPES.BlockStatement && containsOwnThrow(node.body)) {
        return;
      }

      // 6. Try/catch with return — async is intentional for promise rejection handling
      // Pattern: async function f() { try { return somePromise(); } catch { ... } }
      // Without async, the returned promise would reject uncaught.
      if (node.body.type === AST_NODE_TYPES.BlockStatement && hasTryCatchWithReturn(node)) {
        return;
      }

      // 6. Returns a call (usually a promise): async is idiomatic here.
      //    Not reported by default: ESLint has no per-message severity, so a
      //    "downgraded" report still counted as a full warning. With the
      //    option set to false, the asyncPassThrough message is reported.
      if (isPassThroughWrapper(node)) {
        if (!ignorePassThroughWrappers) context.report({ node, messageId: 'asyncPassThrough' });
        return;
      }

      // Arrow with non-block body that is not an AwaitExpression
      if (node.body.type !== AST_NODE_TYPES.BlockStatement) {
        if (node.body.type !== AST_NODE_TYPES.AwaitExpression) {
          const suggest = buildSuggestion(node);
          context.report({
            node,
            messageId: 'asyncWithoutAwait',
            suggest,
          });
        }
        return;
      }

      // Block body with no await
      const suggest = buildSuggestion(node);
      context.report({
        node,
        messageId: 'asyncWithoutAwait',
        suggest,
      });
    }

    return {
      FunctionDeclaration: reportIfNeeded,
      FunctionExpression: reportIfNeeded,
      ArrowFunctionExpression: reportIfNeeded,
    };
  },
});

export default noAsyncWithoutAwait;