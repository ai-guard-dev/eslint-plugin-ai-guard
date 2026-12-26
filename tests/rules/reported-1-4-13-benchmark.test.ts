import { ruleTester } from '../helpers/rule-tester';
import { noUnsafeDeserialize } from '../../src/rules/security/no-unsafe-deserialize';
import { noAsyncWithoutAwait } from '../../src/rules/async/no-async-without-await';
import { noUnsanitizedHtml } from '../../src/rules/security/no-unsanitized-html';
import { noHardcodedSecret } from '../../src/rules/security/no-hardcoded-secret';

// Cases from the reviewed 1.4.13 benchmark sample (benchmarks/results/1.4.13/fresh-sample).

const unsafe = [{ messageId: 'unsafeDeserialize' as const }];

ruleTester.run('no-unsafe-deserialize: origin of the value', noUnsafeDeserialize, {
  valid: [
    `fs.readFile(file, 'utf8', (err, data) => { const todos = JSON.parse(data); });`,
    `const data = fs.readFileSync(file, 'utf8'); const x = JSON.parse(data);`,
    `async function f() { const data = await redis.get(Keys.User.token(token)); return JSON.parse(data); }`,
    `async function f() { const data = await this.cache.get(userId); return JSON.parse(data); }`,
    `async function f(socketPath) { const body = await getStatusJson(socketPath); return JSON.parse(body); }`,
    `async function hook(request, env) {
       const body = await request.text();
       if (!(await verifyLsSignature(body, sig, env.SECRET))) return deny();
       const payload = JSON.parse(body);
     }`,
    { code: `res.on('end', () => resolve(JSON.parse(data)));`, filename: '/repo/tests/unit/webhook.test.ts' },
  ],
  invalid: [
    { code: `async function f(request) { const body = await request.text(); return JSON.parse(body); }`, errors: unsafe },
    { code: `async function f(c) { const body = await c.req.text(); return JSON.parse(body); }`, errors: unsafe },
    { code: `async function f() { const data = await readRequestBody(); return JSON.parse(data); }`, errors: unsafe },
    { code: `const data = localStorage.getItem('cart'); JSON.parse(data);`, errors: unsafe },
    { code: `ws.on('message', (data) => { JSON.parse(data); });`, errors: unsafe },
    { code: `let data = ''; req.on('data', (c) => { data += c; }); req.on('end', () => { JSON.parse(data); });`, errors: unsafe },
    { code: `const { body } = event; JSON.parse(body);`, errors: unsafe },
    // The signature is checked only after parsing, or over something else
    { code: `async function f(request) { const body = await request.text(); const p = JSON.parse(body); verifySignature(body, sig); }`, errors: unsafe },
    { code: `async function f(request) { const body = await request.text(); verifySignature(other, sig); return JSON.parse(body); }`, errors: unsafe },
    // Written from a request on one path
    { code: `let data = fs.readFileSync(file); if (x) data = req.body; JSON.parse(data);`, errors: unsafe },
  ],
});

const noAwait = [{ messageId: 'asyncWithoutAwait' as const }];

ruleTester.run('no-async-without-await: promise contracts', noAsyncWithoutAwait, {
  valid: [
    `env.lookupKey = async () => null;`,
    `const handler: Middleware = async (ctx) => { ctx.status = 200; };`,
    `export async function getCached<T>(): Promise<T | null> { return null; }`,
    `export const getCached = async (): Promise<number> => 1;`,
    `class W { private static async trigger(step: Step): Promise<StepResult> { return { ok: true }; } }`,
    `class Memory implements Store { async size() { return this.items.length; } }`,
    `class C { private run: Runner = async () => 1; }`,
    { code: `class Fake { async disconnect() {} }`, filename: '/repo/src/chat.test.ts' },
  ],
  invalid: [
    { code: `async function demo(): Promise<void> { const rows = [1, 2]; rows.sort(); }`, errors: noAwait },
    { code: `export async function name(user) { const n = user.first; return n; }`, errors: noAwait },
    { code: `const total = async (a) => a + 1;`, errors: noAwait },
    { code: `class Store { async size() { const n = this.items.length; return n; } }`, errors: noAwait },
    { code: `let f; f = async () => 1;`, errors: noAwait },
  ],
});

const jsx = { languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } }, filename: '/repo/src/page.tsx' };
const ld = (data: string): string => `<script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(${data}) }} />`;

