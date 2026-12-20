import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll } from 'vitest';
import { ruleTester } from '../helpers/rule-tester';
import { noStaleApi, clearStaleApiCache } from '../../src/rules/ai-patterns/no-stale-api';

// Two projects on disk: one on current majors, one still on the old ones.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-guard-stale-api-'));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

/** Installed packages are declared as dependencies unless `declared` says otherwise. */
function project(name: string, installed: Record<string, string>, declared: Record<string, string> = Object.fromEntries(Object.keys(installed).map((p) => [p, '*']))): string {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, dependencies: declared }));
  for (const [pkg, version] of Object.entries(installed)) {
    const pkgDir = path.join(dir, 'node_modules', pkg);
    fs.mkdirSync(pkgDir, { recursive: true });
    fs.writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify({ name: pkg, version }));
  }
  return dir;
}

const current = project('current', {
  'react-dom': '19.1.0',
  'react-router-dom': '6.30.1',
  openai: '5.10.0',
  ai: '5.0.0',
  '@supabase/supabase-js': '2.45.0',
  express: '5.1.0',
  next: '15.3.0',
});
const legacy = project('legacy', {
  'react-dom': '17.0.2',
  'react-router-dom': '5.3.4',
  openai: '3.3.0',
  express: '4.21.2',
  '@supabase/supabase-js': '1.35.7',
});
// Declared but not installed (fresh clone before `npm install`): the range decides.
const declaredOnly = project('declared', {}, { 'react-dom': '^19.0.0', 'react-router-dom': 'latest' });
// Installed only as another package's dependency (express pulled in by an SDK): not this project's API.
const transitive = project('transitive', { express: '5.1.0', 'react-dom': '19.1.0' }, { 'some-sdk': '^1.0.0' });
// A workspace package: the copy installed at the repository root counts.
const workspace = path.join(current, 'packages', 'web');
fs.mkdirSync(workspace, { recursive: true });
fs.writeFileSync(path.join(workspace, 'package.json'), JSON.stringify({ name: 'web' }));

const at = (dir: string, file = 'src/index.js'): string => path.join(dir, file);
clearStaleApiCache();

