import { ESLintUtils, AST_NODE_TYPES } from '@typescript-eslint/utils';
import type { TSESTree, TSESLint } from '@typescript-eslint/utils';

type Scope = TSESLint.Scope.Scope;
type ScopeVariable = TSESLint.Scope.Variable;

const createRule = ESLintUtils.RuleCreator(
  (name) => `https://github.com/ai-guard-dev/eslint-plugin-ai-guard/blob/main/docs/rules/${name}.md`
);

/**
 * SQL statement signatures. We intentionally require query-like combinations
 * to avoid false positives for normal app strings (e.g., "create", "from").
 */
const SQL_STATEMENT_PATTERN =
  /\b(select\s+[\s\S]*\s+from|insert\s+into|update\s+\S+\s+set|delete\s+from|drop\s+table|create\s+(table|database)|alter\s+table|truncate\s+table|exec(?:ute)?\s+\S+|union\s+select)\b/i;

const SQL_SINK_METHODS = new Set([
  'query',
  'execute',
  'queryraw',
  'queryrawunsafe',
  'executeraw',
  'executerawunsafe',
  'raw',
  'run',
  'all',
  'get',
  'prepare',
]);

const SQL_SINK_FUNCTIONS = new Set(['query', 'execute']);

const KNOWN_QUERY_BUILDERS = new Set([
  'knex',
  'drizzle',
  'prisma',
  'kysely',
  'sequelize',
  'typeorm',
  'mikroorm',
]);

const QUERY_BUILDER_METHOD_HINTS = new Set([
  'raw',
  'query',
  'execute',
  'from',
  'where',
  'whereraw',
  'queryraw',
  'queryrawunsafe',
  'executeraw',
  'executerawunsafe',
  'select',
  'selectfrom',
  'insert',
  'update',
  'delete',
  'join',
  'orderby',
  'groupby',
  'having',
]);

function getIdentifierName(node: TSESTree.Node): string | null {
  if (node.type === AST_NODE_TYPES.Identifier) {
    return node.name;
  }
  return null;
}

function isSqlSinkCall(node: TSESTree.CallExpression): boolean {
  if (node.callee.type === AST_NODE_TYPES.Identifier) {
    return SQL_SINK_FUNCTIONS.has(node.callee.name.toLowerCase());
  }

  if (
    node.callee.type === AST_NODE_TYPES.MemberExpression &&
    node.callee.property.type === AST_NODE_TYPES.Identifier
  ) {
    const methodName = node.callee.property.name.toLowerCase().replace(/^\$/, '');
    return SQL_SINK_METHODS.has(methodName);
  }

  return false;
}

