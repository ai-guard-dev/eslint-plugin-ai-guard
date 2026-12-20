import { ESLintUtils, AST_NODE_TYPES } from '@typescript-eslint/utils';
import type { TSESTree } from '@typescript-eslint/utils';

const createRule = ESLintUtils.RuleCreator(
  (name) => `https://github.com/ai-guard-dev/eslint-plugin-ai-guard/blob/main/docs/rules/${name}.md`
);

function normalizeStatementText(source: string): string {
  return source.replace(/\s+/g, ' ').trim();
}

/**
 * Minimum source-code length for a statement to be considered a "meaningful"
 * duplicate (M5). Statements shorter than 30 characters (e.g. `return null;`,
 * `x += 1;`) are too likely to appear legitimately in adjacent code, so we
 * skip them to avoid noisy false positives. The threshold is intentionally
 * conservative — it favours precision over recall for short blocks, while
 * still catching the longer copy-paste blocks that are the real target.
 */
function isLikelyMeaningfulStatement(node: TSESTree.Statement, sourceCodeText: string): boolean {
  if (
    node.type === AST_NODE_TYPES.EmptyStatement ||
    node.type === AST_NODE_TYPES.BreakStatement ||
    node.type === AST_NODE_TYPES.ContinueStatement
  ) {
    return false;
  }

  return sourceCodeText.length >= 30;
}

export const noDuplicateLogicBlock = createRule({
  name: 'no-duplicate-logic-block',
  meta: {
    type: 'suggestion',
    docs: {
      description:
        'Disallow consecutive duplicated logic statements. AI tools often copy-paste the same logic block with minimal or no changes, which should usually be extracted or consolidated.',
    },
    fixable: undefined,
    schema: [],
    messages: {
      duplicateLogic:
        'Duplicate consecutive logic block detected. AI-generated code often repeats the same block. Delete the repeated block if it is an accidental copy, or extract it into one function and call that.',
    },
  },
  defaultOptions: [],
  create(context) {
    const checkStatementList = (statements: TSESTree.Statement[]): void => {
      if (statements.length < 2) {
        return;
      }

      for (let i = 0; i < statements.length - 1; i += 1) {
        const current = statements[i];
        const next = statements[i + 1];

        const currentTextRaw = context.sourceCode.getText(current);
        const nextTextRaw = context.sourceCode.getText(next);

        if (!isLikelyMeaningfulStatement(current, currentTextRaw)) {
          continue;
        }

        if (!isLikelyMeaningfulStatement(next, nextTextRaw)) {
          continue;
        }

        const currentText = normalizeStatementText(currentTextRaw);
        const nextText = normalizeStatementText(nextTextRaw);

        if (currentText === nextText) {
          context.report({
            node: next,
            messageId: 'duplicateLogic',
          });
        }
      }
    };

    return {
      Program(node) {
        checkStatementList(node.body);
      },

      BlockStatement(node) {
        checkStatementList(node.body);
      },
    };
  },
});

export default noDuplicateLogicBlock;
