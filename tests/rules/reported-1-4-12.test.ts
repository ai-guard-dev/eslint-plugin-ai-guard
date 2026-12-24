/** Regressions reported against 1.4.12 (goodfoot-io/marketplace#12), and the neighbours that must stay quiet. */
import { Linter, type Rule } from 'eslint';
import { describe, expect, it } from 'vitest';
import { ruleTester } from '../helpers/rule-tester';
import { noFloatingPromise } from '../../src/rules/async/no-floating-promise';
import { noEmptyCatch } from '../../src/rules/reliability/no-empty-catch';
import { noHardcodedSecret } from '../../src/rules/security/no-hardcoded-secret';

// Assembled so that secret scanners do not mistake this file for a leak.
const GITHUB = ['ghp', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'].join('_');
const RANDOM = 'q7Rk2Zp9Xv4Lm8Wt3Hd6';
const JWT = ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiIxMjM0NTY3ODkwIn0', 'abcDEF123456'].join('.');
const secret = [{ messageId: 'hardcodedSecret' as const, suggestions: 1 }];

ruleTester.run('no-hardcoded-secret: token names', noHardcodedSecret, {
  valid: [
    `const nextPageToken = '${RANDOM}';`,
    `const csrfToken = '${RANDOM}';`,
    `const designToken = '${RANDOM}';`,
    `const token = 'color.background.primary.500';`,
    `const token = 'button-primary-background-hover-2';`,
    `const token = 'identifier';`,
    `const USDC_TOKEN = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';`,
    `const mapboxToken = 'pk.eyJ1IjoiZGVtbyIsImEiOiJjazEyMzQ1Njc4OTAifQ.abc123';`,
    `const tokenAddress = '${RANDOM}';`,
    `const tokens = ['${RANDOM}'];`,
    `const token = process.env.TOKEN;`,
    `const authTokenHint = 'Bearer token goes here';`,
    { code: `const token = '${RANDOM}';`, filename: 'src/auth.test.ts' },
    { code: `const token = '${JWT}';`, filename: 'src/auth.test.ts' },
  ],
  invalid: [
    ...['token', 'apiToken', 'githubToken', 'refreshToken', 'sessionToken', 'bearerToken', 'idToken', 'SLACK_TOKEN', 'credential']
      .map((name) => ({ code: `const ${name} = '${GITHUB}';`, errors: secret })),
    { code: `const token = '${RANDOM}';`, errors: secret },
    { code: `const token = '${JWT}';`, errors: secret },
    { code: `const config = { authToken: 'Bearer ${JWT}' };`, errors: secret },
    { code: `const token = '${GITHUB}';`, filename: 'src/auth.test.ts', errors: secret },
  ],
});

ruleTester.run('no-empty-catch: directives', noEmptyCatch, {
  valid: [
    `try { a(); } catch {\n  // biome-ignore lint/suspicious/noEmptyBlockStatements: storage is optional\n}`,
    `try { a(); } catch {\n  // ESLint is optional here\n}`,
    `try { a(); } catch {\n  // global error handler reports this\n}`,
    `try { a(); } catch {\n  // ts-node is not installed\n}`,
  ],
  invalid: ['// @ts-ignore', '/* istanbul ignore next */', '// prettier-ignore'].map((comment) => ({
    code: `try { a(); } catch {\n  ${comment}\n}`,
    errors: [{ messageId: 'emptyCatch' as const, suggestions: 1 }],
  })),
});

// ESLint adds its own "unused directive" warning to these, so they are linted directly.
describe('no-empty-catch: eslint directives', () => {
  it.each([
    ['// eslint-disable-next-line', ['emptyCatch']],
    ['// eslint-disable-next-line no-empty', ['emptyCatch']],
    ['// eslint-disable-next-line no-empty -- TODO', ['emptyCatch']],
    ['// eslint-disable-next-line -- ok', ['emptyCatch']],
    ['// eslint-disable-next-line no-empty -- OK.', ['emptyCatch']],
    ['// eslint-disable-next-line no-empty -- ignore this', ['emptyCatch']],
    ["// eslint-disable-next-line no-empty -- it's fine", ['emptyCatch']],
    ['// eslint-disable-next-line no-empty -- needed', ['emptyCatch']],
    ['// eslint-disable-next-line no-empty -- ...', ['emptyCatch']],
    ['// eslint-disable-next-line no-empty -- SSR', []],
    ['// eslint-disable-next-line no-empty -- best-effort', []],
    ['// eslint-disable-next-line no-empty -- ok, storage is optional', []],
    ['// eslint-disable-next-line no-empty -- ignored by design: autoplay is blocked', []],
    ['// eslint-disable-next-line no-empty -- 可选', []],
    ['// eslint-disable-next-line no-empty -- storage is optional in private mode', []],
    ['// eslint-disable-next-line\n  // storage is optional in private mode', []],
  ])('%s', (comment, expected) => {
    const messages = new Linter({ configType: 'flat' }).verify(`try { a(); } catch {\n  ${comment}\n}`, [{
      plugins: { 'ai-guard': { rules: { 'no-empty-catch': noEmptyCatch as unknown as Rule.RuleModule } } },
      rules: { 'ai-guard/no-empty-catch': 'error' },
    }]);
    expect(messages.map((m) => m.messageId).filter(Boolean)).toEqual(expected);
  });
});

ruleTester.run('no-floating-promise: local fetch', noFloatingPromise, {
  valid: [
    `function fetch(id: number) { return id * 2; }\nexport function a() { fetch(3); }`,
    `const fetch = (id: number): void => { queue.push(id); };\nexport function a() { fetch(3); }`,
    `export function a() { function fetch() { items.push(1); } fetch(); }`,
  ],
  invalid: [
    `export function a() { fetch('/x'); }`,
    `import fetch from 'node-fetch';\nexport function a() { fetch('/x'); }`,
    `export function load({ fetch }) { fetch('/x'); }`,
    `function fetch(url: string) { return globalThis.fetch(url); }\nexport function a() { fetch('/x'); }`,
    `function fetch(url: string): Promise<Response> { return client.get(url); }\nexport function a() { fetch('/x'); }`,
  ].map((code) => ({ code, errors: 1 })),
});
