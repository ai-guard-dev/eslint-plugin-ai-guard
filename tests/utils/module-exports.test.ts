import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, describe, expect, it } from 'vitest';
import { analyzeRuntimeFile, analyzeDeclarationFile, getModuleExports, clearModuleExportsCache } from '../../src/utils/module-exports/analyze';
import { resolveSpecifier, splitSpecifier } from '../../src/utils/module-exports/resolve';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-guard-module-exports-'));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

let counter = 0;
/** Writes files under a fresh directory and returns its path. */
function files(spec: Record<string, string>): string {
  const dir = path.join(root, `case-${counter++}`);
  for (const [rel, content] of Object.entries(spec)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  }
  return dir;
}
const cjs = (code: string, extra: Record<string, string> = {}) => analyzeRuntimeFile(path.join(files({ 'index.cjs': code, ...extra }), 'index.cjs'));
const esm = (code: string, extra: Record<string, string> = {}) => analyzeRuntimeFile(path.join(files({ 'index.mjs': code, ...extra }), 'index.mjs'));
const dts = (code: string, extra: Record<string, string> = {}) => analyzeDeclarationFile(path.join(files({ 'index.d.ts': code, ...extra }), 'index.d.ts'));
const sorted = (set: Set<string>) => [...set].sort();

describe('ESM analysis', () => {
  it('collects declarations, specifiers and defaults', () => {
    const r = esm('export const a = 1; export function b() {} export class C {} const d = 1; export { d as e }; export default 1;');
    expect(r.complete).toBe(true);
    expect(sorted(r.names)).toEqual(['C', 'a', 'b', 'e']);
    expect(r.hasDefault).toBe(true);
    expect(r.esm).toBe(true);
  });

  it('follows export * (without default) and export * as ns', () => {
    const r = esm("export * from './lib.mjs'; export * as utils from './utils.mjs';", {
      'lib.mjs': 'export const x = 1; export default 2;',
      'utils.mjs': 'export const y = 1;',
    });
    expect(sorted(r.names)).toEqual(['utils', 'x']);
    expect(r.hasDefault).toBe(false);
    expect(r.complete).toBe(true);
  });

  it('is incomplete when a re-export cannot be resolved, and survives cycles', () => {
    expect(esm("export * from './missing.mjs';").complete).toBe(false);
    const r = esm("export * from './a.mjs'; export const top = 1;", {
      'a.mjs': "export * from './index.mjs'; export const fromA = 1;",
    });
    expect(r.complete).toBe(true);
    expect(sorted(r.names)).toEqual(['fromA', 'top']);
  });
});

