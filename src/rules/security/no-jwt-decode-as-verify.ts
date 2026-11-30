import { ESLintUtils, AST_NODE_TYPES } from '@typescript-eslint/utils';
import type { TSESTree } from '@typescript-eslint/utils';
import { isNonProductionFile } from '../../utils/file-context';

const createRule = ESLintUtils.RuleCreator(
  (name) => `https://github.com/ai-guard-dev/eslint-plugin-ai-guard/blob/main/docs/rules/${name}.md`
);

const JWT_SOURCE = 'jsonwebtoken';

type MessageIds = 'decodeWithoutVerify';

export const noJwtDecodeAsVerify = createRule<[], MessageIds>({
  name: 'no-jwt-decode-as-verify',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow reading a token with `jsonwebtoken`\'s `decode()` in a file that never calls `verify()`. `decode()` does not check the signature, so anyone can write a token with any user id or role and it is accepted. AI tools reach for `decode` because it needs no secret.',
    },
    schema: [],
    messages: {
      decodeWithoutVerify:
        '`decode()` reads the token without checking its signature, and nothing in this file calls `verify()`. Anyone can forge a token with any claims. Use `jwt.verify(token, secret, { algorithms: ["HS256"] })` (or your key and algorithm) and trust only its result.',
    },
  },
  defaultOptions: [],
  create(context) {
    const filename = context.physicalFilename || context.filename;
    if (isNonProductionFile(filename)) return {};

    /** Local names bound to the module (`import jwt from`, `import * as jwt`, `const jwt = require`). */
    const moduleNames = new Set<string>();
    /** Local names bound to `decode` / `verify` imported by name. */
    const decodeNames = new Set<string>();
    const verifyNames = new Set<string>();
    const decodeCalls: TSESTree.CallExpression[] = [];
    let verifies = false;

    function bindRequire(node: TSESTree.VariableDeclarator): void {
      const init = node.init;
      if (
        !init || init.type !== AST_NODE_TYPES.CallExpression || init.callee.type !== AST_NODE_TYPES.Identifier ||
        init.callee.name !== 'require' || init.arguments[0]?.type !== AST_NODE_TYPES.Literal || init.arguments[0].value !== JWT_SOURCE
      ) return;
      if (node.id.type === AST_NODE_TYPES.Identifier) moduleNames.add(node.id.name);
      if (node.id.type === AST_NODE_TYPES.ObjectPattern) {
        for (const p of node.id.properties) {
          if (p.type !== AST_NODE_TYPES.Property || p.key.type !== AST_NODE_TYPES.Identifier || p.value.type !== AST_NODE_TYPES.Identifier) continue;
          if (p.key.name === 'decode') decodeNames.add(p.value.name);
          if (p.key.name === 'verify') verifyNames.add(p.value.name);
        }
      }
    }

    return {
      ImportDeclaration(node): void {
        if (node.source.value !== JWT_SOURCE) return;
        for (const spec of node.specifiers) {
          if (spec.type === AST_NODE_TYPES.ImportSpecifier) {
            const imported = spec.imported.type === AST_NODE_TYPES.Identifier ? spec.imported.name : String(spec.imported.value);
            if (imported === 'decode') decodeNames.add(spec.local.name);
            if (imported === 'verify') verifyNames.add(spec.local.name);
          } else {
            moduleNames.add(spec.local.name);
          }
        }
      },
      VariableDeclarator: bindRequire,
      CallExpression(node): void {
        const callee = node.callee;
        let method: string | null = null;
        if (callee.type === AST_NODE_TYPES.Identifier) {
          if (decodeNames.has(callee.name)) method = 'decode';
          else if (verifyNames.has(callee.name)) method = 'verify';
        } else if (
          callee.type === AST_NODE_TYPES.MemberExpression && !callee.computed &&
          callee.object.type === AST_NODE_TYPES.Identifier && moduleNames.has(callee.object.name) &&
          callee.property.type === AST_NODE_TYPES.Identifier
        ) {
          method = callee.property.name;
        }
        if (method === 'decode') decodeCalls.push(node);
        if (method === 'verify') verifies = true;
      },
      'Program:exit'(): void {
        if (verifies) return; // decode next to verify is usually reading the header or exp
        for (const call of decodeCalls) context.report({ node: call, messageId: 'decodeWithoutVerify' });
      },
    };
  },
});

export default noJwtDecodeAsVerify;