function normalizeToken(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function getMemberPropertyName(
  property: TSESTree.Expression | TSESTree.PrivateIdentifier,
  computed: boolean,
): string | null {
  if (!computed && property.type === AST_NODE_TYPES.Identifier) {
    return property.name;
  }

  if (computed && property.type === AST_NODE_TYPES.Literal && typeof property.value === 'string') {
    return property.value;
  }

  return null;
}

function getExpressionPathParts(node: TSESTree.Node): string[] {
  if (node.type === AST_NODE_TYPES.Identifier) {
    return [node.name];
  }

  if (node.type === AST_NODE_TYPES.ThisExpression) {
    return ['this'];
  }

  if (node.type === AST_NODE_TYPES.CallExpression) {
    return getExpressionPathParts(node.callee);
  }

  if (node.type === AST_NODE_TYPES.MemberExpression) {
    const objectParts = getExpressionPathParts(node.object);
    const propertyName = getMemberPropertyName(node.property, node.computed);
    return propertyName ? [...objectParts, propertyName] : objectParts;
  }

  if (
    node.type === AST_NODE_TYPES.NewExpression &&
    (node.callee.type === AST_NODE_TYPES.Identifier ||
      node.callee.type === AST_NODE_TYPES.MemberExpression)
  ) {
    return getExpressionPathParts(node.callee);
  }

  return [];
}

function isKnownBuilderName(name: string): boolean {
  return KNOWN_QUERY_BUILDERS.has(normalizeToken(name));
}

function isBuilderMethodHint(name: string): boolean {
  return QUERY_BUILDER_METHOD_HINTS.has(normalizeToken(name));
}

function isKnownBuilderBinding(name: string, builderBindings: Set<string>): boolean {
  if (builderBindings.has(name)) {
    return true;
  }

  return builderBindings.has(normalizeToken(name));
}

function isKnownBuilderExpression(
  node: TSESTree.Expression,
  builderBindings: Set<string>,
): boolean {
  if (node.type === AST_NODE_TYPES.Identifier) {
    return isKnownBuilderName(node.name) || isKnownBuilderBinding(node.name, builderBindings);
  }

  if (node.type === AST_NODE_TYPES.CallExpression || node.type === AST_NODE_TYPES.NewExpression) {
    const pathParts = getExpressionPathParts(node.callee);

    return pathParts.some(
      (part) => isKnownBuilderName(part) || isKnownBuilderBinding(part, builderBindings),
    );
  }

  if (node.type === AST_NODE_TYPES.MemberExpression) {
    const pathParts = getExpressionPathParts(node);
    return pathParts.some(
      (part) => isKnownBuilderName(part) || isKnownBuilderBinding(part, builderBindings),
    );
  }

  return false;
}

function isKnownQueryBuilderContext(
  node: TSESTree.CallExpression,
  builderBindings: Set<string>,
): boolean {
  const pathParts = getExpressionPathParts(node.callee);
  if (pathParts.length === 0) {
    return false;
  }

  const hasBuilderIdentity = pathParts.some(
    (part) => isKnownBuilderName(part) || isKnownBuilderBinding(part, builderBindings),
  );

  if (!hasBuilderIdentity) {
    const rootPart = pathParts[0];
    if (!rootPart || !isKnownBuilderBinding(rootPart, builderBindings)) {
      return false;
    }
  }

  return pathParts.some((part) => isBuilderMethodHint(part));
}

function resolveExpression(
  node: TSESTree.Expression,
  variableMap: Map<string, TSESTree.Expression>,
): TSESTree.Expression {
  const identifier = getIdentifierName(node);
  if (identifier && variableMap.has(identifier)) {
    return variableMap.get(identifier)!;
  }
  return node;
}

type IsConstant = (node: TSESTree.Node) => boolean;

function isDynamicSqlExpression(node: TSESTree.Expression, isConstant: IsConstant): boolean {
  if (node.type === AST_NODE_TYPES.TemplateLiteral) {
    if (node.expressions.length === 0) {
      return false;
    }
    const staticText = node.quasis.map((q) => q.value.raw).join(' ');
    if (!SQL_STATEMENT_PATTERN.test(staticText)) return false;
    // Fragments the code fixes itself (named SQL constants, column names from
    // a const list, `?` placeholder lists) are not injection.
    return node.expressions.some((expr) => !isConstant(expr));
  }

  if (node.type === AST_NODE_TYPES.BinaryExpression && node.operator === '+') {
    const staticText = collectStaticText(node);
    if (!SQL_STATEMENT_PATTERN.test(staticText)) {
      return false;
    }
    return hasDynamicParts(node, isConstant);
  }

  return false;
}

/** `SCREAMING_CASE` names a constant by convention, including imported ones (`TX_MONTH_SQL`). */
const CONSTANT_NAME = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$|^[A-Z]{2,}[0-9]*$/;

/**
 * Whether an expression's value is fixed by the code itself rather than
 * coming from input: literals, templates and `+` of constants, `const`
 * bindings with constant values, SCREAMING_CASE constants, loop variables over
 * a `const` array of constants (and their constant properties), lengths, and
 * placeholder lists such as `ids.map(() => '?').join(', ')`.
 */
function createConstantChecker(sourceCode: { getScope(node: TSESTree.Node): Scope }): IsConstant {
  const check = (node: TSESTree.Node, depth: number): boolean => {
    if (depth > 6) return false;
    switch (node.type) {
      case AST_NODE_TYPES.Literal:
        return typeof node.value === 'string' || typeof node.value === 'number' || typeof node.value === 'boolean' || node.value === null;
      case AST_NODE_TYPES.TemplateLiteral:
        return node.expressions.every((e) => check(e, depth + 1));
      case AST_NODE_TYPES.BinaryExpression:
        return node.left.type !== AST_NODE_TYPES.PrivateIdentifier && check(node.left, depth + 1) && check(node.right, depth + 1);
      case AST_NODE_TYPES.ConditionalExpression:
        // `cond ? 'ASC' : 'DESC'`: the result is one of two constants
        return check(node.consequent, depth + 1) && check(node.alternate, depth + 1);
      case AST_NODE_TYPES.TSAsExpression:
      case AST_NODE_TYPES.TSNonNullExpression:
        return check(node.expression, depth + 1);
      case AST_NODE_TYPES.Identifier:
        return isConstantIdentifier(node, depth);
      case AST_NODE_TYPES.MemberExpression: {
        if (!node.computed && node.property.type === AST_NODE_TYPES.Identifier && node.property.name === 'length') return true;
        if (node.computed || node.property.type !== AST_NODE_TYPES.Identifier) return false;
        if (node.object.type === AST_NODE_TYPES.Identifier) {
          if (CONSTANT_NAME.test(node.object.name)) return true; // SQL.FIELDS, TABLES.users
          const elements = loopElements(node.object, depth);
          if (elements) {
            const prop = node.property.name;
            return elements.every((el) => {
              if (el.type !== AST_NODE_TYPES.ObjectExpression) return false;
              const match = el.properties.find(
                (p) => p.type === AST_NODE_TYPES.Property && !p.computed && p.key.type === AST_NODE_TYPES.Identifier && p.key.name === prop,
              );
              return match?.type === AST_NODE_TYPES.Property && check(match.value, depth + 1);
            });
          }
        }
        return false;
      }
      case AST_NODE_TYPES.CallExpression:
        return isPlaceholderList(node, depth);
      default:
        return false;
    }
  };

  /** `xs.map(() => '?').join(', ')`, `new Array(n).fill('?').join(',')`, `xs.map((_, i) => `$${i + 1}`).join()` */
  function isPlaceholderList(node: TSESTree.CallExpression, depth: number): boolean {
    const callee = node.callee;
    if (callee.type !== AST_NODE_TYPES.MemberExpression || callee.property.type !== AST_NODE_TYPES.Identifier || callee.property.name !== 'join') {
      return false;
    }
    if (node.arguments.some((a) => !check(a, depth + 1))) return false;
    const source = callee.object;
    if (source.type !== AST_NODE_TYPES.CallExpression || source.callee.type !== AST_NODE_TYPES.MemberExpression) return false;
    const method = source.callee.property.type === AST_NODE_TYPES.Identifier ? source.callee.property.name : '';
    if (method === 'fill') return source.arguments.length > 0 && source.arguments.every((a) => check(a, depth + 1));
    if (method !== 'map') return false;
    const fn = source.arguments[0];
    if (!fn || (fn.type !== AST_NODE_TYPES.ArrowFunctionExpression && fn.type !== AST_NODE_TYPES.FunctionExpression)) return false;
    // Only the index parameter may be used: `(_, i) => `$${i + 1}``
    const indexName = fn.params[1]?.type === AST_NODE_TYPES.Identifier ? fn.params[1].name : null;
    const body = fn.body.type === AST_NODE_TYPES.BlockStatement
      ? (fn.body.body.length === 1 && fn.body.body[0].type === AST_NODE_TYPES.ReturnStatement ? fn.body.body[0].argument : null)
      : fn.body;
    return body !== null && body !== undefined && isIndexExpression(body, indexName, depth);
  }

  function isIndexExpression(node: TSESTree.Node, indexName: string | null, depth: number): boolean {
    if (indexName && node.type === AST_NODE_TYPES.Identifier && node.name === indexName) return true;
    if (node.type === AST_NODE_TYPES.TemplateLiteral) return node.expressions.every((e) => isIndexExpression(e, indexName, depth + 1));
    if (node.type === AST_NODE_TYPES.BinaryExpression && node.left.type !== AST_NODE_TYPES.PrivateIdentifier) {
      return isIndexExpression(node.left, indexName, depth + 1) && isIndexExpression(node.right, indexName, depth + 1);
    }
    return node.type === AST_NODE_TYPES.Literal && (typeof node.value === 'string' || typeof node.value === 'number');
  }

  function findVariable(id: TSESTree.Identifier): ScopeVariable | null {
    let scope: Scope | null = sourceCode.getScope(id);
    while (scope) {
      const variable = scope.set.get(id.name);
      if (variable) return variable;
      scope = scope.upper;
    }
    return null;
  }

  function isConstantIdentifier(id: TSESTree.Identifier, depth: number): boolean {
    if (CONSTANT_NAME.test(id.name)) return true;
    const variable = findVariable(id);
    if (!variable || variable.defs.length !== 1) return false;
    const def = variable.defs[0];
    if (def.type !== 'Variable' || def.parent?.type !== AST_NODE_TYPES.VariableDeclaration || def.parent.kind !== 'const') return false;
    const declarator = def.node as TSESTree.VariableDeclarator;
    if (declarator.id.type !== AST_NODE_TYPES.Identifier) return false;
    if (declarator.init) return check(declarator.init, depth + 1);
    // for (const col of COLUMNS)
    return loopElements(id, depth)?.every((el) => check(el, depth + 1)) ?? false;
  }

  /** For a `for (const x of LIST)` variable, the elements of a `const` array literal LIST. */
  function loopElements(id: TSESTree.Identifier, depth: number): TSESTree.Node[] | null {
    const variable = findVariable(id);
    if (!variable || variable.defs.length !== 1) return null;
    const def = variable.defs[0];
    const declaration = def.parent;
    if (def.type !== 'Variable' || declaration?.type !== AST_NODE_TYPES.VariableDeclaration) return null;
    const loop = declaration.parent;
    if (loop?.type !== AST_NODE_TYPES.ForOfStatement || loop.left !== declaration) return null;
    const list = arrayLiteralOf(loop.right, depth);
    if (!list) return null;
    const elements: TSESTree.Node[] = [];
    for (const el of list.elements) {
      if (!el || el.type === AST_NODE_TYPES.SpreadElement) return null;
      elements.push(el);
    }
    return elements;
  }

  function arrayLiteralOf(node: TSESTree.Node, depth: number): TSESTree.ArrayExpression | null {
    if (depth > 6) return null;
    if (node.type === AST_NODE_TYPES.ArrayExpression) return node;
    if (node.type === AST_NODE_TYPES.TSAsExpression || node.type === AST_NODE_TYPES.TSSatisfiesExpression) return arrayLiteralOf(node.expression, depth + 1);
    if (node.type !== AST_NODE_TYPES.Identifier) return null;
    const variable = findVariable(node);
    const def = variable?.defs.length === 1 ? variable.defs[0] : null;
    if (!def || def.type !== 'Variable' || def.parent?.type !== AST_NODE_TYPES.VariableDeclaration || def.parent.kind !== 'const') return null;
    const init = (def.node as TSESTree.VariableDeclarator).init;
    return init ? arrayLiteralOf(init, depth + 1) : null;
  }

  return (node) => check(node, 0);
}

export const noSqlStringConcat = createRule({
  name: 'no-sql-string-concat',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow string concatenation or interpolation with variables in SQL query contexts. AI tools frequently generate SQL queries using template literals or string concatenation with user input, creating SQL injection vulnerabilities.',
    },
    fixable: undefined,
    schema: [],
    messages: {
      sqlStringConcat:
        'Potential SQL injection: string concatenation or interpolation detected in a SQL query. AI tools frequently generate this pattern. Use parameterized queries (e.g., `db.query("SELECT * FROM users WHERE id = $1", [id])`) instead.',
    },
  },
  defaultOptions: [],
  create(context) {
    const isConstant = createConstantChecker(context.sourceCode ?? context.getSourceCode());
    const variableMap = new Map<string, TSESTree.Expression>();
    const builderBindings = new Set<string>();

    return {
      VariableDeclarator(node) {
        if (node.id.type !== AST_NODE_TYPES.Identifier || !node.init) {
          return;
        }

        if (node.init.type === AST_NODE_TYPES.AwaitExpression) {
          builderBindings.delete(node.id.name);
          builderBindings.delete(normalizeToken(node.id.name));
          return;
        }

        variableMap.set(node.id.name, node.init);

        if (isKnownBuilderExpression(node.init, builderBindings)) {
          builderBindings.add(node.id.name);
          builderBindings.add(normalizeToken(node.id.name));
          return;
        }

        builderBindings.delete(node.id.name);
        builderBindings.delete(normalizeToken(node.id.name));
      },

      AssignmentExpression(node) {
        if (node.left.type !== AST_NODE_TYPES.Identifier) {
          return;
        }

        if (node.right.type === AST_NODE_TYPES.AwaitExpression) {
          builderBindings.delete(node.left.name);
          builderBindings.delete(normalizeToken(node.left.name));
          return;
        }

        variableMap.set(node.left.name, node.right);

        if (isKnownBuilderExpression(node.right, builderBindings)) {
          builderBindings.add(node.left.name);
          builderBindings.add(normalizeToken(node.left.name));
          return;
        }

        builderBindings.delete(node.left.name);
        builderBindings.delete(normalizeToken(node.left.name));
      },

      CallExpression(node) {
        if (!isSqlSinkCall(node)) {
          return;
        }

        // Avoid false positives for known query-builder chains.
        if (isKnownQueryBuilderContext(node, builderBindings)) {
          return;
        }

        const firstArg = node.arguments[0];
        if (!firstArg || firstArg.type === AST_NODE_TYPES.SpreadElement) {
          return;
        }

        const resolved = resolveExpression(firstArg, variableMap);
        if (!isDynamicSqlExpression(resolved, isConstant)) {
          return;
        }

        context.report({
          node: firstArg,
          messageId: 'sqlStringConcat',
        });
      },
    };
  },
});