describe('CommonJS analysis', () => {
  it('reads exports.x, module.exports.x and Object.defineProperty', () => {
    const r = cjs('exports.a = 1; module.exports.b = 2; exports["c"] = 3; Object.defineProperty(exports, "d", { get() { return 4; } }); Object.defineProperty(exports, "__esModule", { value: true });');
    expect(r.complete).toBe(true);
    expect(sorted(r.names)).toEqual(['a', 'b', 'c', 'd']);
    expect(r.cjs).toBe(true);
    expect(r.hasDefault).toBe(true);
  });

  it('reads module.exports object literals and re-exports', () => {
    const r = cjs("module.exports = { a, b: 2, c() {}, ...require('./more.cjs') };", { 'more.cjs': 'exports.m = 1;' });
    expect(sorted(r.names)).toEqual(['a', 'b', 'c', 'm']);
    expect(r.complete).toBe(true);
  });

  it('understands tsc output (helpers with a shadowing `exports` parameter, __exportStar)', () => {
    const code = `"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) { o[k2] = m[k]; }) : (function(o, m, k, k2) { o[k2] = m[k]; }));
var __exportStar = (this && this.__exportStar) || function(m, exports) {
    for (var p in m) if (p !== "default" && !Object.prototype.hasOwnProperty.call(exports, p)) __createBinding(exports, m, p);
};
var __awaiter = (this && this.__awaiter) || function (thisArg, _arguments, P, generator) { return new P(function () {}); };
Object.defineProperty(exports, "__esModule", { value: true });
exports.Client = exports.helper = void 0;
__exportStar(require("./types.cjs"), exports);
class Client {}
exports.Client = Client;
function helper() {}
exports.helper = helper;`;
    const r = cjs(code, { 'types.cjs': 'exports.Type = 1;' });
    expect(r.complete).toBe(true);
    expect(sorted(r.names)).toEqual(['Client', 'Type', 'helper']);
  });

  it('understands esbuild output (__export + __toCommonJS + __reExport)', () => {
    const code = `var __defProp = Object.defineProperty;
var __export = (target, all) => { for (var name in all) __defProp(target, name, { get: all[name], enumerable: true }); };
var __reExport = (target, mod, secondTarget) => target;
var __toCommonJS = (mod) => mod;
var src_exports = {};
__export(src_exports, { createApp: () => createApp, version: () => version });
module.exports = __toCommonJS(src_exports);
__reExport(src_exports, require("./extra.cjs"), module.exports);
function createApp() {}
const version = "1";`;
    const r = cjs(code, { 'extra.cjs': 'exports.extra = 1;' });
    expect(r.complete).toBe(true);
    expect(sorted(r.names)).toEqual(['createApp', 'extra', 'version']);
  });

  it('understands Babel\'s re-export loop and Object.assign', () => {
    const babel = cjs(`var _lib = require("./lib.cjs");
Object.keys(_lib).forEach(function (key) {
  if (key === "default" || key === "__esModule") return;
  exports[key] = _lib[key];
});
Object.assign(module.exports, { assigned: 1 });`, { 'lib.cjs': 'exports.fromLib = 1;' });
    expect(babel.complete).toBe(true);
    expect(sorted(babel.names)).toEqual(['assigned', 'fromLib']);
  });

  it('follows module.exports = <local object, class or function> and its later properties', () => {
    const obj = cjs('const api = { a: 1 }; api.b = 2; Object.defineProperty(api, "c", { value: 3 }); module.exports = api;');
    expect(obj.complete).toBe(true);
    expect(sorted(obj.names)).toEqual(['a', 'b', 'c']);

    const cls = cjs('class Store { static create() {} static VERSION = 1; get x() { return 1; } } module.exports = Store;');
    expect(cls.complete).toBe(true);
    expect(sorted(cls.names)).toEqual(['VERSION', 'create']);

    const fn = cjs('module.exports = function main() {}; module.exports.helper = () => 1;');
    expect(fn.complete).toBe(true);
    expect(sorted(fn.names)).toEqual(['helper']);
  });

  it.each([
    ['module.exports = someFactory();', 'factory call'],
    ['const api = makeApi(); module.exports = api;', 'local from a call'],
    ['const api = {}; mixin(api); module.exports = api;', 'local passed to a function'],
    ['const api = {}; module.exports = api; api[key] = 1;', 'computed key on local'],
    ['var app = module.exports = function () {}; app.extra = 1;', 'aliased module.exports'],
    ['exports[name] = 1;', 'computed export key'],
    ['register(exports);', '`exports` passed away'],
    ['(function (root, factory) { if (typeof exports === "object") factory(exports); else root.X = factory({}); })(this, function (exports) { exports.a = 1; });', 'UMD'],
    ['class Child extends Base {} module.exports = Child;', 'inherited statics'],
    ["module.exports = process.env.X ? require('./a.cjs') : require('./b.cjs');", 'conditional export'],
  ])('is incomplete for %s (%s)', (code) => {
    expect(cjs(code, { 'a.cjs': 'exports.a = 1;', 'b.cjs': 'exports.b = 1;' }).complete).toBe(false);
  });

  it('tells a shadowed `exports` apart from the module\'s', () => {
    // A nested module in a bundle assigns to its own local `exports`.
    const r = cjs('function nested(exports) { exports.inner = 1; } exports.outer = 2;');
    expect(r.complete).toBe(true);
    expect(sorted(r.names)).toEqual(['outer']);
  });
});

