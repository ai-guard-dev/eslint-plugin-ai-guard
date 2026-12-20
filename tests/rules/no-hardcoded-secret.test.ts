import { ruleTester } from '../helpers/rule-tester';
import { noHardcodedSecret } from '../../src/rules/security/no-hardcoded-secret';

ruleTester.run('no-hardcoded-secret', noHardcodedSecret, {
  valid: [
    // Header names and storage keys that spell the key
    "var API_KEY = 'x-algolia-api-key';",
    "const SESSION_SECRET = 'app_session_secret';",
    // 1. Using environment variable
    {
      code: `const apiKey = process.env.API_KEY;`,
    },
    // 2. Short values (placeholders)
    {
      code: `const apiKey = 'test';`,
    },
    // 3. Variable name doesn't match secret pattern
    {
      code: `const username = 'admin_user_12345';`,
    },
    // 4. Empty string
    {
      code: `const password = '';`,
    },
    // 5. Known placeholder
    {
      code: `const apiKey = 'your-api-key';`,
    },
    // 6. Non-secret variable with long value
    {
      code: `const description = 'This is a really long description for a feature';`,
    },
    // 7. Secret name but value from env
    {
      code: `const jwtSecret = process.env.JWT_SECRET;`,
    },
    // 8. Config object with env var values
    {
      code: `
        const config = {
          secret: process.env.APP_SECRET,
        };
      `,
    },
    // 9. Short placeholder value for password
    {
      code: `const password = 'changeme';`,
    },
    // 10. Non-matching variable name
    {
      code: `const databaseUrl = 'mongodb://localhost:27017/mydb';`,
    },
    // 11. ESLint rule meta message IDs are not secrets
    {
      code: `
        const rule = {
          meta: {
            messages: {
              hardcodedSecret: 'Possible hardcoded secret in variable {{name}}',
            },
          },
        };
      `,
    },
    // 12. Test file path — real sk- prefixed token should be flagged (even sk-test- ones)
    // This moved to invalid because sk-test-* tokens can be real API keys
    // 12. Constant with env var default (different from literal)
    {
      code: `const TEST_API_KEY = process.env.TEST_API_KEY ?? 'fallback';`,
    },
    // 13. Function parameter default with env pattern
    {
      code: `function init(apiKey = process.env.API_KEY) { return apiKey; }`,
    },
    // 14. Object destructuring from process.env
    {
      code: `const { API_KEY: apiKey } = process.env;`,
    },
    // 15. Secret used as type annotation (TS interface)
    {
      code: `const PLACEHOLDER = 'INSERT_API_KEY_HERE';`,
    },
  ],
  invalid: [
    // 1. Hardcoded API key
    {
      code: `const apiKey = 'sk-1234567890abcdef1234567890abcdef';`,
      output: null,
      errors: [{ messageId: 'hardcodedSecret', suggestions: [{ messageId: 'useEnv', output: `const apiKey = process.env.API_KEY;` }] }],
    },
    // 2. Hardcoded password
    {
      code: `const password = 'SuperSecretPassword123!';`,
      output: null,
      errors: [{ messageId: 'hardcodedSecret', suggestions: [{ messageId: 'useEnv', output: `const password = process.env.PASSWORD;` }] }],
    },
    // 3. Hardcoded JWT secret
    {
      code: `const jwtSecret = 'my-super-secret-jwt-key-that-is-long';`,
      output: null,
      errors: [{ messageId: 'hardcodedSecret', suggestions: [{ messageId: 'useEnv', output: `const jwtSecret = process.env.JWT_SECRET;` }] }],
    },
    // 4. Hardcoded auth token
    {
      code: `const authToken = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9';`,
      output: null,
      errors: [{ messageId: 'hardcodedSecret', suggestions: [{ messageId: 'useEnv', output: `const authToken = process.env.AUTH_TOKEN;` }] }],
    },
    // 5. Object property with hardcoded secret
    {
      code: `
        const config = {
          clientSecret: 'abcdef1234567890abcdef1234567890',
        };
      `,
      output: null,
      errors: [{ messageId: 'hardcodedSecret', suggestions: [{ messageId: 'useEnv', output: `
        const config = {
          clientSecret: process.env.CLIENT_SECRET,
        };
      ` }] }],
    },
    // 6. Assignment to member with secret value
    {
      code: `
        config.apiKey = 'hardcoded-api-key-value-long';
      `,
      output: null,
      errors: [{ messageId: 'hardcodedSecret', suggestions: [{ messageId: 'useEnv', output: `
        config.apiKey = process.env.API_KEY;
      ` }] }],
    },
    // 7. Template literal as secret value
    {
      code: 'const secret = `this-is-a-hardcoded-secret-value`;',
      output: null,
      errors: [{ messageId: 'hardcodedSecret', suggestions: [{ messageId: 'useEnv', output: 'const secret = process.env.SECRET;' }] }],
    },
    // 8. Private key
    {
      code: `const privateKey = 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASC';`,
      output: null,
      errors: [{ messageId: 'hardcodedSecret', suggestions: [{ messageId: 'useEnv', output: `const privateKey = process.env.PRIVATE_KEY;` }] }],
    },
    // 9. Encryption key
    {
      code: `const encryptionKey = 'aes-256-cbc-key-value-here-12345';`,
      output: null,
      errors: [{ messageId: 'hardcodedSecret', suggestions: [{ messageId: 'useEnv', output: `const encryptionKey = process.env.ENCRYPTION_KEY;` }] }],
    },
    // 10. Access token
    {
      code: `const accessToken = 'ghp_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx';`,
      output: null,
      errors: [{ messageId: 'hardcodedSecret', suggestions: [{ messageId: 'useEnv', output: `const accessToken = process.env.ACCESS_TOKEN;` }] }],
    },
    // 11. camelCase secret name with long value
    {
      code: `const signingKey = 'rsa-private-key-begins-here-1234567890';`,
      output: null,
      errors: [{ messageId: 'hardcodedSecret', suggestions: [{ messageId: 'useEnv', output: `const signingKey = process.env.SIGNING_KEY;` }] }],
    },
    // 12. Multiple secret assignments in one block — each flagged
    {
      code: `
    const apiKey = 'sk-prod-abcdef1234567890abcdef12345678';
    const clientSecret = 'super-secret-client-value-12345';
  `,
      output: null,
      errors: [
        {
          messageId: 'hardcodedSecret',
          suggestions: [{ messageId: 'useEnv', output: `
    const apiKey = process.env.API_KEY;
    const clientSecret = 'super-secret-client-value-12345';
  ` }],
        },
        {
          messageId: 'hardcodedSecret',
          suggestions: [{ messageId: 'useEnv', output: `
    const apiKey = 'sk-prod-abcdef1234567890abcdef12345678';
    const clientSecret = process.env.CLIENT_SECRET;
  ` }],
        },
      ],
    },
  ],
});

