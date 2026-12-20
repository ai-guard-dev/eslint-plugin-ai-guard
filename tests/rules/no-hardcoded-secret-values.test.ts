import { describe, it, expect } from 'vitest';
import { ruleTester } from '../helpers/rule-tester';
import { noHardcodedSecret, shannonEntropy } from '../../src/rules/security/no-hardcoded-secret';

// Found by scanning real AI-generated projects: values that are not secrets
// even though the name says "password"/"token".
ruleTester.run('no-hardcoded-secret (non-secret values)', noHardcodedSecret, {
  valid: [
    // Validation / UI messages
    { code: `newErrors.password = 'Password is required';` },
    { code: `newErrors.confirmPassword = 'Passwords do not match';` },
    { code: `errors.newPassword = 'Password must be at least 8 characters';` },
    { code: `const passwordHint = 'Use 8+ characters with a number';` },
    // Storage keys and route names that spell the key's own name
    { code: `const KEYS = { AUTH_TOKEN: 'auth_token' };` },
    { code: `const KEYS = { AUTH_TOKEN: '@civic_connect/auth_token' };` },
    { code: `const linking = { ForgotPassword: 'forgot-password', ResetPassword: 'reset-password/:token' };` },
    { code: `const ACCESS_TOKEN = 'app.access-token';` },
    // Short fixtures in test files
    { code: `const password = 'password123';`, filename: '/repo/tests/auth.test.js' },
    { code: `const user = { password: 'Secret@123' };`, filename: '/repo/src/__tests__/login.spec.ts' },
    { code: `const user = { password: 'password123' };`, filename: '/repo/backend/tests/helpers.js' },
  ],
  invalid: [
    // Real credentials are still reported
    {
      code: `const JWT_SECRET = "super_secret_demo_key_12345";`,
      errors: [{ messageId: 'hardcodedSecret', suggestions: [{ messageId: 'useEnv', output: `const JWT_SECRET = process.env.JWT_SECRET;` }] }],
      output: null,
    },
    {
      code: `const seed = { password: 'Admin@123' };`,
      errors: [{ messageId: 'hardcodedSecret', suggestions: [{ messageId: 'useEnv', output: `const seed = { password: process.env.PASSWORD };` }] }],
      output: null,
    },
    // A digit means it is not just the key's name
    {
      code: `const KEYS = { AUTH_TOKEN: 'auth_token_9f8e7d' };`,
      errors: [{ messageId: 'hardcodedSecret', suggestions: [{ messageId: 'useEnv', output: `const KEYS = { AUTH_TOKEN: process.env.AUTH_TOKEN };` }] }],
      output: null,
    },
    // A plain word password is not exempt
    {
      code: `const password = 'adminpassword';`,
      errors: [{ messageId: 'hardcodedSecret', suggestions: [{ messageId: 'useEnv', output: `const password = process.env.PASSWORD;` }] }],
      output: null,
    },
    // Generated-looking keys are still reported in test files
    {
      code: `const apiKey = 'sk_live_51HxQ2bL9vT0aZ8kP3mN';`,
      filename: '/repo/tests/payments.test.ts',
      errors: [{ messageId: 'hardcodedSecret', suggestions: [{ messageId: 'useEnv', output: `const apiKey = process.env.API_KEY;` }] }],
      output: null,
    },
    // Known key formats are reported in test files at any length
    {
      code: `const secret = "sk-abc123456789";`,
      filename: '/repo/tests/fixtures/mcp.js',
      errors: [{ messageId: 'hardcodedSecret', suggestions: [{ messageId: 'useEnv', output: `const secret = process.env.SECRET;` }] }],
      output: null,
    },
    // Not a test file: short password still reported
    {
      code: `const password = 'password123';`,
      filename: '/repo/src/latest/contest.js',
      errors: [{ messageId: 'hardcodedSecret', suggestions: [{ messageId: 'useEnv', output: `const password = process.env.PASSWORD;` }] }],
      output: null,
    },
  ],
});

// ─── Entropy scoring ─────────────────────────────────────────────────────────

describe('shannonEntropy', () => {
  it('scores random keys high and repeated values low', () => {
    expect(shannonEntropy('aaaaaaaa')).toBe(0);
    expect(shannonEntropy('abababab')).toBe(1);
    expect(shannonEntropy('a8f5f167f44f4964e6c998dee827110c')).toBeGreaterThan(3.5);
  });
});

ruleTester.run('no-hardcoded-secret (entropy)', noHardcodedSecret, {
  valid: [
    // A short unit repeated: not a credential
    { code: `const password = 'abcabcabcabc';` },
    { code: `const secret = 'xyxyxyxyxyxy';` },
    // Very few distinct characters
    { code: `const apiKey = 'aabbaabbaabbaabb';` },
    // A long, letters-and-digits fixture in a test that is not random
    { code: `const apiKey = 'test1test1test1test1test1';`, filename: '/repo/src/api.test.ts' },
  ],
  invalid: [
    // Longer repeated units are real-looking credentials
    {
      code: `const password = 'hunter2hunter2';`,
      output: null,
      errors: [{ messageId: 'hardcodedSecret', suggestions: [{ messageId: 'useEnv', output: `const password = process.env.PASSWORD;` }] }],
    },
    // A provider prefix is reported however repetitive the rest is
    {
      code: `const apiKey = 'sk-abababababababab';`,
      output: null,
      errors: [{ messageId: 'hardcodedSecret', suggestions: [{ messageId: 'useEnv', output: `const apiKey = process.env.API_KEY;` }] }],
    },
  ],
});
