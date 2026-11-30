import { ESLintUtils, AST_NODE_TYPES } from '@typescript-eslint/utils';
import type { TSESTree } from '@typescript-eslint/utils';
import { isNonProductionFile } from '../../utils/file-context';

const createRule = ESLintUtils.RuleCreator(
  (name) => `https://github.com/ai-guard-dev/eslint-plugin-ai-guard/blob/main/docs/rules/${name}.md`
);

/**
 * Names of values that must be unguessable. Matched case-insensitively anywhere
 * in the name (`resetToken`, `SESSION_SECRET`, `generateOtp`). Plain `key` and
 * `id` are left out: React list keys and display ids are fine with Math.random.
 */
const SECRET_NAME = /token|secret|passw(?:or)?d|passwd|\botp|otp(?:code)?$|^otp|nonce|salt|csrf|xsrf|api_?key|session_?id|(?:verification|verify|reset|auth|invite|confirm(?:ation)?|recovery|magic)_?(?:code|link|key)/i;

/** Names that contain a secret word but describe something else: `tokenIndex`, `retryDelay`, `saltLength`. */
const NOT_A_SECRET = /index|idx|count|length|len$|delay|timeout|jitter|retry|backoff|colou?r|width|height|position|offset|duration|interval|ms$|seconds|chance|probability|weight|sample/i;

function isMathRandom(node: TSESTree.CallExpression): boolean {
  const callee = node.callee;
  return (
    callee.type === AST_NODE_TYPES.MemberExpression && !callee.computed &&
    callee.object.type === AST_NODE_TYPES.Identifier && callee.object.name === 'Math' &&
    callee.property.type === AST_NODE_TYPES.Identifier && callee.property.name === 'random'
  );
}

function nameOf(node: TSESTree.Node | null | undefined): string | null {
  if (!node) return null;
  if (node.type === AST_NODE_TYPES.Identifier) return node.name;
  if (node.type === AST_NODE_TYPES.Literal && typeof node.value === 'string') return node.value;
  if (node.type === AST_NODE_TYPES.MemberExpression && !node.computed && node.property.type === AST_NODE_TYPES.Identifier) return node.property.name;
  return null;
}

function functionName(fn: TSESTree.FunctionLike): string | null {
  if ('id' in fn && fn.id) return fn.id.name;
  const parent = fn.parent;
  if (parent?.type === AST_NODE_TYPES.VariableDeclarator) return nameOf(parent.id);
  if (parent?.type === AST_NODE_TYPES.Property || parent?.type === AST_NODE_TYPES.MethodDefinition) return nameOf(parent.key);
  return null;
}

const isFunction = (n: TSESTree.Node): n is TSESTree.FunctionLike =>
  n.type === AST_NODE_TYPES.FunctionDeclaration || n.type === AST_NODE_TYPES.FunctionExpression || n.type === AST_NODE_TYPES.ArrowFunctionExpression;

/**
 * The name the random value ends up under: the variable, property or
 * parameter it is assigned to, or the function that returns it. Walks up
 * through the expression that builds the value (`Math.random().toString(36).slice(2)`).
 */
function destinationName(start: TSESTree.Node): string | null {
  let node: TSESTree.Node = start;
  let parent: TSESTree.Node | undefined = node.parent;

  /**
   * The value leaves a function: name it after the function, or, for an
   * anonymous callback (`Array.from(..., () => chars[...])`), keep following
   * the call it was passed to.
   */
  const leave = (fn: TSESTree.FunctionLike): string | null | 'continue' => {
    const name = functionName(fn);
    if (name) return name;
    if (fn.parent?.type === AST_NODE_TYPES.CallExpression && fn.parent.arguments.includes(fn as TSESTree.CallExpressionArgument)) {
      node = fn.parent;
      parent = node.parent;
      return 'continue';
    }
    return null;
  };

  while (parent) {
    switch (parent.type) {
      case AST_NODE_TYPES.VariableDeclarator:
        return parent.init === node ? nameOf(parent.id) : null;
      case AST_NODE_TYPES.AssignmentExpression:
        return parent.right === node ? nameOf(parent.left) : null;
      case AST_NODE_TYPES.Property:
      case AST_NODE_TYPES.PropertyDefinition:
        return parent.value === node ? nameOf(parent.key) : null;
      case AST_NODE_TYPES.AssignmentPattern:
        return parent.right === node ? nameOf(parent.left) : null;
      case AST_NODE_TYPES.ReturnStatement: {
        let fn: TSESTree.Node | undefined = parent.parent;
        while (fn && !isFunction(fn)) fn = fn.parent;
        if (!fn) return null;
        const result = leave(fn);
        if (result !== 'continue') return result;
        continue;
      }
      case AST_NODE_TYPES.ArrowFunctionExpression: {
        // Expression body: `const makeToken = () => Math.random().toString(36)`
        if (parent.body !== node) return null;
        const result = leave(parent);
        if (result !== 'continue') return result;
        continue;
      }
      default:
        if (parent.type.endsWith('Statement') || parent.type.endsWith('Declaration') || isFunction(parent)) return null;
    }
    node = parent;
    parent = parent.parent;
  }
  return null;
}

type MessageIds = 'insecureRandom';

export const noInsecureRandom = createRule<[], MessageIds>({
  name: 'no-insecure-random',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow `Math.random()` for values that must be unguessable: tokens, secrets, passwords, one-time codes, nonces, salts, session ids and reset or invite codes. `Math.random()` is not cryptographically secure, and its output can be predicted. AI tools generate `Math.random().toString(36).slice(2)` as a token constantly.',
    },
    schema: [],
    messages: {
      insecureRandom:
        '`{{name}}` is made with Math.random(), which is predictable and not suitable for secrets. Use `crypto.randomBytes(32).toString("hex")` or `crypto.randomUUID()` in Node, or `crypto.getRandomValues()` in the browser.',
    },
  },
  defaultOptions: [],
  create(context) {
    const filename = context.physicalFilename || context.filename;
    if (isNonProductionFile(filename)) return {};

    return {
      CallExpression(node): void {
        if (!isMathRandom(node)) return;
        const name = destinationName(node);
        if (name && SECRET_NAME.test(name) && !NOT_A_SECRET.test(name)) context.report({ node, messageId: 'insecureRandom', data: { name } });
      },
    };
  },
});

export default noInsecureRandom;
