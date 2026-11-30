import { ruleTester } from '../helpers/rule-tester';
import { noInsecureRandom } from '../../src/rules/security/no-insecure-random';

ruleTester.run('no-insecure-random', noInsecureRandom, {
  valid: [
    // Secure sources.
    'const token = crypto.randomBytes(32).toString("hex");',
    'const resetToken = crypto.randomUUID();',
    // Math.random for things that are not secrets.
    'const key = Math.random().toString(36).slice(2);',
    'const id = `toast-${Math.random()}`;',
    'const delay = 100 + Math.random() * 50;',
    'const retryDelay = base * 2 ** attempt + Math.random() * 100;',
    'const color = colors[Math.floor(Math.random() * colors.length)];',
    'const tokenIndex = Math.floor(Math.random() * tokens.length);',
    'function shuffle(a) { return a.sort(() => Math.random() - 0.5); }',
    'items.map((item) => ({ ...item, key: Math.random() }));',
    // Tests and seeds may use throwaway values.
    { code: 'const token = Math.random().toString(36).slice(2);', filename: 'src/auth.test.ts' },
  ],
  invalid: [
    {
      code: 'const token = Math.random().toString(36).substring(2);',
      errors: [{ messageId: 'insecureRandom', data: { name: 'token' } }],
    },
    {
      code: 'const otp = Math.floor(100000 + Math.random() * 900000);',
      errors: [{ messageId: 'insecureRandom', data: { name: 'otp' } }],
    },
    {
      code: 'user.resetToken = Math.random().toString(36).slice(2) + Date.now();',
      errors: [{ messageId: 'insecureRandom', data: { name: 'resetToken' } }],
    },
    {
      code: 'function generateApiKey() { return "sk_" + Math.random().toString(36).slice(2); }',
      errors: [{ messageId: 'insecureRandom', data: { name: 'generateApiKey' } }],
    },
    {
      code: 'const makeSessionId = () => Math.random().toString(16).slice(2);',
      errors: [{ messageId: 'insecureRandom', data: { name: 'makeSessionId' } }],
    },
    {
      // Built inside a callback: the value still lands in `inviteCode`.
      code: 'const inviteCode = Array.from({ length: 8 }, () => chars[Math.floor(Math.random() * chars.length)]).join("");',
      errors: [{ messageId: 'insecureRandom', data: { name: 'inviteCode' } }],
    },
    {
      code: 'let password = ""; for (let i = 0; i < 12; i++) { password += chars[Math.floor(Math.random() * chars.length)]; }',
      errors: [{ messageId: 'insecureRandom', data: { name: 'password' } }],
    },
    {
      code: 'await db.session.create({ data: { userId, csrfSecret: Math.random().toString(36) } });',
      errors: [{ messageId: 'insecureRandom', data: { name: 'csrfSecret' } }],
    },
  ],
});
