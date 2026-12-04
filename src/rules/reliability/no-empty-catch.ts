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

    /** 'ok' when the block has statements or an explaining comment. */
    function emptiness(body: TSESTree.BlockStatement): 'ok' | 'empty' | 'placeholder' {
      if (body.body.length > 0) return 'ok';
      const comments = sourceCode.getCommentsInside(body);
      const placeholderOnly = comments.length > 0 && comments.every((c) => PLACEHOLDER_COMMENT.test(c.value));
      // A comment that explains why the block is empty is a deliberate choice.
      if (comments.length > 0 && !placeholderOnly) return 'ok';
      return placeholderOnly ? 'placeholder' : 'empty';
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

export default noEmptyCatch;
