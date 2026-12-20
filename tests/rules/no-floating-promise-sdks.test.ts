import { ruleTester } from '../helpers/rule-tester';
import { noFloatingPromise } from '../../src/rules/async/no-floating-promise';

// Well-known async SDKs are recognised without type information.
// `»` marks the floating call; the rule offers `void` there (outside async functions).
const invalid = (marked: string) => ({
  code: marked.replace('»', ''),
  errors: [{ messageId: 'floatingPromise' as const, suggestions: [{ messageId: 'markVoid' as const, output: marked.replace('»', 'void ') }] }],
});

ruleTester.run('no-floating-promise (known SDKs)', noFloatingPromise, {
  valid: [
    // Awaited, returned or handled
    `async function f() { await prisma.user.create({ data: {} }); }`,
    `function f() { return axios.get('/x'); }`,
    `stripe.customers.create({}).catch(console.error);`,
    `void openai.chat.completions.create({ model: 'm', messages: [] });`,
    // Not an async method of the SDK
    `prisma.user.fields;`,
    `axios.isAxiosError(e);`,
    `stripe.webhooks.constructEvent(body, sig, secret);`,
    `anthropic.messages.stream({ model: 'm', max_tokens: 1, messages: [] }).on('text', log);`,
    // A depth the SDK does not have: prisma.create() is not a model call
    `prisma.create();`,
    // A parameter named like a client could be anything
    `function f(prisma) { prisma.user.create(); }`,
    `function f(axios) { axios.get('k'); }`,
    // Other objects with the same method names
    `cache.get('k');`,
    `map.delete('k');`,
    `users.create({});`,
    `client.messages.create({});`,
    // fs (callback API) is not fs/promises
    `import fs from 'fs'; fs.writeFile('a', 'b', cb);`,
    `import { writeFileSync } from 'fs'; writeFileSync('a', 'b');`,
  ],
  invalid: [
    `»prisma.user.create({ data: {} });`,
    `»prisma.post.deleteMany();`,
    `»prisma.$transaction([a, b]);`,
    `const db = new PrismaClient(); »db.user.update({ where: {}, data: {} });`,
    `class Repo { constructor() { this.prisma = x; } save() { »this.prisma.user.upsert({}); } }`,
    `»axios.post('/api', body);`,
    `import axios from 'axios'; »axios({ url: '/x' });`,
    `const api = axios.create({ baseURL: '/' }); »api.get('/users');`,
    `»stripe.customers.create({ email });`,
    `const s = new Stripe(key); »s.paymentIntents.confirm(id);`,
    `»openai.chat.completions.create({ model: 'm', messages: [] });`,
    `const client = new OpenAI(); »client.embeddings.create({ input: 'x' });`,
    `»anthropic.messages.create({ model: 'm', max_tokens: 1, messages: [] });`,
    `const claude = new Anthropic(); »claude.messages.countTokens({});`,
    `import { writeFile } from 'fs/promises'; »writeFile('a', 'b');`,
    `import fs from 'node:fs/promises'; »fs.writeFile('a', 'b');`,
    `import * as fsp from 'fs/promises'; »fsp.rm('dir', { recursive: true });`,
    `import { setTimeout } from 'timers/promises'; »setTimeout(100);`,
  ].map(invalid),
});