ruleTester.run('no-unsanitized-html: static JSON-LD and theme CSS', noUnsanitizedHtml, {
  valid: [
    { ...jsx, code: `import { SITE_URL } from './constants'; const P = () => ${ld('{ url: `${SITE_URL}/badge`, sameAs: [SITE_URL] }')};` },
    { ...jsx, code: `const P = () => { const faqs = [{ q: 'A?', a: 'B' }]; const schema = { items: faqs.map((faq) => ({ name: faq.q, text: faq.a })) }; return ${ld('schema')}; };` },
    { ...jsx, code: 'const Chart = ({ id, config }) => <style dangerouslySetInnerHTML={{ __html: `[data-chart=${id}] { ${config.color} }` }} />;' },
  ],
  invalid: [
    { ...jsx, code: `const P = ({ faqs }) => ${ld('{ items: faqs.map((faq) => ({ name: faq.q })) }')};`, errors: [{ messageId: 'jsonHtml' }] },
    { ...jsx, code: `const P = ({ q }) => { const faqs = [{ q: 'A' }]; faqs.push({ q }); return ${ld('faqs.map((f) => f.q)')}; };`, errors: [{ messageId: 'jsonHtml' }] },
    { ...jsx, code: `const P = ({ q }) => { const faqs = [{ q: 'A' }]; return ${ld('faqs.map((f) => ({ n: f.q, q }))')}; };`, errors: [{ messageId: 'jsonHtml' }] },
    { ...jsx, code: `import { product } from './db'; const P = () => ${ld('product')};`, errors: [{ messageId: 'jsonHtml' }] },
    { ...jsx, code: 'const T = ({ id }) => <style dangerouslySetInnerHTML={{ __html: `#${id} { ${req.query.css} }` }} />;', errors: [{ messageId: 'untrustedHtml' }] },
    { ...jsx, code: `const T = ({ css }) => <div dangerouslySetInnerHTML={{ __html: css }} />;`, errors: [{ messageId: 'unsanitizedHtml' }] },
  ],
});

// Built from parts, so secret scanners do not take these fixtures for leaks.
const BODY = '51HxQ2bL9vT0aZ8kP3mNq7Rw4Yc6Df1Ge5Jt';
const stripe = ['sk', 'live', BODY].join('_');
const github = ['ghp', BODY].join('_');
const aws = 'AKIA' + 'Q3EGZ7RT9WPLM2XC';
const anthropic = ['sk', 'ant', 'api03', BODY].join('-');
const reported = (code: string, name: string, envName: string, value: string) => ({
  code,
  errors: [{ messageId: 'hardcodedSecret' as const, suggestions: [{ messageId: 'useEnv' as const, output: code.replace(`'${value}'`, `process.env.${envName}`) }] }],
  name,
});

ruleTester.run('no-hardcoded-secret: provider keys under any name', noHardcodedSecret, {
  valid: [
    `const stripeKey = process.env.STRIPE_KEY;`,
    `const key = 'user:42';`,
    `const awsKey = 'AKIA' + suffix;`,
    `const awsKey = 'AKIAIOSFODNN7EXAMPLE';`,
    `const githubKey = 'ghp_${'x'.repeat(36)}';`,
    `const keyPrefix = '${stripe}';`,
    `const key = 'sk-button-primary-large';`,
    `const strings = { wsPassword: 'WebSocketパスワード' };`,
    `const user = { password: '$2a$12$LQv3c1yqBWVHxkd0LHAkCOYz6TtxMQJqhN8/LewdBPj4hXw.vE/a6' };`,
    { code: `const stripe = '${stripe}';`, filename: '/repo/tests/pay.test.ts' },
    { code: `withEnv({ ANTHROPIC_API_KEY: 'sk-ant-x' });`, filename: '/repo/tests/gateway.test.ts' },
    { code: `const input = { accessToken: 'eyJhbGciOi...' };`, filename: '/repo/tests/guard.test.ts' },
  ],
  invalid: [
    reported(`const stripeKey = '${stripe}';`, 'stripeKey', 'STRIPE_KEY', stripe),
    reported(`const stripe = '${stripe}';`, 'stripe', 'STRIPE', stripe),
    reported(`const key = '${github}';`, 'key', 'KEY', github),
    reported(`client.id = '${aws}';`, 'client.id', 'ID', aws),
    reported(`const cfg = { 'claude': '${anthropic}' };`, 'quoted key', 'CLAUDE', anthropic),
    { ...reported(`const apiKey = '${stripe}';`, 'full key in a test, secret name', 'API_KEY', stripe), filename: '/repo/tests/pay.test.ts' },
  ],
});
