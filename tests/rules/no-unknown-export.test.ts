import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, describe, expect, it } from 'vitest';
import { ruleTester, tsRuleTester } from '../helpers/rule-tester';
import { noUnknownExport, suggestExport } from '../../src/rules/ai-patterns/no-unknown-export';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-guard-unknown-export-'));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

function write(rel: string, content: string): void {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), content);
}
const pkg = (name: string, json: Record<string, unknown>, fileMap: Record<string, string>): void => {
  write(`node_modules/${name}/package.json`, JSON.stringify({ name, version: '1.2.3', ...json }));
  for (const [rel, content] of Object.entries(fileMap)) write(`node_modules/${name}/${rel}`, content);
};

write('package.json', JSON.stringify({ name: 'app' }));

// An ESM package with an exports map, types and subpaths.
pkg('router-lib', {
  type: 'module',
  exports: {
    '.': { types: './index.d.ts', default: './index.js' },
    './client': { types: './client.d.ts', default: './client.js' },
  },
}, {
  'index.js': "export function useNavigate() {} export function useParams() {} export * from './extra.js';",
  'extra.js': 'export const Link = 1;',
  'index.d.ts': 'export declare function useNavigate(): void; export declare function useParams(): void; export declare const Link: 1; export interface NavigateOptions {}',
  'client.js': 'export const client = 1;',
  'client.d.ts': 'export declare const client: 1;',
});
// A tsc-compiled CommonJS package.
pkg('tsc-lib', { main: 'dist/index.js', types: 'dist/index.d.ts' }, {
  'dist/index.js': '"use strict";\nObject.defineProperty(exports, "__esModule", { value: true });\nexports.parse = exports.stringify = void 0;\nfunction parse() {}\nexports.parse = parse;\nfunction stringify() {}\nexports.stringify = stringify;',
  'dist/index.d.ts': 'export declare function parse(): void; export declare function stringify(): void; export type Options = {};',
});
// A CommonJS package without declarations, typed by @types.
pkg('untyped', { main: 'index.js' }, { 'index.js': 'module.exports = { connect: function () {}, close: function () {} };' });
pkg('@types/untyped', {}, { 'index.d.ts': 'export declare function connect(): void; export declare function close(): void; export interface Connection {}' });
// A package whose bundler plugin swaps the runtime build (VitePress): the declarations list the client API.
pkg('aliased-lib', { type: 'module', exports: { '.': { types: './index.d.ts', default: './node.js' } } }, {
  'node.js': 'export function createServer() {}',
  'index.d.ts': 'export declare function createServer(): void; export declare function useData(): unknown; export interface SiteConfig {}',
});
// A package whose exports cannot be known statically.
pkg('dynamic-lib', { main: 'index.js' }, { 'index.js': 'module.exports = buildApi();' });
// An ESM package augmented by the project.
pkg('augmented-lib', { type: 'module', exports: { '.': { types: './index.d.ts', default: './index.js' } } }, {
  'index.js': 'export const base = 1;',
  'index.d.ts': 'export declare const base: 1;',
});
write('src/types/augment.d.ts', "declare module 'augmented-lib' { export interface Extra {} }\nexport {};\n");

const js = path.join(root, 'src', 'app.js');
const ts = path.join(root, 'src', 'app.ts');

