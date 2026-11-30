import { ESLintUtils, AST_NODE_TYPES } from '@typescript-eslint/utils';
import type { TSESTree } from '@typescript-eslint/utils';
import { isNonProductionFile } from '../../utils/file-context';

const createRule = ESLintUtils.RuleCreator(
  (name) => `https://github.com/ai-guard-dev/eslint-plugin-ai-guard/blob/main/docs/rules/${name}.md`
);

function property(obj: TSESTree.ObjectExpression, key: string): TSESTree.Property | null {
  for (const p of obj.properties) {
    if (p.type !== AST_NODE_TYPES.Property || p.computed) continue;
    const name = p.key.type === AST_NODE_TYPES.Identifier ? p.key.name : p.key.type === AST_NODE_TYPES.Literal ? String(p.key.value) : null;
    if (name === key) return p;
  }
  return null;
}

const isTrue = (n: TSESTree.Node): boolean => n.type === AST_NODE_TYPES.Literal && n.value === true;

/** `req.headers.origin`, `request.headers.get('origin')`, `ctx.get('Origin')`: whatever origin the request claims. */
function isRequestOrigin(n: TSESTree.Node): boolean {
  if (n.type === AST_NODE_TYPES.MemberExpression && !n.computed && n.property.type === AST_NODE_TYPES.Identifier && n.property.name === 'origin') {
    return n.object.type === AST_NODE_TYPES.MemberExpression && !n.object.computed &&
      n.object.property.type === AST_NODE_TYPES.Identifier && n.object.property.name === 'headers';
  }
  if (n.type === AST_NODE_TYPES.CallExpression && n.arguments[0]?.type === AST_NODE_TYPES.Literal && typeof n.arguments[0].value === 'string') {
    return n.arguments[0].value.toLowerCase() === 'origin' && n.callee.type === AST_NODE_TYPES.MemberExpression;
  }
  return false;
}

/** `(origin, cb) => cb(null, true)` and `(origin, callback) => { callback(null, true); }`: allows every origin. */
function isAllowAllCallback(n: TSESTree.Node): boolean {
  if (n.type !== AST_NODE_TYPES.ArrowFunctionExpression && n.type !== AST_NODE_TYPES.FunctionExpression) return false;
  const cb = n.params[1];
  if (!cb || cb.type !== AST_NODE_TYPES.Identifier) return false;
  const body = n.body;
  const statements = body.type === AST_NODE_TYPES.BlockStatement ? body.body : [{ type: AST_NODE_TYPES.ExpressionStatement, expression: body } as TSESTree.ExpressionStatement];
  if (statements.length !== 1 || statements[0].type !== AST_NODE_TYPES.ExpressionStatement) return false;
  const call = statements[0].expression;
  return (
    call.type === AST_NODE_TYPES.CallExpression && call.callee.type === AST_NODE_TYPES.Identifier && call.callee.name === cb.name &&
    call.arguments.length === 2 && call.arguments[0].type === AST_NODE_TYPES.Literal && call.arguments[0].value === null && isTrue(call.arguments[1])
  );
}

type MessageIds = 'reflectWithCredentials' | 'headerReflection';

export const noPermissiveCors = createRule<[], MessageIds>({
  name: 'no-permissive-cors',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow CORS configuration that accepts every origin together with credentials: `cors({ origin: true, credentials: true })`, an origin callback that always allows, or echoing the request\'s Origin header back with `Access-Control-Allow-Credentials: true`. Any website can then make requests with the user\'s cookies and read the responses. AI tools write this to make a CORS error go away.',
    },
    schema: [],
    messages: {
      reflectWithCredentials:
        'This CORS configuration accepts every origin and sends credentials. Any website can call this API with the user\'s cookies and read the response. List the allowed origins: `origin: ["https://app.example.com"]`.',
      headerReflection:
        'Access-Control-Allow-Origin echoes the request\'s Origin header while credentials are allowed, so every website is trusted with the user\'s cookies. Compare the origin against an allow-list before echoing it.',
    },
  },
  defaultOptions: [],
  create(context) {
    const filename = context.physicalFilename || context.filename;
    if (isNonProductionFile(filename)) return {};

    // Header reflection is reported per function, when that function also allows credentials.
    const scopes: Array<{ reflections: TSESTree.Node[]; credentials: boolean }> = [{ reflections: [], credentials: false }];
    const enter = (): void => { scopes.push({ reflections: [], credentials: false }); };
    const exit = (): void => {
      const scope = scopes.pop();
      if (scope?.credentials) for (const node of scope.reflections) context.report({ node, messageId: 'headerReflection' });
    };

    function headerCall(node: TSESTree.CallExpression): void {
      if (node.callee.type !== AST_NODE_TYPES.MemberExpression || node.callee.property.type !== AST_NODE_TYPES.Identifier) return;
      if (!/^(?:setHeader|header|set|append)$/.test(node.callee.property.name)) return;
      const [name, value] = node.arguments;
      if (name?.type !== AST_NODE_TYPES.Literal || typeof name.value !== 'string' || !value) return;
      const header = name.value.toLowerCase();
      const scope = scopes[scopes.length - 1];
      if (header === 'access-control-allow-origin' && isRequestOrigin(value)) scope.reflections.push(node);
      if (header === 'access-control-allow-credentials' && ((value.type === AST_NODE_TYPES.Literal && String(value.value) === 'true') || isTrue(value))) {
        scope.credentials = true;
      }
    }

    return {
      ObjectExpression(node): void {
        const credentials = property(node, 'credentials');
        const origin = property(node, 'origin');
        if (!credentials || !origin || !isTrue(credentials.value)) return;
        const value = origin.value;
        if (isTrue(value) || isRequestOrigin(value) || isAllowAllCallback(value)) {
          context.report({ node: origin, messageId: 'reflectWithCredentials' });
        }
      },
      CallExpression: headerCall,
      FunctionDeclaration: enter,
      'FunctionDeclaration:exit': exit,
      FunctionExpression: enter,
      'FunctionExpression:exit': exit,
      ArrowFunctionExpression: enter,
      'ArrowFunctionExpression:exit': exit,
      'Program:exit': exit,
    };
  },
});

export default noPermissiveCors;
