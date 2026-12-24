import { ESLintUtils, AST_NODE_TYPES, type TSESLint, type TSESTree } from '@typescript-eslint/utils';

const createRule = ESLintUtils.RuleCreator(
  (name) => `https://github.com/ai-guard-dev/eslint-plugin-ai-guard/blob/main/docs/rules/${name}.md`
);

/** A comment that only marks missing work ("TODO: handle error") does not explain an empty catch. */
const PLACEHOLDER_COMMENT = /^\s*(?:TODO|FIXME|XXX)\b/i;

export const noEmptyCatch = createRule({
  name: 'no-empty-catch',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow empty catch blocks and empty promise rejection handlers (`.catch(() => {})`, `.then(f, () => {})`). AI tools frequently generate try/catch with empty catch bodies that silently swallow errors, hiding failures in production. A comment explaining why the block is empty is accepted; a TODO, FIXME or XXX comment is not. There is no automatic fix, so `--fix` cannot hide the problem; an editor suggestion rethrows the error.',
    },
    hasSuggestions: true,
    schema: [],
    messages: {
      emptyCatch:
        'Catch block is empty. AI tools frequently generate empty catch blocks that silently swallow errors. Handle the error (log, rethrow, or recover), or add a comment explaining why it is intentionally empty.',
      placeholderCatch:
        'Catch block only has a TODO comment, so the error is still swallowed. Handle the error (log, rethrow, or recover), or replace the TODO with a comment explaining why ignoring it is safe.',
      rethrow: 'Rethrow the error.',
    },
  },
  defaultOptions: [],
  create(context) {
    const sourceCode = context.sourceCode;

    function rethrowFix(node: TSESTree.CatchClause): TSESLint.ReportFixFunction | null {
      if (node.param === null) {
        // `catch {}` has no binding to rethrow; add one.
        return (fixer) => fixer.replaceText(node, 'catch (error) { throw error; }');
      }
      if (node.param.type === 'Identifier') {
        const name = node.param.name;
        return (fixer) => fixer.replaceText(node.body, `{ throw ${name}; }`);
      }
      // A destructured binding has no single value to rethrow.
      return null;
    }

    /**
     * A comment at the end of the same line explains the empty handler from
     * just outside it: `chime.play().catch(() => {}); // autoplay is blocked`.
     * A comment on the line above is not enough: it usually describes the
     * statement ("// load articles"), not the swallowed error. TODO-style
     * comments do not count.
     */
    function hasTrailingExplanation(node: TSESTree.Node): boolean {
      let statement: TSESTree.Node = node;
      while (statement.parent && !/Statement$|Declaration$/.test(statement.type)) statement = statement.parent;
      const line = node.loc.end.line;
      return sourceCode
        .getCommentsAfter(statement)
        .some((c) => c.loc.start.line === line && isExplanation(c.value));
    }

    /** 'ok' when the block has statements or an explaining comment. */
    function emptiness(body: TSESTree.BlockStatement): 'ok' | 'empty' | 'placeholder' {
      if (body.body.length > 0) return 'ok';
      const comments = sourceCode.getCommentsInside(body);
      // A comment that explains why the block is empty is a deliberate choice.
      // A TODO or a tool directive (`// eslint-disable-next-line`) explains nothing.
      if (comments.some((c) => isExplanation(c.value))) return 'ok';
      return comments.some((c) => PLACEHOLDER_COMMENT.test(c.value)) ? 'placeholder' : 'empty';
    }

    /** Rethrow from an empty rejection handler, naming the parameter if needed. */
    function handlerRethrowFix(fn: TSESTree.ArrowFunctionExpression | TSESTree.FunctionExpression): TSESLint.ReportFixFunction | null {
      const param = fn.params[0];
      if (param && param.type !== AST_NODE_TYPES.Identifier) return null;
      const name = param ? param.name : 'error';
      const body = fn.body as TSESTree.BlockStatement;
      return (fixer) => {
        const fixes = [fixer.replaceText(body, `{ throw ${name}; }`)];
        if (!param) {
          const open = sourceCode.getTokenBefore(body, (t) => t.value === '(');
          const close = open && sourceCode.getTokenAfter(open);
          if (open && close?.value === ')') fixes.push(fixer.insertTextAfter(open, 'error'));
        }
        return fixes;
      };
    }

    return {
      // promise.catch(() => {}), promise.then(onFulfilled, () => {})
      CallExpression(node) {
        const callee = node.callee;
        if (callee.type !== AST_NODE_TYPES.MemberExpression || callee.computed) return;
        if (callee.property.type !== AST_NODE_TYPES.Identifier) return;
        const method = callee.property.name;
        const handler = method === 'catch' && node.arguments.length === 1
          ? node.arguments[0]
          : method === 'then' && node.arguments.length === 2
            ? node.arguments[1]
            : null;
        if (!handler) return;
        if (handler.type !== AST_NODE_TYPES.ArrowFunctionExpression && handler.type !== AST_NODE_TYPES.FunctionExpression) return;
        if (handler.body.type !== AST_NODE_TYPES.BlockStatement) return;
        const state = emptiness(handler.body);
        if (state === 'ok') return;
        if (state === 'empty' && (isBestEffortCall(callee.object) || hasTrailingExplanation(node))) return;
        const fix = handlerRethrowFix(handler);
        context.report({
          node: handler,
          messageId: state === 'placeholder' ? 'placeholderCatch' : 'emptyCatch',
          suggest: fix ? [{ messageId: 'rethrow', fix }] : [],
        });
      },

      CatchClause(node) {
        const state = emptiness(node.body);
        if (state === 'ok') return;
        if (state === 'empty' && (tryOnlyCleansUp(node.parent) || hasTrailingExplanation(node))) return;
        const placeholderOnly = state === 'placeholder';

        const fix = rethrowFix(node);
        context.report({
          node,
          messageId: placeholderOnly ? 'placeholderCatch' : 'emptyCatch',
          suggest: fix ? [{ messageId: 'rethrow', fix }] : [],
        });
      },
    };
  },
});