ruleTester.run('no-stale-api', noStaleApi, {
  valid: [
    // Correct for the installed version.
    { code: "import { createRoot } from 'react-dom/client'; createRoot(el).render(app);", filename: at(current) },
    { code: "import { Routes, Route, useNavigate } from 'react-router-dom';", filename: at(current) },
    { code: "import OpenAI from 'openai'; const c = new OpenAI(); await c.chat.completions.create({});", filename: at(current) },
    { code: "await supabase.auth.signInWithPassword({ email, password }); await supabase.auth.getSession();", filename: at(current) },
    { code: 'app.get("/u/:id", (req, res) => res.sendFile(req.params.id)); app.delete("/x", h);', filename: at(current) },
    // Old APIs on the old versions are correct there.
    { code: "import ReactDOM from 'react-dom'; ReactDOM.render(app, el);", filename: at(legacy) },
    { code: "import { Switch, useHistory } from 'react-router-dom';", filename: at(legacy) },
    { code: "import { Configuration, OpenAIApi } from 'openai'; await openai.createChatCompletion({});", filename: at(legacy) },
    { code: 'const id = req.param("id"); res.sendfile(p);', filename: at(legacy) },
    { code: 'await supabase.auth.signIn({ email });', filename: at(legacy) },
    // Package not installed or declared anywhere: the version is unknown, so nothing is reported.
    // At the filesystem root, so no package.json above it (a home directory can have one) is found.
    { code: "import { Switch } from 'react-router-dom';", filename: path.join(path.parse(os.tmpdir()).root, 'ai-guard-no-project', 'a.js') },
    // A tag like "latest" says nothing about the major.
    { code: "import { Switch } from 'react-router-dom';", filename: at(declaredOnly) },
    // Installed only transitively: the project does not use these packages' APIs directly.
    { code: "import { render } from 'react-dom'; const id = req.param('id');", filename: at(transitive) },
    // Hono's context also has req.param(); only a bare `req`/`request` receiver is Express.
    { code: "app.get('/u/:id', (c) => c.json({ id: c.req.param('id') })); this.app.del('/x', h);", filename: at(current) },
    // Unrelated look-alikes.
    { code: 'const p = params.param("id"); other.auth.signInWithOtp({});', filename: at(current) },
    { code: 'const p = ctx.req.query.id; render(app);', filename: at(current) },
    { code: "import { useRouter } from 'next/router';", filename: at(current, 'pages/index.js') },
    { code: 'export async function getServerSideProps() { return { props: {} }; }', filename: at(current, 'pages/index.js') },
    { code: 'export async function getServerSideProps() { return { props: {} }; }', filename: at(current, 'src/app/lib/data.js') },
    { code: "import type { RouteComponentProps } from 'react-router-dom';", filename: at(current, 'src/a.ts') },
  ],
  invalid: [
    {
      code: "import ReactDOM from 'react-dom';\nReactDOM.render(app, document.getElementById('root'));",
      filename: at(current),
      errors: [{
        message: '`render` is the legacy root API, deprecated in React 18 and removed in React 19, and this project uses react-dom 19.1.0. Use `createRoot(container).render(...)` or `hydrateRoot(...)` from "react-dom/client".',
        line: 2,
      }],
    },
    {
      code: "import { render, unmountComponentAtNode, findDOMNode } from 'react-dom';",
      filename: at(current),
      errors: [{ messageId: 'staleApi' }, { messageId: 'staleApi' }, { messageId: 'staleApi' }],
    },
    {
      code: "const { hydrate } = require('react-dom');",
      filename: at(current),
      errors: [{ messageId: 'staleApi' }],
    },
    {
      code: "import { Switch, Redirect, useHistory, withRouter, useRouteMatch } from 'react-router-dom';",
      filename: at(current),
      errors: Array.from({ length: 5 }, () => ({ messageId: 'staleApi' as const })),
    },
    {
      code: "import { Configuration, OpenAIApi } from 'openai';\nconst r = await openai.createChatCompletion({ model: 'gpt-4' });",
      filename: at(current),
      errors: [{ messageId: 'staleApi', line: 1 }, { messageId: 'staleApi', line: 1 }, { messageId: 'staleApi', line: 2 }],
    },
    {
      code: "import { StreamingTextResponse, OpenAIStream } from 'ai';",
      filename: at(current),
      errors: [{ messageId: 'staleApi' }, { messageId: 'staleApi' }],
    },
    {
      code: 'await supabase.auth.signIn({ email, password });\nconst s = supabase.auth.session();\nconst u = this.client.auth.user();',
      filename: at(current),
      errors: [{ messageId: 'staleApi', line: 1 }, { messageId: 'staleApi', line: 2 }, { messageId: 'staleApi', line: 3 }],
    },
    {
      code: 'app.get("/u", (req, res) => { const id = req.param("id"); res.sendfile(file); });\napp.del("/x", handler);',
      filename: at(current),
      errors: [{ messageId: 'staleApi' }, { messageId: 'staleApi' }, { messageId: 'staleApi', line: 2 }],
    },
    {
      code: "import { useRouter } from 'next/router';",
      filename: at(current, 'src/app/dashboard/settings.js'),
      errors: [{ messageId: 'staleApi' }],
    },
    {
      code: 'export async function getServerSideProps() { return { props: {} }; }\nexport default function Page() { return null; }',
      filename: at(current, 'app/blog/page.js'),
      errors: [{ messageId: 'staleApi' }],
    },
    {
      // Declared range, not installed yet.
      code: "import { render } from 'react-dom';",
      filename: at(declaredOnly),
      errors: [{ messageId: 'staleApi' }],
    },
    {
      // Workspace package without its own node_modules: the root install counts.
      code: "import { useHistory } from 'react-router-dom';",
      filename: at(workspace),
      errors: [{ messageId: 'staleApi' }],
    },
  ],
});

// ─── Catalogue additions: each entry on a version that has it and one that does not ─

const modern = project('modern', {
  react: '19.1.0',
  'react-dom': '19.1.0',
  next: '15.3.0',
  express: '5.1.0',
  ai: '5.0.0',
  openai: '5.10.0',
  mongoose: '8.9.0',
  joi: '17.13.0',
  'discord.js': '14.16.0',
  '@pinecone-database/pinecone': '4.0.0',
});
const older = project('older', {
  react: '18.3.1',
  'react-dom': '18.3.1',
  next: '13.5.0',
  express: '4.21.2',
  ai: '4.3.0',
  openai: '3.3.0',
  mongoose: '7.6.0',
  joi: '15.1.1',
  'discord.js': '13.17.0',
  '@pinecone-database/pinecone': '0.1.6',
});