describe('declaration analysis', () => {
  it('collects exported declarations of every kind', () => {
    const r = dts('export interface I {} export type T = 1; export declare function f(): void; export declare const c: 1; export declare class K {} export declare enum E { A } export declare namespace NS { const x: 1; } export { f as g };');
    expect(r.complete).toBe(true);
    expect(sorted(r.names)).toEqual(['E', 'I', 'K', 'NS', 'T', 'c', 'f', 'g']);
  });

  it('exports every top-level declaration of a .d.ts unless an export statement turns it off (TypeScript\'s rule)', () => {
    expect(sorted(dts('export declare const a: 1; type Hidden = 2; interface AlsoHidden {}').names)).toEqual(['AlsoHidden', 'Hidden', 'a']);
    expect(sorted(dts('export declare const a: 1; type Hidden = 2; export {};').names)).toEqual(['a']);
    expect(sorted(dts("export * from './other'; type Hidden = 2;", { 'other.d.ts': 'export declare const x: 1;' }).names)).toEqual(['x']);
  });

  it('reads export = through namespaces, classes and type literals', () => {
    const ns = dts('declare function e(): void; declare namespace e { interface Request {} const json: 1; } export = e;');
    expect(sorted(ns.names)).toEqual(['Request', 'json']);
    expect(ns.hasDefault).toBe(true);
    const cls = dts('declare class P { static resolve(): void; static all(): void; } export = P;');
    expect(sorted(cls.names)).toEqual(['all', 'prototype', 'resolve']);
    const lit = dts('declare const lib: { parse(): void; version: string }; export = lib;');
    expect(sorted(lit.names)).toEqual(['parse', 'version']);
    expect(dts('import X = require("./y"); export = X;').complete).toBe(false);
  });

  it('is incomplete for global scripts (ambient declarations only)', () => {
    expect(dts('declare module "thing" { export const a: 1; }').complete).toBe(false);
    expect(dts('declare const globalThing: 1;').complete).toBe(false);
  });
});

describe('resolver', () => {
  it('splits specifiers', () => {
    expect(splitSpecifier('react-router')).toEqual({ name: 'react-router', subpath: '.' });
    expect(splitSpecifier('@scope/pkg/sub/path')).toEqual({ name: '@scope/pkg', subpath: './sub/path' });
    expect(splitSpecifier('./local')).toBeNull();
    expect(splitSpecifier('node:fs')).toBeNull();
    expect(splitSpecifier('#internal')).toBeNull();
  });

  it('follows exports maps: conditions (all standard ones), patterns, null targets, custom conditions ignored', () => {
    const project = files({
      'node_modules/mapped/package.json': JSON.stringify({
        name: 'mapped', version: '2.1.0',
        exports: {
          '.': { '@mapped/source': './src/index.ts', types: './dist/index.d.ts', import: './dist/index.mjs', require: './dist/index.cjs' },
          './utils/*': './dist/utils/*.mjs',
          './utils/internal': null,
          './package.json': './package.json',
        },
      }),
      'node_modules/mapped/dist/index.mjs': 'export const esmOnly = 1; export const shared = 1;',
      'node_modules/mapped/dist/index.cjs': 'exports.cjsOnly = 1; exports.shared = 1;',
      'node_modules/mapped/dist/index.d.ts': 'export declare const shared: 1;',
      'node_modules/mapped/dist/utils/format.mjs': 'export const format = 1;',
      'node_modules/mapped/src/index.ts': 'export const sourceOnly = 1;',
    });
    const root = resolveSpecifier('mapped', project)!;
    expect(root.exported).toBe(true);
    expect(root.runtime.map((f) => path.basename(f)).sort()).toEqual(['index.cjs', 'index.mjs']);
    expect(root.types.map((f) => path.basename(f))).toEqual(['index.d.ts']);

    const mod = getModuleExports('mapped', project, true)!;
    // Union of conditions: a name in either build counts; the custom-condition source does not.
    expect(sorted(mod.runtime!.names)).toEqual(['cjsOnly', 'esmOnly', 'shared']);
    expect(getModuleExports('mapped/utils/format', project, false)!.runtime!.names.has('format')).toBe(true);
    expect(resolveSpecifier('mapped/utils/internal', project)!.exported).toBe(false);
    expect(resolveSpecifier('mapped/dist/index.mjs', project)!.exported).toBe(false);
  });

  it('uses index.js when main is missing, even with a browser field', () => {
    const project = files({
      'node_modules/legacy/package.json': JSON.stringify({ name: 'legacy', version: '1.0.0', browser: 'browser.js' }),
      'node_modules/legacy/index.js': 'module.exports = { serverOnly: 1, shared: 1 };',
      'node_modules/legacy/browser.js': 'module.exports = { shared: 1 };',
    });
    clearModuleExportsCache();
    expect(sorted(getModuleExports('legacy', project, false)!.runtime!.names)).toEqual(['serverOnly', 'shared']);
  });

  it('survives a package whose main points at its own directory', () => {
    const project = files({
      'node_modules/selfref/package.json': JSON.stringify({ name: 'selfref', version: '1.0.0' }),
      'node_modules/selfref/sub/package.json': JSON.stringify({ main: '.' }),
    });
    expect(resolveSpecifier('selfref/sub', project)!.exported).toBe(false);
  });
});
