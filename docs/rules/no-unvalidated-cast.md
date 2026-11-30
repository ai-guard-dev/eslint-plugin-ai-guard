# no-unvalidated-cast

**Category:** Reliability | **Severity:** `off` (recommended), `error` (strict) | **Confidence:** medium

---

## What it does

Flags TypeScript type assertions on data that comes from outside the program:

- a fetch body: `(await res.json()) as User`, `await request.json() as CreateOrder`
- parsed JSON: `JSON.parse(raw) as Config`
- request input: `req.body as CreateOrder`, `<Filters>req.query`, `req.params as Params`

Casts forced through `unknown` (`res.json() as unknown as User`) are the same problem and are reported once.

## Why it matters

A type assertion is a promise to the compiler, not a check. Nothing verifies at runtime that the server, the file or the client sent what the type says. When the API changes, or a client sends a crafted request, the wrong data flows through code that TypeScript believes is safe, and fails far from the cause, or worse, does not fail.

AI tools write these casts because they make type errors disappear, and they appear in almost every generated fetch helper and route handler. This is the first example in Better Stack's [anti-slop rules](https://betterstack.com/community/guides/ai/anti-slop-oxlint/) for AI-generated code.

## ❌ Bad

```ts
const user = (await res.json()) as User;

export async function POST(request: Request) {
  const order = (await request.json()) as CreateOrder;
  await db.orders.create({ data: order });
}

const config = JSON.parse(fs.readFileSync('config.json', 'utf8')) as AppConfig;
```

## ✅ Good

```ts
const user = UserSchema.parse(await res.json());

export async function POST(request: Request) {
  const result = CreateOrderSchema.safeParse(await request.json());
  if (!result.success) return Response.json(result.error.flatten(), { status: 400 });
  await db.orders.create({ data: result.data });
}

// Or keep it honest and narrow before use:
const raw: unknown = JSON.parse(text);
if (!isAppConfig(raw)) throw new Error('Invalid config.json');
```

## What it does not flag

| Pattern | Why |
|---|---|
| `as unknown`, `as unknown[]`, `as Record<string, unknown>` | Honest types that force a check before use |
| `as const` | Not an assertion about external data |
| `document.getElementById('x') as HTMLDivElement`, casts of local values | Not data from outside the program |
| `res.json(data)` (Express, with an argument) | Sends a response; does not read one |
| Test files | Fixtures cast on purpose |

## Configuration

Off in `recommended`, because existing TypeScript code bases often cast fetch results; `error` in `strict`. Turn it on where request and API data should always be validated:

```js
rules: {
  'ai-guard/no-unvalidated-cast': 'warn',
}
```

TypeScript only; JavaScript has no type assertions.
