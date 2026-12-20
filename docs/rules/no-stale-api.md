# no-stale-api

**Category:** AI Patterns | **Severity:** `warn` (recommended), `error` (strict) | **Confidence:** medium

---

## What it does

Flags APIs that the **installed** version of a package no longer has: `ReactDOM.render` in a React 19 project, `useHistory` with React Router 6, the openai v3 `Configuration` / `OpenAIApi` client with openai v4 or later.

The rule reads the version offline, from the nearest `node_modules/<package>/package.json` (walking up, so workspace packages use the root install), or from the range in the nearest `package.json` when nothing is installed yet. When it cannot tell the version, it reports nothing. Code that is correct for the installed version is never reported.

## Why it matters

Coding models learn from years of public code, most of it written for older major versions, and their training data stops before the latest releases. So they keep writing APIs that were removed: the code looks plausible, often type-checks in JavaScript projects, and fails at runtime or in the build. Agents then "fix" the error by guessing again.

## ❌ Bad

```js
// react-dom 19 installed
import ReactDOM from 'react-dom';
ReactDOM.render(<App />, document.getElementById('root'));

// react-router-dom 6 installed
import { Switch, Redirect, useHistory } from 'react-router-dom';

// openai 4+ installed
import { Configuration, OpenAIApi } from 'openai';
const openai = new OpenAIApi(new Configuration({ apiKey }));
const res = await openai.createChatCompletion({ model, messages });

// express 5 installed
const id = req.param('id');

// next 13+, file under app/
import { useRouter } from 'next/router';
```

## ✅ Good

```js
import { createRoot } from 'react-dom/client';
createRoot(document.getElementById('root')).render(<App />);

import { Routes, Navigate, useNavigate } from 'react-router-dom';

import OpenAI from 'openai';
const client = new OpenAI({ apiKey });
const res = await client.chat.completions.create({ model, messages });

const id = req.params.id;

import { useRouter } from 'next/navigation';
```

## What it checks

| Package | From version | Removed API | Use instead |
|---|---|---|---|
| `react-dom` | 18 (removed in 19) | `render`, `hydrate`, `unmountComponentAtNode` | `createRoot` / `hydrateRoot` from `react-dom/client`, `root.unmount()` |
| `react-dom` | 19 | `findDOMNode` | a ref |
| `react-router-dom`, `react-router` | 6 | `Switch`, `Redirect`, `useHistory`, `useRouteMatch`, `withRouter` | `Routes`, `Navigate`, `useNavigate`, `useMatch`, hooks |
| `openai` | 4 | `Configuration`, `OpenAIApi`, `createChatCompletion` | `new OpenAI()`, `client.chat.completions.create()` |
| `ai` (Vercel AI SDK) | 4 | `StreamingTextResponse`, `OpenAIStream`, `AnthropicStream` | `streamText(...).toDataStreamResponse()` and the `@ai-sdk/*` providers |
| `@supabase/supabase-js` | 2 | `auth.signIn()`, `auth.session()`, `auth.user()` | `signInWithPassword` / `signInWithOtp` / `signInWithOAuth`, `getSession()`, `getUser()` |
| `express` | 5 | `req.param()`, `res.sendfile()`, `app.del()` | `req.params` / `req.query` / `req.body`, `res.sendFile()`, `.delete()` |
| `next` | 13 | `useRouter` from `next/router` in `app/`; `getServerSideProps`, `getStaticProps`, `getStaticPaths`, `getInitialProps` exported from `app/**/page`, `layout` or `template` files | `next/navigation`; fetch in the Server Component, `generateStaticParams` |
| `next` | 13 | `next/head` imported under `app/` | the `metadata` export or `generateMetadata` |
| `next` | 14 | any import of `@next/font/google` or `@next/font/local` | `next/font/google`, `next/font/local` |
| `react` | 19 | `createFactory` | JSX or `createElement` |
| `react-dom` | 19 | `unstable_renderSubtreeIntoContainer`; `renderToNodeStream` from `react-dom/server`; `Simulate`, `renderIntoDocument` and the other `react-dom/test-utils` helpers; `act` from `react-dom/test-utils` | `createPortal`; `renderToPipeableStream`; React Testing Library; `act` from `react` |
| `express` | 5 | `req.acceptsCharset()`, `req.acceptsEncoding()`, `req.acceptsLanguage()` | the plural forms (`req.acceptsLanguages()`) |
| `ai` (Vercel AI SDK) | 5 | any import of `ai/react`; `toDataStreamResponse()`, `pipeDataStreamToResponse()` | `@ai-sdk/react`; `toUIMessageStreamResponse()`, `pipeUIMessageStreamToResponse()` |
| `openai` | 4 | `openai.createCompletion()`, `createEmbedding()`, `createImage()`, `createTranscription()`, `createModeration()` | `client.completions.create()`, `client.embeddings.create()`, `client.images.generate()` and so on |
| `mongoose` | 8 | `findOneAndRemove()`, `findByIdAndRemove()` | `findOneAndDelete()`, `findByIdAndDelete()` |
| `joi`, `@hapi/joi` | 16 | `Joi.validate(value, schema)` | `schema.validate(value)` |
| `discord.js` | 14 | `MessageEmbed`, `MessageActionRow`, `MessageButton`, `MessageSelectMenu`, `MessageAttachment`, `Intents` | `EmbedBuilder`, `ActionRowBuilder`, `ButtonBuilder`, `StringSelectMenuBuilder`, `AttachmentBuilder`, `GatewayIntentBits` |
| `@pinecone-database/pinecone` | 1 | `PineconeClient` | `new Pinecone({ apiKey })` |

Each entry cites the package's migration guide in [`stale-api-catalog.ts`](../../src/rules/ai-patterns/stale-api-catalog.ts). To add one, add a catalogue entry with its source and a valid and an invalid test case; an entry must never fire on code that is correct for the installed version.

## What it does not flag

- Packages that are neither installed nor declared, and ranges that do not name a major (`latest`, `*`, `workspace:*`, git URLs).
- The same API on an older installed version (`ReactDOM.render` with react-dom 17).
- Type-only imports.
- Method names on unrelated objects: `req.param()` only on `req`/`request`, `res.sendfile()` only on `res`/`response`, `app.del()` only on `app`/`router`, `req.accepts*()` only on `req`/`request`, the openai v3 methods only on a receiver whose name contains `openai`, `Joi.validate()` only on `Joi`.

## Configuration

This rule has no options.

```js
rules: {
  'ai-guard/no-stale-api': 'warn',
}
```
