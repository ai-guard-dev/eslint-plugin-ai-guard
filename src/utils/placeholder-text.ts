/**
 * Wording that marks unfinished or elided code, shared by
 * ai-guard/no-placeholder-implementation (JavaScript) and the Python checks in
 * `ai-guard verify`, so both languages judge comments the same way.
 */

// ─── Elision comments ────────────────────────────────────────────────────────
// Left when a model rewrites a file and replaces code it did not reproduce
// with a marker. Shipping one usually means real code was deleted.

const CODE_NOUN =
  '(?:code|file|implementation|function|functions|component|components|class|logic|methods?|handlers?|routes?|tests?|cases|module|config|configuration|properties|fields|imports|exports|jsx|markup|styles?|content|body|types|interfaces|hooks|state|props|endpoints|queries|reducers|actions|selectors|middleware|helpers|utils|setup)';

const ELLIPSIS = '(?:\\.{3}|\\u2026)';

/** "rest of the code", "existing methods", "other tests". */
const SUBJECT =
  `(?:(?:all\\s+)?(?:the\\s+)?(?:rest|remainder)\\s+of\\s+(?:the\\s+|this\\s+|your\\s+)?${CODE_NOUN}` +
  `|(?:keep(?:ing)?\\s+)?(?:all\\s+)?(?:the\\s+|your\\s+)?(?:existing|previous|original|other|remaining|same|old|more)\\s+${CODE_NOUN})`;

/** "remains the same", "unchanged", "here", "omitted for brevity". */
const TAIL =
  '(?:\\s+(?:(?:remains?|stays?|is|are|left)\\s+)?(?:the same|unchanged|as is|as before|here|goes here|go here|omitted|elided|truncated|not shown|for brevity|omitted for brevity))';

const END = `\\s*(?:${ELLIPSIS})?\\s*[)\\].]?\\s*$`;

/** Forms that are elisions wherever they appear. */
const STRONG_ELISION: RegExp[] = [
  // "... existing code", "... rest of the code remains the same", "…(unchanged)"
  new RegExp(`^${ELLIPSIS}\\s*[(\\[]?\\s*${SUBJECT}${TAIL}?${END}`),
  new RegExp(`^${ELLIPSIS}\\s*[(\\[]?\\s*(?:unchanged|omitted|truncated|snip|same as (?:before|above))${END}`),
  // "existing code here", "other methods unchanged", "rest of the file stays the same"
  new RegExp(`^${SUBJECT}${TAIL}${END}`),
  // "your code here", "add your logic here", "implementation goes here"
  /^(?:\/\/\s*)?(?:todo:?\s*)?(?:your|add(?:\s+your)?|insert(?:\s+your)?|put(?:\s+your)?|implement(?:\s+your)?|write(?:\s+your)?)\s+(?:own\s+)?(?:code|logic|implementation|business logic)\s+(?:goes\s+)?here\b/,
  /^(?:the\s+)?(?:code|logic|implementation)\s+(?:goes|would go|omitted|truncated)\s+(?:here|for brevity)\b/,
];

/**
 * Forms that are also normal section labels ("// Rest of the implementation",
 * "// same as before"). They count only when no code follows before the block closes.
 */
const WEAK_ELISION: RegExp[] = [
  new RegExp(`^${SUBJECT}${END}`),
  new RegExp(`^[(\\[]?\\s*(?:unchanged|same as (?:before|above)|as before)${END}`),
];

/** Elision markers are short notes, not prose; long comments are documentation. */
const MAX_ELISION_COMMENT_LENGTH = 100;

/**
 * How strongly a comment reads as an elision marker, given its text lowercased
 * and trimmed: 'strong' wherever it appears, 'weak' only when no code follows
 * before the block closes, null when it is not one.
 */
export function elisionStrength(text: string): 'strong' | 'weak' | null {
  if (text.length === 0 || text.length > MAX_ELISION_COMMENT_LENGTH) return null;
  if (/^(?:eslint|ai-guard|@ts-|prettier|istanbul|c8|webpack|vite|noqa|type:|pragma|pylint|mypy|pyright|nosec|fmt:|isort:)/.test(text)) return null;
  if (STRONG_ELISION.some((pattern) => pattern.test(text))) return 'strong';
  if (WEAK_ELISION.some((pattern) => pattern.test(text))) return 'weak';
  return null;
}

// ─── Stub bodies ─────────────────────────────────────────────────────────────

/**
 * Markers of unfinished work. Bare "implementation" is deliberately absent:
 * "// default implementation: no-op" documents an intentional empty body.
 */
export const STUB_COMMENT_PATTERN =
  /\b(?:todo|fixme|xxx|tbd|stub|stubbed|placeholder|not (?:yet )?implemented|to be implemented|implement (?:this|me|later|here|logic)|needs? (?:an )?implementation|add (?:the )?(?:implementation|logic)|fill (?:this )?in)\b/i;

export const NOT_IMPLEMENTED_MESSAGE =
  /^(?:(?:method|function|feature|endpoint|handler|this)\s+)?(?:is\s+)?(?:not\s+(?:yet\s+)?implemented|unimplemented|todo|implement me|not supported yet)\b/i;

/** Wording that marks an intentional "subclasses must override" contract. */
export const OVERRIDE_CONTRACT = /\b(?:subclass(?:es)?|sub-class(?:es)?|override|overridden|derived|abstract|must be implemented|should be implemented|implemented by|child class(?:es)?|base class)\b/i;