/**
 * Tool directives (`eslint-disable-line`, `@ts-expect-error`, `istanbul ignore`)
 * are instructions to a tool, not a reason for the reader. Only directive
 * syntax counts: "ESLint is optional here" is an explanation.
 */
const DIRECTIVE_COMMENT = /^\s*(?:(?:eslint|oxlint|ai-guard)-(?:disable|enable|env)\b|eslint\s+[\w@/-]+\s*:|biome-ignore|@ts-|prettier-ignore|(?:istanbul|c8|v8)\s+ignore\b|jshint\s+[\w-]+\s*:|jscs:|noqa\b|type:\s*ignore)/i;

/** The reason written into a directive: `eslint-disable-line no-empty -- why`, `biome-ignore lint/x: why`. */
const DIRECTIVE_REASON = /\s--+\s+(\S[\s\S]*)$|^\s*biome-ignore(?:-\w+)?\s+[\w/]+\s*:\s*(\S[\s\S]*)$/i;

/**
 * A directive reason that says nothing: `-- ok`, `-- ignore this`, `-- .`. Only a
 * reason made up entirely of filler counts, so `-- SSR` and `-- ok, storage is
 * optional` are still explanations.
 */
const FILLER_REASON = /^(?:[^\p{L}\p{N}]*|\W*(?:(?:it'?s|its|this is|that'?s)\s+)?(?:ok(?:ay)?|fine|good|ignored?|ignore (?:this|it|error|errors)|needed|skip(?:ped)?|disabled?|suppress(?:ed)?|temp(?:orary)?|wip|fix(?: lint)?|lint|eslint|none|n\/?a|no reason|reason|because|yes|done)\W*)$/iu;

function isExplanation(text: string): boolean {
  if (text.trim().length === 0 || PLACEHOLDER_COMMENT.test(text)) return false;
  if (!DIRECTIVE_COMMENT.test(text)) return true;
  const match = DIRECTIVE_REASON.exec(text);
  const reason = match?.[1] ?? match?.[2];
  return reason !== undefined && !PLACEHOLDER_COMMENT.test(reason) && !FILLER_REASON.test(reason);
}

/**
 * Methods that release or stop something. When releasing fails there is
 * usually nothing left to do, and in an error path a second error would hide
 * the first: `await client.end().catch(() => {})`.
 */
const CLEANUP_METHODS = new Set([
  'end', 'close', 'cancel', 'stop', 'destroy', 'disconnect', 'abort', 'kill', 'quit',
  'release', 'dispose', 'terminate', 'unsubscribe', 'unlink', 'rm', 'rmdir', 'unwatch',
  'removeListener', 'off', 'closeSync', 'unlinkSync', 'rmSync',
]);

function cleanupMethodOf(node: TSESTree.Node): string | null {
  let current = node;
  if (current.type === AST_NODE_TYPES.AwaitExpression) current = current.argument;
  if (current.type === AST_NODE_TYPES.ChainExpression) current = current.expression;
  if (current.type !== AST_NODE_TYPES.CallExpression) return null;
  const callee = current.callee;
  if (callee.type !== AST_NODE_TYPES.MemberExpression || callee.computed || callee.property.type !== AST_NODE_TYPES.Identifier) {
    return null;
  }
  return CLEANUP_METHODS.has(callee.property.name) ? callee.property.name : null;
}

/** `x.close().catch(...)`, or `fetch(url, { keepalive: true }).catch(...)` (a telemetry beacon). */
function isBestEffortCall(node: TSESTree.Node): boolean {
  if (cleanupMethodOf(node)) return true;
  if (node.type !== AST_NODE_TYPES.CallExpression) return false;
  if (node.callee.type !== AST_NODE_TYPES.Identifier || node.callee.name !== 'fetch') return false;
  const options = node.arguments[1];
  return (
    options?.type === AST_NODE_TYPES.ObjectExpression &&
    options.properties.some(
      (p) =>
        p.type === AST_NODE_TYPES.Property &&
        p.key.type === AST_NODE_TYPES.Identifier &&
        p.key.name === 'keepalive' &&
        p.value.type === AST_NODE_TYPES.Literal &&
        p.value.value === true,
    )
  );
}

/** `try { await db.close(); } catch {}`: the try block only releases something. */
function tryOnlyCleansUp(tryStatement: TSESTree.Node | undefined): boolean {
  if (tryStatement?.type !== AST_NODE_TYPES.TryStatement) return false;
  const statements = tryStatement.block.body;
  return (
    statements.length > 0 &&
    statements.every((st) => st.type === AST_NODE_TYPES.ExpressionStatement && cleanupMethodOf(st.expression) !== null)
  );
}

export default noEmptyCatch;