function collectStaticText(node: TSESTree.Expression | TSESTree.PrivateIdentifier): string {
  if (node.type === AST_NODE_TYPES.BinaryExpression && node.operator === '+') {
    return `${collectStaticText(node.left)} ${collectStaticText(node.right)}`;
  }

  const literalValue = getStringLiteralValue(node);
  return literalValue ?? '';
}

function hasDynamicParts(node: TSESTree.Expression | TSESTree.PrivateIdentifier, isConstant: IsConstant): boolean {
  if (node.type === AST_NODE_TYPES.BinaryExpression && node.operator === '+') {
    return hasDynamicParts(node.left, isConstant) || hasDynamicParts(node.right, isConstant);
  }

  return !isStaticString(node) && !isConstant(node);
}

function getStringLiteralValue(node: TSESTree.Expression | TSESTree.PrivateIdentifier): string | null {
  if (node.type === AST_NODE_TYPES.Literal && typeof node.value === 'string') {
    return node.value;
  }
  return null;
}

function isStaticString(node: TSESTree.Expression | TSESTree.PrivateIdentifier): boolean {
  if (node.type === AST_NODE_TYPES.Literal && typeof node.value === 'string') {
    return true;
  }
  if (
    node.type === AST_NODE_TYPES.TemplateLiteral &&
    node.expressions.length === 0
  ) {
    return true;
  }
  return false;
}

export default noSqlStringConcat;
