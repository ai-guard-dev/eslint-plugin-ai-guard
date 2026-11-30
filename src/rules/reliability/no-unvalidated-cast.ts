import { ESLintUtils, AST_NODE_TYPES } from '@typescript-eslint/utils';
import type { TSESTree } from '@typescript-eslint/utils';
import { isNonProductionFile } from '../../utils/file-context';

const createRule = ESLintUtils.RuleCreator(
  (name) => `https://github.com/ai-guard-dev/eslint-plugin-ai-guard/blob/main/docs/rules/${name}.md`
);

type Source = 'response' | 'json' | 'request';

const SOURCE_TEXT: Record<Source, string> = {
  response: 'a response body',
  json: 'the result of JSON.parse',
  request: 'request input',
};

const REQUEST_OBJECT = /^(?:req|request)$/;
const REQUEST_FIELDS = new Set(['body', 'query', 'params']);

function unwrap(node: TSESTree.Expression): TSESTree.Expression {
  let current = node;
  for (;;) {
    if (current.type === AST_NODE_TYPES.AwaitExpression) current = current.argument;
    else if (current.type === AST_NODE_TYPES.TSNonNullExpression) current = current.expression;
    // `x as unknown as T`: the inner cast to unknown is the usual way to force the outer one.
    else if (
      (current.type === AST_NODE_TYPES.TSAsExpression || current.type === AST_NODE_TYPES.TSTypeAssertion) &&
      isUnknownShaped(current.typeAnnotation)
    ) current = current.expression;
    else return current;
  }
}

/** Where untrusted, unvalidated data comes from, or null. */
function untrustedSource(node: TSESTree.Expression): Source | null {
  const expr = unwrap(node);
  if (expr.type === AST_NODE_TYPES.CallExpression && expr.callee.type === AST_NODE_TYPES.MemberExpression && !expr.callee.computed) {
    const { object, property } = expr.callee;
    if (property.type !== AST_NODE_TYPES.Identifier) return null;
    // fetch Response / Request bodies: `res.json()`, `await request.json()`.
    if (property.name === 'json' && expr.arguments.length === 0) return 'response';
    if (property.name === 'parse' && object.type === AST_NODE_TYPES.Identifier && object.name === 'JSON') return 'json';
    return null;
  }
  if (
    expr.type === AST_NODE_TYPES.MemberExpression && !expr.computed &&
    expr.object.type === AST_NODE_TYPES.Identifier && REQUEST_OBJECT.test(expr.object.name) &&
    expr.property.type === AST_NODE_TYPES.Identifier && REQUEST_FIELDS.has(expr.property.name)
  ) {
    return 'request';
  }
  return null;
}

/** `unknown`, `unknown[]`, `Array<unknown>`, `Record<string, unknown>`: honest types that force a check later. */
function isUnknownShaped(type: TSESTree.TypeNode): boolean {
  if (type.type === AST_NODE_TYPES.TSUnknownKeyword) return true;
  if (type.type === AST_NODE_TYPES.TSArrayType) return isUnknownShaped(type.elementType);
  if (type.type === AST_NODE_TYPES.TSTypeReference && type.typeName.type === AST_NODE_TYPES.Identifier) {
    const args = type.typeArguments?.params ?? [];
    if (type.typeName.name === 'Array' && args.length === 1) return isUnknownShaped(args[0]);
    if (type.typeName.name === 'Record' && args.length === 2) return isUnknownShaped(args[1]);
  }
  return false;
}

function isConstAssertion(type: TSESTree.TypeNode): boolean {
  return type.type === AST_NODE_TYPES.TSTypeReference && type.typeName.type === AST_NODE_TYPES.Identifier && type.typeName.name === 'const';
}

type MessageIds = 'unvalidatedCast';

export const noUnvalidatedCast = createRule<[], MessageIds>({
  name: 'no-unvalidated-cast',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow type assertions on data from outside the program (`(await res.json()) as User`, `JSON.parse(raw) as Config`, `req.body as CreateOrder`). The assertion tells TypeScript the data has a shape, but nothing checks it at runtime, so a changed API or a malicious request flows through the program with the wrong type. AI tools write these casts to make type errors disappear.',
    },
    schema: [],
    messages: {
      unvalidatedCast:
        'This casts {{source}} to `{{type}}` without checking it. TypeScript trusts the cast, but nothing verifies the data at runtime. Parse it with a schema (zod `schema.parse(data)`, valibot, ajv), or type it as `unknown` and narrow it before use.',
    },
  },
  defaultOptions: [],
  create(context) {
    const filename = context.physicalFilename || context.filename;
    if (isNonProductionFile(filename)) return {};

    function check(node: TSESTree.TSAsExpression | TSESTree.TSTypeAssertion): void {
      const type = node.typeAnnotation;
      if (isUnknownShaped(type) || isConstAssertion(type)) return;
      // Report the outermost cast only: `x as unknown as T` is one problem.
      if (node.parent.type === AST_NODE_TYPES.TSAsExpression || node.parent.type === AST_NODE_TYPES.TSTypeAssertion) return;
      const source = untrustedSource(node.expression);
      if (!source) return;
      const text = context.sourceCode.getText(type);
      context.report({
        node,
        messageId: 'unvalidatedCast',
        data: { source: SOURCE_TEXT[source], type: text.length > 40 ? `${text.slice(0, 37)}...` : text },
      });
    }

    return {
      TSAsExpression: check,
      TSTypeAssertion: check,
    };
  },
});

export default noUnvalidatedCast;
