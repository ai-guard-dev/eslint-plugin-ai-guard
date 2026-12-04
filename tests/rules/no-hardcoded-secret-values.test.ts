import { ruleTester } from '../helpers/rule-tester';
import { noHardcodedSecret } from '../../src/rules/security/no-hardcoded-secret';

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
      errors: [{ messageId: 'hardcodedSecret' }],
      output: `const JWT_SECRET = process.env.JWT_SECRET;`,
    },
    {
      code: `const seed = { password: 'Admin@123' };`,
      errors: [{ messageId: 'hardcodedSecret' }],
      output: `const seed = { password: process.env.PASSWORD };`,
    },
    // A digit means it is not just the key's name
    {
      code: `const KEYS = { AUTH_TOKEN: 'auth_token_9f8e7d' };`,
      errors: [{ messageId: 'hardcodedSecret' }],
      output: `const KEYS = { AUTH_TOKEN: process.env.AUTH_TOKEN };`,
    },
    // A plain word password is not exempt
    {
      code: `const password = 'adminpassword';`,
      errors: [{ messageId: 'hardcodedSecret' }],
      output: `const password = process.env.PASSWORD;`,
    },
    // Generated-looking keys are still reported in test files
    {
      code: `const apiKey = 'sk_live_51HxQ2bL9vT0aZ8kP3mN';`,
      filename: '/repo/tests/payments.test.ts',
      errors: [{ messageId: 'hardcodedSecret' }],
      output: `const apiKey = process.env.API_KEY;`,
    },
    // Known key formats are reported in test files at any length
    {
      code: `const secret = "sk-abc123456789";`,
      filename: '/repo/tests/fixtures/mcp.js',
      errors: [{ messageId: 'hardcodedSecret' }],
      output: `const secret = process.env.SECRET;`,
    },
    // Not a test file: short password still reported
    {
      code: `const password = 'password123';`,
      filename: '/repo/src/latest/contest.js',
      errors: [{ messageId: 'hardcodedSecret' }],
      output: `const password = process.env.PASSWORD;`,
    },
  ],
});
