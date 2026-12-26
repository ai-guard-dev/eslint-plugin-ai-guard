import { ESLintUtils, AST_NODE_TYPES, ASTUtils } from '@typescript-eslint/utils';
import type { TSESTree, TSESLint } from '@typescript-eslint/utils';
import { isTestFile } from '../../utils/file-context';

const createRule = ESLintUtils.RuleCreator(
  (name) => `https://github.com/ai-guard-dev/eslint-plugin-ai-guard/blob/main/docs/rules/${name}.md`
);

/**
 * Methods and functions that validate data against a schema: zod (`parse`,
 * `safeParse`), valibot (`parse(Schema, data)`), yup/joi (`validate`,
 * `validateSync`), superstruct (`assert`, `create`, `is`), io-ts (`decode`),
 * ajv (`validate(data)`), class-validator (`plainToInstance`).
 */
const VALIDATOR_NAMES = new Set([
  'parse', 'safeParse', 'parseAsync', 'safeParseAsync', 'validate', 'validateSync', 'validateAsync',
  'assert', 'is', 'create', 'decode', 'check', 'cast', 'plainToInstance', 'plainToClass',
]);

function isValidatorCall(call: TSESTree.CallExpression): boolean {
  const callee = call.callee;
  // JSON.parse(JSON.parse(x)) is not validation.
  if (callee.type === AST_NODE_TYPES.MemberExpression && callee.object.type === AST_NODE_TYPES.Identifier && callee.object.name === 'JSON') return false;
  const name = callee.type === AST_NODE_TYPES.Identifier ? callee.name
    : callee.type === AST_NODE_TYPES.MemberExpression && !callee.computed && callee.property.type === AST_NODE_TYPES.Identifier ? callee.property.name
    : null;
  return name !== null && VALIDATOR_NAMES.has(name);
}

// Files where JSON.parse on internal data is expected and safe
const INTERNAL_FILE_PATTERNS = [
  /[\\/]debug[\\/]/i,
  /[\\/]scripts[\\/]/i,
  /[\\/]tools[\\/]/i,
  /[\\/]migrations?[\\/]/i,
  /[\\/]seeds?[\\/]/i,
  /[\\/]fixtures[\\/]/i,
  /\bcheck[-_]server/i,
  /\bdebug[-_]server/i,
  /\bdiagnostics/i,
  /\bseed\./i,
  /\bmigrat(?:e|ion)\./i,
  /\bsetup\./i,
  /\bscaffold\./i,
  /\btest[-_].*\.js$/i,
];

function isInternalToolingFile(filePath: string): boolean {
  return INTERNAL_FILE_PATTERNS.some((p) => p.test(filePath));
}

const UNTRUSTED_IDENTIFIER_NAMES = [
  'input',
  'userInput',
  'rawBody',
  'payload',
  'body',
  'query',
  'param',
  'params',
  'data',
  'requestBody',
] as const;

function isJsonParseCall(node: TSESTree.CallExpression): boolean {
  return (
    node.callee.type === AST_NODE_TYPES.MemberExpression &&
    node.callee.object.type === AST_NODE_TYPES.Identifier &&
    node.callee.object.name === 'JSON' &&
    node.callee.property.type === AST_NODE_TYPES.Identifier &&
    node.callee.property.name === 'parse'
  );
}

function isLikelyUntrustedSource(node: TSESTree.Node): boolean {
  if (node.type === AST_NODE_TYPES.Identifier) {
    return UNTRUSTED_IDENTIFIER_NAMES.includes(
      node.name as (typeof UNTRUSTED_IDENTIFIER_NAMES)[number]
    );
  }

  if (node.type === AST_NODE_TYPES.MemberExpression) {
    // req.body, req.query, req.params, request.body
    if (
      node.object.type === AST_NODE_TYPES.Identifier &&
      ['req', 'request'].includes(node.object.name) &&
      node.property.type === AST_NODE_TYPES.Identifier &&
      ['body', 'query', 'params'].includes(node.property.name)
    ) {
      return true;
    }

    // window.location.hash/search
    if (
      node.object.type === AST_NODE_TYPES.MemberExpression &&
      node.object.object.type === AST_NODE_TYPES.Identifier &&
      node.object.object.name === 'window' &&
      node.object.property.type === AST_NODE_TYPES.Identifier &&
      node.object.property.name === 'location' &&
      node.property.type === AST_NODE_TYPES.Identifier &&
      ['hash', 'search'].includes(node.property.name)
    ) {
      return true;
    }
  }

  return false;
}

