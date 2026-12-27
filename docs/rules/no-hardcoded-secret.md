# no-hardcoded-secret

**Category:** Security | **Severity:** `error` (recommended, strict, security)

---

## What it does

Detects string literals assigned to variables with names that suggest they contain secrets: `password`, `secret`, `apiKey`, `privateKey`, `authToken`, `accessToken` and similar.

Names ending in `token` or `credential` (`token`, `githubToken`, `refresh_token`, `SLACK_TOKEN`) are reported too, but only when the value looks issued by a service: a provider key format (`ghp_`, `sk-`, `xoxb-`, a JWT and others), or 20 or more random-looking characters with an unbroken run of 16 letters and digits. The word alone is ambiguous: page, sync, CSRF, cancellation and design tokens, blockchain addresses and public tokens are not reported. In test files only provider formats count for these names, and JWT fixtures do not.

A complete key in a format only its issuer produces is reported **whatever the name is**: `stripe = 'sk_live_…'`, `key = 'ghp_…'`. This covers Stripe, OpenAI, Anthropic, AWS, GitHub, GitLab, Slack and npm keys. Google `AIza…` keys need a matching name, because browser keys (Maps, Firebase) are public by design. Test files, documentation examples (`AKIAIOSFODNN7EXAMPLE`) and `xxxx` placeholders are not reported this way.

The same complete keys are reported when they are passed straight into a call: `new Stripe('sk_live_…')`, `octokit.auth('ghp_…')`. The suggestion reads the variable name the provider uses, such as `process.env.STRIPE_SECRET_KEY`.

A `Bearer`, `Basic` or `Token` prefix in the value is ignored, so `'Bearer eyJ…'` is judged by the credential after it.

The literal is checked however it is bound: `const`/`let` declarations, assignments (`apiKey = '…'`, `cfg.apiKey = '…'`, `headers['x-api-key'] = '…'`), object properties (including quoted keys such as `'client_secret'`), class fields (`private apiKey = '…'`) and default values (`function connect(password = '…')`). For quoted keys the value must also look like a credential (no spaces, and a digit or 20+ characters), because string keys are often rule IDs or labels.

Names that describe a secret rather than hold one are skipped: the last word is a label, placeholder, text, message, hint, title, error, header, field, name, route, path, URL, endpoint, env, regex and similar (`passwordLabel`, `secretRoute`, `API_KEY_HEADER`, `OPENAI_API_KEY_ENV`). So are values that are environment variable names (`apiKey = 'OPENAI_API_KEY'`). This matters because the rule suggests `process.env.*`: a suggestion must never turn UI text into an undefined environment lookup.

Values that are not credentials are skipped too:

- Messages: two or more words (`errors.password = 'Password is required'`).
- Storage keys and route names that spell the key, with no digits (`AUTH_TOKEN: 'auth_token'`, `'@app/auth_token'`, `ForgotPassword: 'forgot-password'`). A plain word such as `password = 'adminpassword'` is still reported.
- Password hashes (`$2a$…`, `$argon2id$…`), and translated labels: text with non-Latin or accented letters and no digit (`wsPassword: 'WebSocketパスワード'`).
- Short fixtures in test files (`*.test.*`, `*.spec.*`, `tests/`, `__tests__/`): values under 20 characters, unless they have a provider key format (`sk-`, `sk_`, `AKIA`, `ghp_`, `xoxb-`, `AIza`, a JWT) and are at least 12 characters long. Seed scripts are not test files: a seeded admin password is reported.

## Why it matters

AI tools frequently generate example code with placeholder credentials that look like this:

```typescript
const API_KEY = 'sk-proj-abc123...'; // ← real-looking key
const DB_PASSWORD = 'mypassword123'; // ← placeholder that never gets replaced
```

These values are often copied verbatim into production code, pushed to version control, and exposed publicly. Scanning historical git history for leaked credentials is a standard attack technique. Once a secret is committed, it must be treated as compromised even after deletion.

This is not theoretical — leaked API keys in public repositories are discovered within minutes by automated scanners.

## ❌ Bad Example

```typescript
// Hardcoded credentials — will be committed to version control
const stripeKey = 'sk_live_abc123456789';
const dbPassword = 'SuperSecret123!';
const jwtSecret = 'my-jwt-signing-secret';

// Configuration objects with embedded secrets
const config = {
  apiKey: 'AIzaSyAbc123...',
  authToken: 'Bearer eyJhbGciOiJIUzI1NiJ9...',
};
```

## ✅ Good Example

```typescript
// Read from environment variables
const stripeKey = process.env.STRIPE_SECRET_KEY;
const dbPassword = process.env.DB_PASSWORD;
const jwtSecret = process.env.JWT_SECRET;

// Validate at startup that secrets are present
if (!stripeKey) {
  throw new Error('STRIPE_SECRET_KEY environment variable is required');
}

// Use a secrets manager (AWS SSM, Vault, etc.)
const secret = await secretsManager.getSecretValue({ SecretId: 'prod/stripe/key' });
```

## Placeholder values and test fixtures

Not reported:

- values with almost no variety, such as an all-zero key (`'0000…0000'`). In application code a provider-format placeholder (`'ghp_xxxx…'`) is still reported, because it marks where a real key is expected;
- in test files and test-runner configuration (`playwright.config.*`, `cypress.config.*`, `vitest.config.*`, `jest.config.*`, `jest.setup.*`, `setupTests.*`): fixtures such as `'password123'` or `'correct-horse-battery'`. Values that look generated (20 or more characters mixing letters and digits) and provider-format keys are still reported there;
- names that describe a secret's shape rather than hold one: `API_KEY_PREFIX`, `TOKEN_LENGTH`, `SECRET_PATTERN`, `KEY_FORMAT`;
- values too repetitive to be a credential, measured by Shannon entropy (randomness per character): very few distinct characters (`'aabbaabbaabb'`), or a unit of 2–4 characters repeated (`'abcabcabcabc'`). Longer repeated units such as `'hunter2hunter2'` are still reported. In test files, a long value only counts as generated if it is random-looking (entropy of 3 bits per character or more), so `'test1test1test1test1'` is a fixture.

## Suggested fix

Editors offer one suggestion: replace the literal with a `process.env` lookup. It is not applied by `eslint --fix`, because the environment variable may not be set yet: a silent fix would turn a working (if insecure) value into `undefined` at runtime, and an agent running `--fix` would ship that. Apply it, then add the variable to your `.env` file and secrets manager.

```typescript
// Before
const apiKey = 'sk-live-abc123';

// After
const apiKey = process.env.API_KEY;
```

The suggestion also handles object properties and assignments:

```typescript
// Before
config.clientSecret = 'super-secret-value';

// After
config.clientSecret = process.env.CLIENT_SECRET;
```

## How to fix

1. Move secrets to environment variables and read them with `process.env.YOUR_SECRET`
2. Use a `.env` file locally (add to `.gitignore`) and a secrets manager in production
3. Rotate any secrets that were previously hardcoded and committed

## Configuration

This rule has no options. It is enabled at `error` in all presets.
