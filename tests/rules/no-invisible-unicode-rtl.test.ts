/**
 * Right-to-left text: translation strings wrap placeholders in bidi isolates
 * (U+2066–U+2069) so a name or number displays in the right order. Balanced
 * isolates inside a string that contains right-to-left letters are ordinary
 * text. Overrides and embeddings, unbalanced isolates, and isolates in
 * comments, code or Latin-only strings are still reported.
 */
import { ruleTester } from '../helpers/rule-tester';
import { noInvisibleUnicode } from '../../src/rules/security/no-invisible-unicode';

const RLI = '\u2067';
const LRI = '\u2066';
const FSI = '\u2068';
const PDI = '\u2069';
const RLO = '\u202E';
const ARABIC = '\u0645\u0631\u062D\u0628\u0627'; // "hello"
const HEBREW = '\u05E9\u05DC\u05D5\u05DD';

ruleTester.run('no-invisible-unicode (right-to-left text)', noInvisibleUnicode, {
  valid: [
    `export const ar = { greeting: "${ARABIC} ${LRI}{name}${PDI}" };`,
    `export const he = '${FSI}{count}${PDI} ${HEBREW}';`,
    `export const ar = \`${ARABIC} ${RLI}${ARABIC}${PDI}\`;`,
  ],
  invalid: [
    // Overrides are never ordinary text
    { code: `const ar = "${ARABIC} ${RLO}abc";`, errors: [{ messageId: 'bidiControl' }], output: `const ar = "${ARABIC} \\u202Eabc";` },
    // An isolate that is never closed reorders everything after it
    { code: `const ar = "${ARABIC} ${RLI}{name}";`, errors: [{ messageId: 'bidiControl' }], output: `const ar = "${ARABIC} \\u2067{name}";` },
    // Latin-only strings have no reason to carry isolates
    { code: `const s = "user${LRI}admin${PDI}";`, errors: [{ messageId: 'bidiControl' }, { messageId: 'bidiControl' }], output: 'const s = "user\\u2066admin\\u2069";' },
    // Isolates in comments are Trojan Source, whatever the language
    { code: `// ${ARABIC} ${LRI}x${PDI}\nrun();`, errors: [{ messageId: 'bidiControl' }, { messageId: 'bidiControl' }], output: `// ${ARABIC} x\nrun();` },
  ],
});