/** Names that mark a value as coming from outside the program: a request, a response, a message, a URL. */
const OUTSIDE_WORDS = new Set([
  'req', 'request', 'res', 'response', 'resp', 'ctx', 'context', 'event', 'evt', 'message', 'msg', 'url', 'params',
  'query', 'search', 'location', 'body', 'raw', 'payload', 'input', 'form', 'headers', 'fetch', 'axios', 'http',
  'https', 'stream', 'stdin', 'prompt', 'upload', 'cookie', 'cookies', 'webhook', 'user',
]);
/** Ambiguous as part of a longer name (`socketPath`, `contextText`), telling on their own. */
const OUTSIDE_NAMES = new Set(['c', 'e', 'text', 'ws', 'socket', 'localStorage', 'sessionStorage']);

function namesOutsideSource(node: TSESTree.Node): boolean {
  if (node.type === AST_NODE_TYPES.Identifier) {
    if (OUTSIDE_NAMES.has(node.name)) return true;
    return node.name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().split('_').some((w) => OUTSIDE_WORDS.has(w));
  }
  for (const [key, value] of Object.entries(node as unknown as Record<string, unknown>)) {
    if (key === 'parent') continue;
    for (const child of Array.isArray(value) ? value : [value]) {
      if (child && typeof child === 'object' && 'type' in child && namesOutsideSource(child as TSESTree.Node)) return true;
    }
  }
  return false;
}

function calledName(call: TSESTree.CallExpression): string | null {
  if (call.callee.type === AST_NODE_TYPES.Identifier) return call.callee.name;
  if (call.callee.type === AST_NODE_TYPES.MemberExpression && call.callee.property.type === AST_NODE_TYPES.Identifier) return call.callee.property.name;
  return null;
}

/** `redis.get(key)`, `cache.get(key)`: the program reads back what it stored, whatever the key is called. */
function isStoreRead(call: TSESTree.CallExpression): boolean {
  if (call.callee.type !== AST_NODE_TYPES.MemberExpression || !/^(?:get|hget|getex|getdel)$/i.test(calledName(call) ?? '')) return false;
  const object = call.callee.object;
  const name = object.type === AST_NODE_TYPES.Identifier ? object.name
    : object.type === AST_NODE_TYPES.MemberExpression && object.property.type === AST_NODE_TYPES.Identifier ? object.property.name
    : '';
  return /(?:redis|cache|kv)(?:client)?$/i.test(name);
}

/**
 * A generic name (`data`, `body`) whose origin is visible and is not a request:
 * the callback of `fs.readFile`, a file or cache read, or another call that
 * mentions nothing from outside. Unknown origins stay reported.
 */
function comesFromInside(id: TSESTree.Identifier, sourceCode: Readonly<TSESLint.SourceCode>): boolean {
  const variable = ASTUtils.findVariable(sourceCode.getScope(id), id);
  const def = variable?.defs[0];
  if (!variable || !def || variable.defs.length !== 1) return false;
  if (def.type === 'Parameter') {
    const call = def.node.parent;
    return call?.type === AST_NODE_TYPES.CallExpression && call.arguments.some((a) => a === def.node) && calledName(call) === 'readFile';
  }
  if (def.type !== 'Variable' || (def.node as TSESTree.VariableDeclarator).id.type !== AST_NODE_TYPES.Identifier) return false;
  const writes = variable.references.filter((ref) => ref.isWrite());
  return writes.length > 0 && writes.every((ref) => {
    let value = ref.writeExpr as TSESTree.Node | null | undefined;
    if (value?.type === AST_NODE_TYPES.AwaitExpression) value = value.argument;
    if (value?.type !== AST_NODE_TYPES.CallExpression) return false;
    return isStoreRead(value) || /^readFile(?:Sync)?$/.test(calledName(value) ?? '') || !namesOutsideSource(value);
  });
}