ruleTester.run('no-unknown-export (JavaScript)', noUnknownExport, {
  valid: [
    { code: "import { useNavigate, Link } from 'router-lib';", filename: js },
    { code: "import { client } from 'router-lib/client';", filename: js },
    { code: "import { parse } from 'tsc-lib'; const { stringify } = require('tsc-lib');", filename: js },
    { code: "import tscDefault from 'tsc-lib';", filename: js }, // CommonJS: the default is module.exports
    { code: "import { connect } from 'untyped';", filename: js },
    { code: "import * as router from 'router-lib';", filename: js },
    // Declared as a value by the package's own types (bundler-aliased runtime): importable from JavaScript.
    { code: "import { useData, createServer } from 'aliased-lib';", filename: js },
    // Unknowable exports: quiet.
    { code: "import { anything } from 'dynamic-lib';", filename: js },
    // Not installed: no-undeclared-import's job.
    { code: "import { x } from 'not-installed';", filename: js },
    // Relative and URL imports are out of scope.
    { code: "import { x } from './local.js';", filename: js },
    // Built-ins, checked against the running Node.
    { code: "import { readFile, existsSync } from 'node:fs'; import { join } from 'path';", filename: js },
    { code: "import { useNavigat } from 'router-lib';", filename: js, options: [{ allow: ['router-lib:useNavigat'] }] },
  ],
  invalid: [
    {
      code: "import { useQueryState } from 'router-lib';",
      filename: js,
      errors: [{ messageId: 'unknownExport', data: { name: 'useQueryState', source: '"router-lib"', version: ' (1.2.3)', suggestion: '' } }],
    },
    {
      code: "import { useNavigat } from 'router-lib';",
      filename: js,
      errors: [{ messageId: 'unknownExport', data: { name: 'useNavigat', source: '"router-lib"', version: ' (1.2.3)', suggestion: ' Did you mean `useNavigate`?' } }],
    },
    {
      // A type-only name cannot be imported from JavaScript.
      code: "import { NavigateOptions } from 'router-lib';",
      filename: js,
      errors: [{ messageId: 'unknownExport' }],
    },
    {
      // A type-only name cannot come from the declarations' value side either.
      code: "import { SiteConfig } from 'aliased-lib';",
      filename: js,
      errors: [{ messageId: 'unknownExport' }],
    },
    {
      code: "const { parse, parseAsync } = require('tsc-lib');",
      filename: js,
      errors: [{ messageId: 'unknownExport', data: { name: 'parseAsync', source: '"tsc-lib"', version: ' (1.2.3)', suggestion: '' } }],
    },
    {
      code: "export { useNavigate, navigate } from 'router-lib';",
      filename: js,
      errors: [{ messageId: 'unknownExport' }],
    },
    {
      code: "import router from 'router-lib';",
      filename: js,
      errors: [{ messageId: 'noDefaultExport' }],
    },
    {
      code: "import { client } from 'router-lib/internal/client';",
      filename: js,
      errors: [{ messageId: 'unknownSubpath' }],
    },
    {
      code: "import 'router-lib/styles.css';",
      filename: js,
      errors: [{ messageId: 'unknownSubpath' }],
    },
    {
      code: "import { existSync } from 'node:fs';",
      filename: js,
      errors: [{ messageId: 'unknownExport' }],
    },
  ],
});

tsRuleTester.run('no-unknown-export (TypeScript)', noUnknownExport, {
  valid: [
    // Type-only names are fine in TypeScript, with or without `type`.
    { code: "import { useNavigate, NavigateOptions } from 'router-lib';", filename: ts },
    { code: "import type { NavigateOptions } from 'router-lib';", filename: ts },
    { code: "import { parse, type Options } from 'tsc-lib';", filename: ts },
    // @types fills in what the runtime does not show.
    { code: "import { connect, Connection } from 'untyped';", filename: ts },
    // The project augments the module.
    { code: "import { base, type Extra } from 'augmented-lib';", filename: ts },
    // Built-ins in TypeScript: @types/node declares type-only names, so they are not checked.
    { code: "import { PathLike } from 'node:fs';", filename: ts },
    // Type-only deep imports resolve through TypeScript.
    { code: "import type { X } from 'router-lib/internal/types';", filename: ts },
  ],
  invalid: [
    {
      code: "import { useQueryState } from 'router-lib';",
      filename: ts,
      errors: [{ messageId: 'unknownExport' }],
    },
    {
      code: "import type { NavigateOption } from 'router-lib';",
      filename: ts,
      errors: [{ messageId: 'unknownExport', data: { name: 'NavigateOption', source: '"router-lib"', version: ' (1.2.3)', suggestion: ' Did you mean `NavigateOptions`?' } }],
    },
    {
      code: "import { connect, Connections } from 'untyped';",
      filename: ts,
      errors: [{ messageId: 'unknownExport' }],
    },
  ],
});

describe('suggestExport', () => {
  it('suggests close names only', () => {
    expect(suggestExport('readfile', ['readFile', 'writeFile'])).toBe('readFile');
    expect(suggestExport('useNavigat', ['useNavigate', 'useParams'])).toBe('useNavigate');
    expect(suggestExport('useQueryState', ['useSearchParams', 'useNavigate'])).toBeNull();
    expect(suggestExport('map', ['max', 'min'])).toBe('max');
    expect(suggestExport('x', ['_x', 'default'])).toBeNull();
  });
});