const additions = [
  "import { createFactory } from 'react';",
  "import { unstable_renderSubtreeIntoContainer } from 'react-dom';",
  "import { Simulate, renderIntoDocument } from 'react-dom/test-utils';",
  "import { act } from 'react-dom/test-utils';",
  "import { renderToNodeStream } from 'react-dom/server';",
  "app.get('/', (req, res) => res.send(req.acceptsLanguage('en')));",
  "import { useChat } from 'ai/react';",
  'return result.toDataStreamResponse();',
  "const r = await openai.createCompletion({ prompt: 'x' });",
  'await User.findOneAndRemove({ email });',
  'await User.findByIdAndRemove(id);',
  'const { error } = Joi.validate(body, schema);',
  "import { MessageEmbed, Intents } from 'discord.js';",
  "import { PineconeClient } from '@pinecone-database/pinecone';",
];

ruleTester.run('no-stale-api (catalogue additions)', noStaleApi, {
  valid: [
    // The same code is correct on the versions that still have these APIs.
    ...additions.map((code) => ({ code, filename: at(older) })),
    { code: "import { Inter } from '@next/font/google';", filename: at(older) },
    // Current APIs.
    { code: "import { act } from 'react'; import { renderToPipeableStream } from 'react-dom/server';", filename: at(modern) },
    { code: "import { Inter } from 'next/font/google'; import localFont from 'next/font/local';", filename: at(modern) },
    { code: "import { useChat } from '@ai-sdk/react'; return result.toUIMessageStreamResponse();", filename: at(modern) },
    { code: "const r = await client.completions.create({}); await User.findOneAndDelete({ email });", filename: at(modern) },
    { code: 'const { error } = schema.validate(body);', filename: at(modern) },
    { code: "import { EmbedBuilder, GatewayIntentBits } from 'discord.js'; import { Pinecone } from '@pinecone-database/pinecone';", filename: at(modern) },
    // next/head is fine in the Pages Router.
    { code: "import Head from 'next/head';", filename: at(modern, 'pages/index.js') },
    // Look-alikes: a project's own createImage helper, another object's validate.
    { code: 'const img = await createImage(file); validator.validate(body); req.acceptsLanguages("en");', filename: at(modern) },
  ],
  invalid: [
    { code: additions[0], filename: at(modern), errors: [{ messageId: 'staleApi' }] },
    { code: additions[1], filename: at(modern), errors: [{ messageId: 'staleApi' }] },
    { code: additions[2], filename: at(modern), errors: [{ messageId: 'staleApi' }, { messageId: 'staleApi' }] },
    {
      code: additions[3],
      filename: at(modern),
      errors: [{ message: '`act` moved out of react-dom/test-utils in React 19, and this project uses react-dom 19.1.0. Import `act` from "react".' }],
    },
    { code: additions[4], filename: at(modern), errors: [{ messageId: 'staleApi' }] },
    { code: additions[5], filename: at(modern), errors: [{ messageId: 'staleApi' }] },
    { code: additions[6], filename: at(modern), errors: [{ messageId: 'staleApi' }] },
    { code: additions[7], filename: at(modern), errors: [{ messageId: 'staleApi' }] },
    { code: additions[8], filename: at(modern), errors: [{ messageId: 'staleApi' }] },
    { code: additions[9], filename: at(modern), errors: [{ messageId: 'staleApi' }] },
    { code: additions[10], filename: at(modern), errors: [{ messageId: 'staleApi' }] },
    { code: additions[11], filename: at(modern), errors: [{ messageId: 'staleApi' }] },
    { code: additions[12], filename: at(modern), errors: [{ messageId: 'staleApi' }, { messageId: 'staleApi' }] },
    { code: additions[13], filename: at(modern), errors: [{ messageId: 'staleApi' }] },
    {
      code: "import { Inter } from '@next/font/google';",
      filename: at(modern),
      errors: [{ message: '`@next/font/google` is the @next/font package, removed in Next.js 14, and this project uses next 15.3.0. Import from "next/font/google" (built into Next.js) and remove @next/font.' }],
    },
    { code: "const localFont = require('@next/font/local');", filename: at(modern), errors: [{ messageId: 'staleApi' }] },
    { code: "import Head from 'next/head';", filename: at(modern, 'app/about/page.js'), errors: [{ messageId: 'staleApi' }] },
  ],
});