// ─── False positives found by the 1.4.11 benchmark ───────────────────────────

ruleTester.run('no-hardcoded-secret (1.4.11 benchmark)', noHardcodedSecret, {
  valid: [
    // Placeholder values with almost no variety
    { code: `const encryptionKey = '0000000000000000000000000000000000000000000000000000000000000000';` },
    { code: `const logData = { api_key: 'sk_live_xxxxyyyyzzzz' };`, filename: '/repo/src/lib/logger.test.ts' },
    // Passphrase fixtures in tests
    { code: `const input = { vaultPassword: 'correct-horse-battery' };`, filename: '/repo/src/vault/key-provider.test.ts' },
    // Fake credentials in test-runner configuration
    { code: `const env = { PLAID_SECRET: 'golden-secret' };`, filename: '/repo/apps/web/playwright.config.ts' },
    // A prefix, not a key
    { code: `export const API_KEY_PREFIX = 'tcp_live_';` },
  ],
  invalid: [
    // Seed data with a real-looking password outside tests
    { code: `const user = { password: 'password123' };`, output: null, filename: '/repo/server/src/users.js', errors: [{ messageId: 'hardcodedSecret', suggestions: [{ messageId: 'useEnv', output: `const user = { password: process.env.PASSWORD };` }] }] },
    // A generated-looking key in a test file is still reported
    { code: `const apiKey = 'a8f5f167f44f4964e6c998dee827110c4d2b';`, output: null, filename: '/repo/src/client.test.ts', errors: [{ messageId: 'hardcodedSecret', suggestions: [{ messageId: 'useEnv', output: `const apiKey = process.env.API_KEY;` }] }] },
    // A provider placeholder in application code marks where a real key goes
    { code: `const accessToken = 'ghp_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx';`, output: null, errors: [{ messageId: 'hardcodedSecret', suggestions: [{ messageId: 'useEnv', output: `const accessToken = process.env.ACCESS_TOKEN;` }] }] },
    // A config file that is not a test runner's
    { code: `const env = { PLAID_SECRET: 'golden-secret-42' };`, output: null, filename: '/repo/apps/web/next.config.ts', errors: [{ messageId: 'hardcodedSecret', suggestions: [{ messageId: 'useEnv', output: `const env = { PLAID_SECRET: process.env.PLAID_SECRET };` }] }] },
  ],
});
