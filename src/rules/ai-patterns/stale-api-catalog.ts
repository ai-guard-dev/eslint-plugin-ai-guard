/**
 * stale-api-catalog.ts — APIs that coding models keep writing after the
 * package removed them. Models learn from years of code written for older
 * major versions; the installed version decides whether an entry applies.
 *
 * Adding an entry: cite the package's own migration guide or changelog in the
 * comment above it, and add a valid and an invalid case to
 * tests/rules/no-stale-api.test.ts. An entry must never fire on code that is
 * correct for the installed version.
 */

export type StaleApiMatch =
  /** Named import or `require` destructuring from `source`, or `ns.name` on a default/namespace import of it. */
  | { kind: 'import'; source: string; names: string[] }
  /** A call whose callee ends in `chain` (`supabase.auth.signIn(...)` ends in ['auth', 'signIn']). */
  | { kind: 'call'; chain: string[]; receiver?: RegExp }
  /** An exported binding (`export async function getServerSideProps`). */
  | { kind: 'export'; names: string[] };

export interface StaleApiEntry {
  /** The package whose installed major version decides whether the entry applies. */
  package: string;
  /** First major version in which the API is removed (or deprecated for removal). */
  since: number;
  match: StaleApiMatch;
  /** Only in files whose path matches (forward slashes). */
  files?: RegExp;
  /** What changed, completing "`render` ...": "was removed in React 19". */
  change: string;
  /** The current API, as an instruction. */
  replacement: string;
}

/** Next.js App Router files: anything under an `app/` directory, unless a `pages/` directory contains it. */
const NEXT_APP_DIR = /^(?!(?:.*\/)?pages\/)(?:.*\/)?app\//;
const NEXT_APP_ROUTE_FILE = /^(?!(?:.*\/)?pages\/)(?:.*\/)?app\/(?:.*\/)?(?:page|layout|template)\.[cm]?[jt]sx?$/;

