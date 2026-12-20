/**
 * no-hardcoded-secret: names that only describe a secret are not secrets, and
 * the same literal is caught however it is bound.
 *
 * The rule autofixes to `process.env.X`, so a false positive is not only
 * noise: `eslint --fix` (lint-staged, the MCP fix tool) rewrote
 * `passwordLabel = 'Enter your password'` into `process.env.PASSWORD_LABEL`,
 * which is undefined at runtime.
 */
import { ruleTester } from '../helpers/rule-tester';
import { noHardcodedSecret } from '../../src/rules/security/no-hardcoded-secret';

ruleTester.run('no-hardcoded-secret (names and bindings)', noHardcodedSecret, {
  valid: [
    // UI text, routes, headers and other metadata about a secret
    { code: `const passwordLabel = 'Enter your password';` },
    { code: `const PASSWORD_PLACEHOLDER = 'At least 12 characters';` },
    { code: `const secretRoute = '/api/secrets/list';` },
    { code: `const apiKeyHeader = 'X-Api-Key-Header';` },
    { code: `const passwordResetUrl = 'https://example.com/reset-password';` },
    { code: `const secretName = 'prod/database/credentials';` },
    { code: `const passwordErrorMessage = 'Password is too short';` },
    { code: `const PASSWORD_REGEX = '^(?=.*[A-Z]).{12,}$';` },
    { code: `const form = { passwordHint: 'Use a passphrase you remember' };` },
    // The name of an environment variable, not its value
    { code: `const OPENAI_API_KEY_ENV = 'OPENAI_API_KEY';` },
    { code: `const apiKey = 'OPENAI_API_KEY';` },
    { code: `const config = { clientSecret: 'GITHUB_CLIENT_SECRET' };` },
    // Class fields and parameters follow the same rules
    { code: `class Form { passwordLabel = 'Enter your password'; }` },
    { code: `function f(apiKeyHeader = 'X-Api-Key-Header') {}` },
  ],
  invalid: [
    {
      code: `class Client { private apiKey = 'sk-prod-abcdef1234567890abcdef'; }`,
      output: null,
      errors: [{ messageId: 'hardcodedSecret', suggestions: [{ messageId: 'useEnv', output: `class Client { private apiKey = process.env.API_KEY; }` }] }],
    },
    {
      code: `class Client { static readonly clientSecret: string = 'super-secret-client-value-12345'; }`,
      output: null,
      errors: [{ messageId: 'hardcodedSecret', suggestions: [{ messageId: 'useEnv', output: `class Client { static readonly clientSecret: string = process.env.CLIENT_SECRET; }` }] }],
    },
    {
      code: `function connect(password = 'hunter2hunter2hunter2') {}`,
      output: null,
      errors: [{ messageId: 'hardcodedSecret', suggestions: [{ messageId: 'useEnv', output: `function connect(password = process.env.PASSWORD) {}` }] }],
    },
    {
      code: `let authToken; authToken = 'abcd1234efgh5678ijkl9012';`,
      output: null,
      errors: [{ messageId: 'hardcodedSecret', suggestions: [{ messageId: 'useEnv', output: `let authToken; authToken = process.env.AUTH_TOKEN;` }] }],
    },
    {
      code: `const cfg = { 'apiKey': 'sk-prod-abcdef1234567890abcdef' };`,
      output: null,
      errors: [{ messageId: 'hardcodedSecret', suggestions: [{ messageId: 'useEnv', output: `const cfg = { 'apiKey': process.env.API_KEY };` }] }],
    },
    {
      code: `const cfg = { "client_secret": "super-secret-client-value-12345" };`,
      output: null,
      errors: [{ messageId: 'hardcodedSecret', suggestions: [{ messageId: 'useEnv', output: `const cfg = { "client_secret": process.env.CLIENT_SECRET };` }] }],
    },
    // Placeholder credentials are reported even though they look like env var names
    {
      code: `const apiKey = 'YOUR_API_KEY_HERE';`,
      output: null,
      errors: [{ messageId: 'hardcodedSecret', suggestions: [{ messageId: 'useEnv', output: `const apiKey = process.env.API_KEY;` }] }],
    },
    {
      code: `const env = { BRAVE_API_KEY: 'REPLACE_WITH_YOUR_KEY' };`,
      output: null,
      errors: [{ messageId: 'hardcodedSecret', suggestions: [{ messageId: 'useEnv', output: `const env = { BRAVE_API_KEY: process.env.BRAVE_API_KEY };` }] }],
    },
    {
      code: `headers['x-api-key'] = 'sk-prod-abcdef1234567890abcdef';`,
      output: null,
      errors: [{ messageId: 'hardcodedSecret', suggestions: [{ messageId: 'useEnv', output: `headers['x-api-key'] = process.env.X_API_KEY;` }] }],
    },
  ],
});

ruleTester.run('no-hardcoded-secret (quoted keys)', noHardcodedSecret, {
  valid: [
    // Rule-ID and label maps keyed by strings that contain "secret"
    { code: `const CATEGORY = { 'ai-guard/no-hardcoded-secret': 'Security' };` },
    { code: `const CATEGORY = { 'no-hardcoded-secret': 'Security' };` },
    { code: `const labels = { 'reset-password': 'Reset your password' };` },
    { code: `fields['client-secret'] = 'Client secret';` },
  ],
  invalid: [],
});
