/**
 * no-async-without-await: an async function that returns a call (usually a
 * promise) is idiomatic — `async` turns synchronous throws into rejections,
 * and typescript-eslint's promise-function-async asks for exactly this. With
 * the default `ignorePassThroughWrappers: true` these are not reported (the
 * option used to "downgrade" them to a separate message, which ESLint still
 * counts as a full warning). Patterns from real AI-generated API clients.
 */
import { ruleTester } from '../helpers/rule-tester';
import { noAsyncWithoutAwait } from '../../src/rules/async/no-async-without-await';

ruleTester.run('no-async-without-await (returns a call)', noAsyncWithoutAwait, {
  valid: [
    { code: `async function wrap() { return fetchData(); }` },
    { code: `const wrap = async () => fetchData();` },
    { code: `class S { async run() { return this.load(); } }` },
    {
      code: `export const chatService = {
        getChats: async (params = {}) => {
          const q = new URLSearchParams();
          if (params.page) q.append('page', params.page);
          return apiClient.get('/chats?' + q.toString());
        },
      };`,
    },
    { code: `userSchema.methods.comparePassword = async function (c) { return bcrypt.compare(c, this.password); };` },
    { code: `async function load(id) { if (!id) return null; return api.get(id); }` },
    { code: `async function wait(ms) { return new Promise((r) => setTimeout(r, ms)); }` },
    // Next.js config hooks are async by convention
    { code: `export default { async rewrites() { return []; }, async headers() { return []; } };`, filename: '/repo/next.config.mjs' },
  ],
  invalid: [
    {
      // Returns a plain value: async adds nothing
      code: `async function f() { const x = 1; return x; }`,
      errors: [{ messageId: 'asyncWithoutAwait' }],
    },
    {
      code: `async function start() { app.listen(3000); }`,
      errors: [{ messageId: 'asyncWithoutAwait', suggestions: [{ messageId: 'addAwait', output: `async function start() { await (app.listen(3000)); }` }] }],
    },
    {
      // The call is in a nested function, not returned by this one
      code: `async function f() { const ok = items.every((i) => { return check(i); }); console.info(ok); }`,
      errors: [{ messageId: 'asyncWithoutAwait' }],
    },
  ],
});
