import { tsRuleTester } from '../helpers/rule-tester';
import { noUnvalidatedCast } from '../../src/rules/reliability/no-unvalidated-cast';

tsRuleTester.run('no-unvalidated-cast', noUnvalidatedCast, {
  valid: [
    // Validated, or honestly typed as unknown first.
    'const user = UserSchema.parse(await res.json());',
    'const data = (await res.json()) as unknown;',
    'const data: unknown = await res.json();',
    'const obj = JSON.parse(raw) as Record<string, unknown>;',
    'const list = JSON.parse(raw) as unknown[];',
    'const list = JSON.parse(raw) as Array<unknown>;',
    'const body = req.body as unknown; const order = OrderSchema.parse(body);',
    // Not external data.
    'const el = document.getElementById("root") as HTMLDivElement;',
    'const cfg = defaults as Config;',
    'const x = value.json as Payload;',
    'const routes = ["a", "b"] as const;',
    'const parsed = parse(raw) as Config;',
    'const id = ctx.request.params as Params;',
    'const r = res.json(data) as unknown as Reply;',
    // Tests build fixtures with casts.
    { code: 'const user = (await res.json()) as User;', filename: 'src/api.test.ts' },
  ],
  invalid: [
    {
      code: 'const user = (await res.json()) as User;',
      errors: [{ messageId: 'unvalidatedCast', data: { source: 'a response body', type: 'User' } }],
    },
    {
      code: 'const users = await response.json() as User[];',
      errors: [{ messageId: 'unvalidatedCast', data: { source: 'a response body', type: 'User[]' } }],
    },
    {
      code: 'export async function POST(request: Request) { const body = (await request.json()) as CreateOrder; }',
      errors: [{ messageId: 'unvalidatedCast', data: { source: 'a response body', type: 'CreateOrder' } }],
    },
    {
      code: 'const config = JSON.parse(fs.readFileSync(p, "utf8")) as AppConfig;',
      errors: [{ messageId: 'unvalidatedCast', data: { source: 'the result of JSON.parse', type: 'AppConfig' } }],
    },
    {
      code: 'const order = <CreateOrder>req.body;',
      errors: [{ messageId: 'unvalidatedCast', data: { source: 'request input', type: 'CreateOrder' } }],
    },
    {
      code: 'const { page } = req.query as { page: string };',
      errors: [{ messageId: 'unvalidatedCast', data: { source: 'request input', type: '{ page: string }' } }],
    },
    {
      // Forcing the cast through unknown is the same problem, reported once.
      code: 'const user = (await res.json()) as unknown as User;',
      errors: [{ messageId: 'unvalidatedCast', data: { source: 'a response body', type: 'User' } }],
    },
    {
      code: 'const data = (await res.json())! as any;',
      errors: [{ messageId: 'unvalidatedCast', data: { source: 'a response body', type: 'any' } }],
    },
  ],
});