/** `verifySignature(body, …)`, `timingSafeEqual(…)`, `verifyWebhook(…)`. */
const SIGNATURE_CHECK = /signature|^timingSafeEqual$|^verify\w*(?:Webhook|Hmac)|^constructEvent$/i;

/** The sender's signature over this value is checked earlier in the same function. */
function isSignatureChecked(id: TSESTree.Identifier, sourceCode: Readonly<TSESLint.SourceCode>): boolean {
  const variable = ASTUtils.findVariable(sourceCode.getScope(id), id);
  return !!variable?.references.some((ref) => {
    const use = ref.identifier.parent;
    return use?.type === AST_NODE_TYPES.CallExpression && use.range[1] <= id.range[0] &&
      use.arguments.some((a) => a === ref.identifier) && SIGNATURE_CHECK.test(calledName(use) ?? '');
  });
}

export const noUnsafeDeserialize = createRule({
  name: 'no-unsafe-deserialize',
  meta: {
    type: 'suggestion',
    docs: {
      description:
        'Disallow JSON.parse() on likely untrusted input without visible validation. AI tools frequently parse request/user payloads directly, which can introduce unsafe deserialization and downstream injection risks.',
    },
    fixable: undefined,
    schema: [],
    messages: {
      unsafeDeserialize:
        'JSON.parse() on likely untrusted input without visible schema validation. Validate the parsed value with a schema before using it: `const data = Schema.parse(JSON.parse(raw))` (zod), or valibot/ajv/joi.',
    },
  },
  defaultOptions: [],
  create(context) {
    // Suppress in internal tooling files where JSON.parse on internal data is expected
    const filePath = context.filename ?? context.getFilename?.() ?? '';
    if (isInternalToolingFile(filePath) || isTestFile(filePath)) return {};

    /**
     * The parsed value goes straight into a schema check (`Schema.parse(JSON.parse(body))`),
     * or into a variable that a schema check later reads (`const data = JSON.parse(body);
     * const result = Schema.safeParse(data)`).
     */
    function isValidated(parseCall: TSESTree.CallExpression): boolean {
      let child: TSESTree.Node = parseCall;
      let parent = parseCall.parent;
      while (parent && (parent.type === AST_NODE_TYPES.AwaitExpression || parent.type === AST_NODE_TYPES.TSAsExpression || parent.type === AST_NODE_TYPES.TSNonNullExpression)) {
        child = parent;
        parent = parent.parent;
      }
      if (parent?.type === AST_NODE_TYPES.CallExpression && parent.arguments.includes(child as TSESTree.CallExpressionArgument) && isValidatorCall(parent)) return true;
      if (parent?.type === AST_NODE_TYPES.VariableDeclarator && parent.id.type === AST_NODE_TYPES.Identifier) {
        const variable = ASTUtils.findVariable(context.sourceCode.getScope(parent), parent.id);
        return !!variable?.references.some((ref) => {
          const use = ref.identifier.parent;
          return !ref.init && use?.type === AST_NODE_TYPES.CallExpression && use.arguments.some((a) => a === ref.identifier) && isValidatorCall(use);
        });
      }
      return false;
    }

    return {
      CallExpression(node) {
        if (!isJsonParseCall(node)) {
          return;
        }

        const inputArg = node.arguments[0];
        if (!inputArg) {
          return;
        }

        if (isLikelyUntrustedSource(inputArg)) {
          if (isValidated(node)) return;
          if (
            inputArg.type === AST_NODE_TYPES.Identifier &&
            (comesFromInside(inputArg, context.sourceCode) || isSignatureChecked(inputArg, context.sourceCode))
          ) return;
          context.report({
            node,
            messageId: 'unsafeDeserialize',
          });
        }
      },
    };
  },
});

export default noUnsafeDeserialize;