export const STALE_API_CATALOG: StaleApiEntry[] = [
  // React 18 deprecated the legacy root API; React 19 removed it.
  // https://react.dev/blog/2024/04/25/react-19-upgrade-guide#removed-reactdom-render
  {
    package: 'react-dom', since: 18,
    match: { kind: 'import', source: 'react-dom', names: ['render', 'hydrate'] },
    change: 'is the legacy root API, deprecated in React 18 and removed in React 19',
    replacement: 'Use `createRoot(container).render(...)` or `hydrateRoot(...)` from "react-dom/client".',
  },
  {
    package: 'react-dom', since: 18,
    match: { kind: 'import', source: 'react-dom', names: ['unmountComponentAtNode'] },
    change: 'was deprecated in React 18 and removed in React 19',
    replacement: 'Keep the root from `createRoot` and call `root.unmount()`.',
  },
  // https://react.dev/blog/2024/04/25/react-19-upgrade-guide#removed-reactdom-finddomnode
  {
    package: 'react-dom', since: 19,
    match: { kind: 'import', source: 'react-dom', names: ['findDOMNode'] },
    change: 'was removed in React 19',
    replacement: 'Attach a ref to the element instead.',
  },

  // React Router 6 replaced the v5 routing components and hooks.
  // https://reactrouter.com/6.30.0/upgrading/v5
  ...['react-router-dom', 'react-router'].flatMap((source): StaleApiEntry[] => [
    {
      package: source, since: 6,
      match: { kind: 'import', source, names: ['Switch'] },
      change: 'was removed in React Router 6',
      replacement: 'Use `<Routes>` with `<Route element={...}>`.',
    },
    {
      package: source, since: 6,
      match: { kind: 'import', source, names: ['Redirect'] },
      change: 'was removed in React Router 6',
      replacement: 'Use `<Navigate to="..." replace />`, or `redirect()` in a loader.',
    },
    {
      package: source, since: 6,
      match: { kind: 'import', source, names: ['useHistory'] },
      change: 'was removed in React Router 6',
      replacement: 'Use `const navigate = useNavigate()` and `navigate("/path")`.',
    },
    {
      package: source, since: 6,
      match: { kind: 'import', source, names: ['useRouteMatch'] },
      change: 'was removed in React Router 6',
      replacement: 'Use `useMatch(pattern)`.',
    },
    {
      package: source, since: 6,
      match: { kind: 'import', source, names: ['withRouter'] },
      change: 'was removed in React Router 6',
      replacement: 'Use the hooks (`useNavigate`, `useLocation`, `useParams`) in a function component.',
    },
  ]),

  // openai v4 replaced the v3 Configuration/OpenAIApi client.
  // https://github.com/openai/openai-node/discussions/217
  {
    package: 'openai', since: 4,
    match: { kind: 'import', source: 'openai', names: ['Configuration', 'OpenAIApi'] },
    change: 'is the openai v3 client, removed in v4',
    replacement: 'Use `const client = new OpenAI({ apiKey })` and `client.chat.completions.create(...)`.',
  },
  {
    package: 'openai', since: 4,
    match: { kind: 'call', chain: ['createChatCompletion'] },
    change: 'is an openai v3 method, removed in v4',
    replacement: 'Use `client.chat.completions.create(...)`; the result is the response itself, not `.data`.',
  },

  // AI SDK 4.0 removed the legacy stream helpers.
  // https://ai-sdk.dev/docs/migration-guides/migration-guide-4-0
  {
    package: 'ai', since: 4,
    match: { kind: 'import', source: 'ai', names: ['StreamingTextResponse'] },
    change: 'was removed in AI SDK 4.0',
    replacement: 'Return `streamText({ ... }).toDataStreamResponse()` (AI SDK 5: `toUIMessageStreamResponse()`).',
  },
  {
    package: 'ai', since: 4,
    match: { kind: 'import', source: 'ai', names: ['OpenAIStream', 'AnthropicStream'] },
    change: 'is a legacy provider stream, removed in AI SDK 4.0',
    replacement: 'Use `streamText` with a provider from `@ai-sdk/openai` or `@ai-sdk/anthropic`.',
  },

  // supabase-js v2 replaced the v1 auth methods.
  // https://supabase.com/docs/reference/javascript/v1/upgrade-guide
  {
    package: '@supabase/supabase-js', since: 2,
    match: { kind: 'call', chain: ['auth', 'signIn'] },
    change: 'is the supabase-js v1 auth API, removed in v2',
    replacement: 'Use `auth.signInWithPassword`, `auth.signInWithOtp` or `auth.signInWithOAuth`.',
  },
  {
    package: '@supabase/supabase-js', since: 2,
    match: { kind: 'call', chain: ['auth', 'session'] },
    change: 'is the supabase-js v1 auth API, removed in v2',
    replacement: 'Use `const { data: { session } } = await supabase.auth.getSession()`.',
  },
  {
    package: '@supabase/supabase-js', since: 2,
    match: { kind: 'call', chain: ['auth', 'user'] },
    change: 'is the supabase-js v1 auth API, removed in v2',
    replacement: 'Use `const { data: { user } } = await supabase.auth.getUser()`.',
  },

  // Express 5 removed long-deprecated request and response methods.
  // https://expressjs.com/en/guide/migrating-5.html
  {
    package: 'express', since: 5,
    match: { kind: 'call', chain: ['param'], receiver: /^(?:req|request)$/ },
    change: 'was removed in Express 5',
    replacement: 'Read `req.params`, `req.query` or `req.body` explicitly.',
  },
  {
    package: 'express', since: 5,
    match: { kind: 'call', chain: ['sendfile'], receiver: /^(?:res|response)$/ },
    change: 'was removed in Express 5',
    replacement: 'Use `res.sendFile(...)`.',
  },
  {
    package: 'express', since: 5,
    match: { kind: 'call', chain: ['del'], receiver: /^(?:app|router)$/ },
    change: 'was removed in Express 5',
    replacement: 'Use `.delete(...)`.',
  },

  // Next.js App Router: the Pages Router APIs do not work under app/.
  // https://nextjs.org/docs/app/building-your-application/upgrading/app-router-migration
  {
    package: 'next', since: 13,
    match: { kind: 'import', source: 'next/router', names: ['useRouter'] },
    files: NEXT_APP_DIR,
    change: 'from "next/router" belongs to the Pages Router and throws in the App Router',
    replacement: 'Import `useRouter` (and `usePathname`, `useSearchParams`) from "next/navigation".',
  },
  {
    package: 'next', since: 13,
    match: { kind: 'export', names: ['getServerSideProps', 'getStaticProps', 'getStaticPaths', 'getInitialProps'] },
    files: NEXT_APP_ROUTE_FILE,
    change: 'is a Pages Router data function; the App Router never calls it',
    replacement: 'Fetch data directly in the async Server Component, and use `generateStaticParams` for static paths.',
  },
];
