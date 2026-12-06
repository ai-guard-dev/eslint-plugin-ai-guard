/**
 * Static export analysis for installed packages.
 *
 * Every analysis returns an ExportSet with a `complete` flag. Completeness is
 * the core guarantee: it is true only when every way the file could export a
 * name was understood. Anything else (module.exports = someFunction, UMD
 * wrappers, `exports` handed to unknown code, dynamic keys, unresolvable
 * re-exports, unparseable or oversized files) makes the set incomplete, and
 * callers must then not conclude that a name is missing.
 *
 *  - ESM: export declarations, specifiers, `export * from` (followed, minus
 *    `default`), `export * as ns`.
 *  - CommonJS: the patterns Node's cjs-module-lexer recognises (exports.x =,
 *    module.exports.x =, Object.defineProperty(exports, 'x'), module.exports =
 *    { ... } and = require('x'), tsc's __exportStar/__export), plus esbuild's
 *    __export/__toCommonJS/__reExport, Babel's Object.keys(...).forEach
 *    re-export loop and Object.assign(module.exports, ...). Uses of `exports`
 *    shadowed by a parameter or local (helper functions, UMD factories) are
 *    told apart from the module's own.
 *  - Declarations (.d.ts): exported declarations of every kind, `export =`
 *    with the namespace it names, re-exports.
 */
import fs from 'fs';
import path from 'path';
import { parseDeclaration, parseJavaScript, hasModuleSyntax, visitorKeys, type Node, type Program } from './parse';
import { findPackage, definitelyTypedName, isFile, readPackageJson, resolveSpecifier, siblingDeclaration, type PackageInfo } from './resolve';
import { findAugmentation } from './augment';

export interface ExportSet {
  names: Set<string>;
  hasDefault: boolean;
  complete: boolean;
  /** At least one file is ESM (named imports are checked strictly by every toolchain). */
  esm: boolean;
  /** At least one file is CommonJS (interop gives it a default export). */
  cjs: boolean;
  /** Why the set is incomplete, for debugging and tests. */
  reason?: string;
  /** Declaration names that are types only (interfaces, type aliases, `export type`): no runtime value. */
  typeOnly: Set<string>;
  /** Declarations could not be parsed at all (TypeScript is not installed): nothing is known about them. */
  unparsed?: boolean;
}

const MAX_FILE_BYTES = 4 * 1024 * 1024;
const MAX_DEPTH = 40;

function emptySet(): ExportSet {
  return { names: new Set(), hasDefault: false, complete: true, esm: false, cjs: false, typeOnly: new Set() };
}

function incomplete(reason: string): ExportSet {
  return { names: new Set(), hasDefault: false, complete: false, esm: false, cjs: false, reason, typeOnly: new Set() };
}

/** Declarations that exist only as types. */
function isTypeOnlyDeclaration(node: Node): boolean {
  return node.type === 'TSInterfaceDeclaration' || node.type === 'TSTypeAliasDeclaration';
}

/** Merges `from` into `into`. `withDefault` is false for `export *` style re-exports. */
function merge(into: ExportSet, from: ExportSet, withDefault: boolean): void {
  for (const name of from.names) if (withDefault || name !== 'default') into.names.add(name);
  if (withDefault && from.hasDefault) into.hasDefault = true;
  if (!from.complete) {
    into.complete = false;
    into.reason ??= from.reason;
  }
  into.esm ||= from.esm;
  into.cjs ||= from.cjs;
  for (const name of from.typeOnly) if (withDefault || name !== 'default') into.typeOnly.add(name);
  if (from.unparsed) into.unparsed = true;
}

// ─── Context: cache and cycle tracking ────────────────────────────────────────

interface Ctx {
  stack: Set<string>;
  /** Set when a result depended on a file still being analyzed (a cycle); such results are not cached. */
  cycle: boolean;
  depth: number;
}

const fileCache = new Map<string, { mtimeMs: number; size: number; runtime?: ExportSet; types?: ExportSet }>();

export function clearModuleExportsCache(): void {
  fileCache.clear();
}

function cached(file: string, kind: 'runtime' | 'types', compute: (ctx: Ctx) => ExportSet, ctx: Ctx): ExportSet {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(file);
  } catch {
    return incomplete(`cannot read ${file}`);
  }
  const entry = fileCache.get(file);
  if (entry && entry.mtimeMs === stat.mtimeMs && entry.size === stat.size && entry[kind]) return entry[kind]!;
  if (stat.size > MAX_FILE_BYTES) return incomplete(`${file} is larger than ${MAX_FILE_BYTES} bytes`);
  if (ctx.stack.has(file)) {
    ctx.cycle = true;
    return emptySet(); // its names are counted where the cycle started
  }
  if (ctx.depth > MAX_DEPTH) return incomplete('re-export chain too deep');

  const outerCycle = ctx.cycle;
  ctx.cycle = false;
  ctx.stack.add(file);
  ctx.depth++;
  let result: ExportSet;
  try {
    result = compute(ctx);
  } finally {
    ctx.stack.delete(file);
    ctx.depth--;
  }
  if (!ctx.cycle) {
    const next = entry && entry.mtimeMs === stat.mtimeMs && entry.size === stat.size ? entry : { mtimeMs: stat.mtimeMs, size: stat.size };
    next[kind] = result;
    fileCache.set(file, next);
  }
  ctx.cycle = ctx.cycle || outerCycle;
  return result;
}

function newCtx(): Ctx {
  return { stack: new Set(), cycle: false, depth: 0 };
}

// ─── Re-export targets ────────────────────────────────────────────────────────

const JS_EXTENSIONS = ['.js', '.mjs', '.cjs'];

/** A relative runtime specifier inside a package: exact, then with extensions, then a directory index. */
function resolveRelativeRuntime(fromFile: string, specifier: string): string | null {
  const base = path.resolve(path.dirname(fromFile), specifier);
  if (isFile(base)) return base;
  for (const ext of [...JS_EXTENSIONS, '.json']) if (isFile(base + ext)) return base + ext;
  const json = readPackageJson(path.join(base, 'package.json'));
  if (json && typeof json.main === 'string') {
    const main = path.resolve(base, json.main);
    if (isFile(main)) return main;
    for (const ext of JS_EXTENSIONS) if (isFile(main + ext)) return main + ext;
  }
  for (const ext of JS_EXTENSIONS) if (isFile(path.join(base, `index${ext}`))) return path.join(base, `index${ext}`);
  return null;
}

/** Runtime files a specifier inside a package file refers to (relative or another package). */
function runtimeTargets(fromFile: string, specifier: string): string[] | null {
  if (specifier.startsWith('.') || specifier.startsWith('/')) {
    const file = resolveRelativeRuntime(fromFile, specifier);
    return file ? [file] : null;
  }
  if (/^node:/.test(specifier)) return null;
  const resolution = resolveSpecifier(specifier, path.dirname(fromFile));
  if (!resolution || resolution.partial || resolution.runtime.length === 0) return null;
  return resolution.runtime;
}

function analyzeReexport(fromFile: string, specifier: string, ctx: Ctx): ExportSet {
  const targets = runtimeTargets(fromFile, specifier);
  if (!targets) return incomplete(`cannot resolve "${specifier}" from ${fromFile}`);
  const out = emptySet();
  for (const target of targets) merge(out, analyzeRuntimeFileIn(target, ctx), true);
  return out;
}

// ─── Runtime files ────────────────────────────────────────────────────────────

function packageType(file: string): string | undefined {
  for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
    const json = readPackageJson(path.join(dir, 'package.json'));
    if (json) return typeof json.type === 'string' ? json.type : 'commonjs';
    if (path.basename(dir) === 'node_modules' || path.dirname(dir) === dir) return undefined;
  }
}

export function analyzeRuntimeFile(file: string): ExportSet {
  return analyzeRuntimeFileIn(file, newCtx());
}

function analyzeRuntimeFileIn(file: string, ctx: Ctx): ExportSet {
  return cached(file, 'runtime', (c) => computeRuntime(file, c), ctx);
}

function computeRuntime(file: string, ctx: Ctx): ExportSet {
  const ext = path.extname(file).toLowerCase();
  if (!JS_EXTENSIONS.includes(ext)) return incomplete(`${ext || 'extensionless'} file`);
  let code: string;
  try {
    code = fs.readFileSync(file, 'utf8');
  } catch {
    return incomplete(`cannot read ${file}`);
  }
  if (code.startsWith('#!')) code = `//${code.slice(2)}`;
  const declaredEsm = ext === '.mjs' || (ext === '.js' && packageType(file) === 'module');
  const parsed = parseJavaScript(code, ext !== '.cjs');
  if (!parsed) return incomplete(`cannot parse ${file}`);
  const isEsm = ext !== '.cjs' && parsed.module && (declaredEsm || hasModuleSyntax(parsed.ast));
  return isEsm ? analyzeEsm(parsed.ast, file, ctx) : analyzeCjs(parsed.ast, file, ctx);
}

// ─── ESM ──────────────────────────────────────────────────────────────────────

function nameOf(node: { type: string; name?: string; value?: unknown }): string {
  return node.type === 'Identifier' ? String(node.name) : String(node.value);
}

function declaredNames(decl: Node): string[] {
  switch (decl.type) {
    case 'FunctionDeclaration':
    case 'ClassDeclaration':
    case 'TSDeclareFunction':
    case 'TSInterfaceDeclaration':
    case 'TSTypeAliasDeclaration':
    case 'TSEnumDeclaration':
      return decl.id ? [decl.id.name] : [];
    case 'TSModuleDeclaration': {
      // namespace A.B { } declares A
      let id: Node = decl.id;
      while (id.type === 'TSQualifiedName') id = id.left;
      return id.type === 'Identifier' ? [id.name] : [];
    }
    case 'TSImportEqualsDeclaration':
      return [decl.id.name];
    case 'VariableDeclaration':
      return decl.declarations.flatMap((d) => patternNames(d.id));
    default:
      return [];
  }
}

function patternNames(pattern: Node): string[] {
  switch (pattern.type) {
    case 'Identifier':
      return [pattern.name];
    case 'ObjectPattern':
      return pattern.properties.flatMap((p) => (p.type === 'RestElement' ? patternNames(p.argument) : patternNames(p.value)));
    case 'ArrayPattern':
      return pattern.elements.flatMap((e) => (e ? patternNames(e) : []));
    case 'AssignmentPattern':
      return patternNames(pattern.left);
    case 'RestElement':
      return patternNames(pattern.argument);
    default:
      return [];
  }
}

function analyzeEsm(ast: Program, file: string, ctx: Ctx): ExportSet {
  const out = emptySet();
  out.esm = true;
  for (const statement of ast.body) {
    if (statement.type === 'ExportDefaultDeclaration') {
      out.hasDefault = true;
    } else if (statement.type === 'ExportNamedDeclaration') {
      if (statement.declaration) for (const name of declaredNames(statement.declaration)) out.names.add(name);
      for (const spec of statement.specifiers) {
        const exported = nameOf(spec.exported);
        if (exported === 'default') out.hasDefault = true;
        else out.names.add(exported);
      }
    } else if (statement.type === 'ExportAllDeclaration') {
      if (statement.exported) out.names.add(nameOf(statement.exported));
      else merge(out, analyzeReexport(file, statement.source.value, ctx), false);
    }
  }
  return out;
}

// ─── CommonJS ─────────────────────────────────────────────────────────────────

type AnyNode = Node & Record<string, unknown>;

function isNode(value: unknown): value is AnyNode {
  return !!value && typeof value === 'object' && typeof (value as { type?: unknown }).type === 'string';
}

function staticKey(node: AnyNode, computed: boolean): string | null {
  if (!computed && node.type === 'Identifier') return node.name as string;
  if (node.type === 'Literal' && (typeof node.value === 'string' || typeof node.value === 'number')) return String(node.value);
  if (node.type === 'TemplateLiteral' && (node.expressions as unknown[]).length === 0) return ((node.quasis as Array<{ value: { cooked: string } }>)[0]).value.cooked;
  return null;
}

/** `require('x')` -> 'x'. */
function requireSpecifier(node: AnyNode | null | undefined): string | null {
  if (!node || node.type !== 'CallExpression') return null;
  const callee = node.callee as AnyNode;
  const args = node.arguments as AnyNode[];
  if (callee.type !== 'Identifier' || callee.name !== 'require' || args.length !== 1) return null;
  return args[0].type === 'Literal' && typeof args[0].value === 'string' ? (args[0].value as string) : null;
}

/** Callee name of `fn(...)` or `obj.fn(...)` (tslib.__exportStar). */
function calleeName(node: AnyNode): string | null {
  const callee = node.callee as AnyNode;
  if (callee.type === 'Identifier') return callee.name as string;
  if (callee.type === 'MemberExpression' && !callee.computed && (callee.property as AnyNode).type === 'Identifier') return (callee.property as AnyNode).name as string;
  // (0, tslib.__exportStar)(...) as emitted by tsc with importHelpers
  if (callee.type === 'SequenceExpression') {
    const last = (callee.expressions as AnyNode[]).at(-1);
    if (last?.type === 'MemberExpression' && (last.property as AnyNode).type === 'Identifier') return (last.property as AnyNode).name as string;
  }
  return null;
}

const REEXPORT_HELPERS = new Set(['__exportStar', '__export', '__reExport']);
const HELPER_DEFINITIONS = new Set(['__export', '__exportStar', '__createBinding', '__reExport', '__setModuleDefault', '__importStar', '__importDefault', '__toCommonJS', '__copyProps']);
const FUNCTION_TYPES = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);

/** Names a function scope binds: parameters, hoisted var/function declarations, top-level let/const/class. */
function functionBindings(fn: AnyNode): Set<string> {
  const names = new Set<string>();
  for (const param of fn.params as Node[]) for (const n of patternNames(param)) names.add(n);
  if (fn.type === 'FunctionExpression' && fn.id) names.add((fn.id as AnyNode).name as string);
  const body = fn.body as AnyNode;
  if (body.type !== 'BlockStatement') return names;
  const keys = visitorKeys();
  const walk = (node: AnyNode, top: boolean): void => {
    if (node.type === 'VariableDeclaration') {
      if (node.kind === 'var' || top) for (const d of node.declarations as Node[]) for (const n of patternNames((d as AnyNode).id as Node)) names.add(n);
    } else if (node.type === 'FunctionDeclaration' && node.id) {
      names.add((node.id as AnyNode).name as string);
      return;
    } else if (node.type === 'ClassDeclaration' && node.id && top) {
      names.add((node.id as AnyNode).name as string);
    }
    if (FUNCTION_TYPES.has(node.type) || node.type === 'ClassDeclaration' || node.type === 'ClassExpression') return;
    for (const key of keys[node.type] ?? []) {
      const child = node[key];
      if (Array.isArray(child)) child.forEach((c) => isNode(c) && walk(c, false));
      else if (isNode(child)) walk(child, false);
    }
  };
  for (const statement of body.body as AnyNode[]) walk(statement, true);
  return names;
}

interface Scope {
  exports: boolean; // `exports` refers to the module's
  module: boolean; // `module` refers to the module's
  thisIsExports: boolean; // `this` is module.exports (top level, or arrows at top level)
}

function analyzeCjs(ast: Program, file: string, ctx: Ctx): ExportSet {
  const out = emptySet();
  out.cjs = true;
  out.hasDefault = true; // interop: the module object itself
  const reexports: string[] = [];
  const keys = visitorKeys();

  // Top-level bindings: `const lib = require('x')` (re-exported as a whole), esbuild export objects.
  const requireBound = new Map<string, string>();
  /** `module.exports = api`: names resolved after the walk from api's declaration and uses. */
  const exportedLocals: string[] = [];
  const esbuildTargets = new Map<string, { names: Set<string>; complete: boolean; reexports: string[] }>();
  let toCommonJsTarget: string | null = null;

  for (const statement of ast.body as AnyNode[]) {
    if (statement.type !== 'VariableDeclaration') continue;
    for (const d of statement.declarations as AnyNode[]) {
      const id = d.id as AnyNode;
      if (id.type !== 'Identifier') continue;
      const spec = requireSpecifier(d.init as AnyNode);
      if (spec) requireBound.set(id.name as string, spec);
      if ((d.init as AnyNode | null)?.type === 'ObjectExpression' && ((d.init as AnyNode).properties as unknown[]).length === 0) {
        esbuildTargets.set(id.name as string, { names: new Set(), complete: true, reexports: [] });
      }
    }
  }

  const fail = (reason: string): void => {
    if (out.complete) {
      out.complete = false;
      out.reason = `${reason} (${path.basename(file)})`;
    }
  };

  const isModuleExports = (node: AnyNode, scope: Scope): boolean =>
    node.type === 'MemberExpression' && !node.computed && scope.module &&
    (node.object as AnyNode).type === 'Identifier' && (node.object as AnyNode).name === 'module' &&
    (node.property as AnyNode).type === 'Identifier' && (node.property as AnyNode).name === 'exports';

  /** `exports`, `module.exports` or top-level `this`: the export object. */
  const isExportObject = (node: AnyNode, scope: Scope): boolean =>
    (node.type === 'Identifier' && node.name === 'exports' && scope.exports) ||
    isModuleExports(node, scope) ||
    (node.type === 'ThisExpression' && scope.thisIsExports);

  /** module.exports = <value> */
  const assignModuleExports = (value: AnyNode, scope: Scope): void => {
    const spec = requireSpecifier(value);
    if (spec) {
      reexports.push(spec);
      return;
    }
    if (value.type === 'Identifier' && requireBound.has(value.name as string)) {
      reexports.push(requireBound.get(value.name as string)!);
      return;
    }
    if (value.type === 'Identifier' && scope.exports && scope.module) {
      exportedLocals.push(value.name as string);
      return;
    }
    if (value.type === 'ObjectExpression') {
      for (const prop of value.properties as AnyNode[]) {
        if (prop.type === 'SpreadElement') {
          const s = requireSpecifier(prop.argument as AnyNode);
          if (s) reexports.push(s);
          else fail('spread of an unknown value into module.exports');
          continue;
        }
        const key = staticKey(prop.key as AnyNode, prop.computed as boolean);
        if (key === null) fail('computed key in module.exports');
        else out.names.add(key);
        visit(prop.value as AnyNode, scope);
      }
      return;
    }
    if (value.type === 'CallExpression' && calleeName(value) === '__toCommonJS') {
      const arg = (value.arguments as AnyNode[])[0];
      if (arg?.type === 'Identifier' && esbuildTargets.has(arg.name as string)) {
        toCommonJsTarget = arg.name as string;
        return;
      }
    }
    if (value.type === 'AssignmentExpression') {
      visit(value, scope);
      return;
    }
    // A function module: its nameable exports are the later `module.exports.x = ...` assignments.
    if (value.type === 'FunctionExpression' || value.type === 'ArrowFunctionExpression') {
      visit(value, scope);
      return;
    }
    if (value.type === 'ClassExpression' && !value.superClass) {
      for (const member of (value.body as AnyNode).body as AnyNode[]) {
        if (member.type === 'StaticBlock') fail('class with a static block assigned to module.exports');
        else if ((member.type === 'MethodDefinition' || member.type === 'PropertyDefinition') && member.static) {
          const key = staticKey(member.key as AnyNode, member.computed as boolean);
          if (key === null) fail('computed static member');
          else out.names.add(key);
        }
      }
      visit(value, scope);
      return;
    }
    fail(`module.exports is assigned a ${value.type}`);
    visit(value, scope);
  };

  const addReexportArgs = (args: AnyNode[], scope: Scope): boolean => {
    let found = false;
    for (const arg of args) {
      const spec = requireSpecifier(arg) ?? (arg.type === 'Identifier' ? requireBound.get(arg.name as string) ?? null : null);
      if (spec) {
        reexports.push(spec);
        found = true;
      } else if (!isExportObject(arg, scope) && !(arg.type === 'Identifier' && esbuildTargets.has(arg.name as string))) {
        visit(arg, scope);
      }
    }
    return found;
  };

  function visit(node: AnyNode | null | undefined, scope: Scope): void {
    if (!node) return;
    switch (node.type) {
      case 'Identifier':
        // Reached only in reference position (see MemberExpression / Property handling below).
        if ((node.name === 'exports' && scope.exports) || (node.name === 'module' && scope.module)) fail(`\`${node.name as string}\` is used in a way that is not understood`);
        return;
      case 'ThisExpression':
        if (scope.thisIsExports) fail('top-level `this` escapes');
        return;

      case 'FunctionDeclaration':
      case 'FunctionExpression':
      case 'ArrowFunctionExpression': {
        if (node.type === 'FunctionDeclaration' && node.id && HELPER_DEFINITIONS.has((node.id as AnyNode).name as string)) return;
        const bound = functionBindings(node);
        const inner: Scope = {
          exports: scope.exports && !bound.has('exports'),
          module: scope.module && !bound.has('module'),
          thisIsExports: node.type === 'ArrowFunctionExpression' ? scope.thisIsExports : false,
        };
        visit(node.body as AnyNode, inner);
        return;
      }

      case 'VariableDeclarator': {
        const id = node.id as AnyNode;
        const init = node.init as AnyNode | null;
        // tsc/esbuild helper definitions: `var __exportStar = (this && this.__exportStar) || function (m, exports) {...}`
        if (id.type === 'Identifier' && HELPER_DEFINITIONS.has(id.name as string)) return;
        // Any tslib helper of that shape (__awaiter, __assign, __extends, ...): `this` is only read.
        if (
          id.type === 'Identifier' && (id.name as string).startsWith('__') && init?.type === 'LogicalExpression' &&
          (init.left as AnyNode).type === 'LogicalExpression' && ((init.left as AnyNode).left as AnyNode).type === 'ThisExpression'
        ) {
          visit(init.right as AnyNode, { ...scope, thisIsExports: false });
          return;
        }
        // var app = module.exports = ...: properties added through `app` are exports we do not track.
        if (init?.type === 'AssignmentExpression' && isModuleExports(init.left as AnyNode, scope)) fail('module.exports is aliased by a variable');
        visit(node.init as AnyNode, scope);
        return;
      }

      case 'AssignmentExpression': {
        const left = node.left as AnyNode;
        const right = node.right as AnyNode;
        if (left.type === 'MemberExpression' && isExportObject(left.object as AnyNode, scope)) {
          const key = staticKey(left.property as AnyNode, left.computed as boolean);
          if (key === null) fail('assignment to a computed export key');
          else if (key !== '__esModule') out.names.add(key);
          visit(right, scope);
          return;
        }
        if (isModuleExports(left, scope)) {
          assignModuleExports(right, scope);
          return;
        }
        if (left.type === 'Identifier' && left.name === 'exports' && scope.exports) {
          if (isModuleExports(right, scope)) return; // exports = module.exports
          if (right.type === 'AssignmentExpression' && isModuleExports(right.left as AnyNode, scope)) {
            visit(right, scope);
            return;
          }
          fail('`exports` is reassigned');
          return;
        }
        if (right.type === 'AssignmentExpression' && isModuleExports(right.left as AnyNode, scope)) fail('module.exports is aliased by an assignment');
        visit(left, scope);
        visit(right, scope);
        return;
      }

      case 'CallExpression': {
        const name = calleeName(node);
        const args = node.arguments as AnyNode[];
        const callee = node.callee as AnyNode;
        const isObjectMethod = (method: string): boolean =>
          callee.type === 'MemberExpression' && !callee.computed && (callee.object as AnyNode).type === 'Identifier' &&
          (callee.object as AnyNode).name === 'Object' && (callee.property as AnyNode).name === method;

        if (isObjectMethod('defineProperty') && args[0] && isExportObject(args[0], scope)) {
          const key = args[1] ? staticKey(args[1], true) : null;
          if (key === null) fail('Object.defineProperty with a computed key');
          else if (key !== '__esModule') out.names.add(key);
          for (const arg of args.slice(2)) visit(arg, scope);
          return;
        }
        if (isObjectMethod('defineProperties') && args[0] && isExportObject(args[0], scope)) {
          const props = args[1];
          if (props?.type !== 'ObjectExpression') fail('Object.defineProperties with a non-literal map');
          else for (const p of props.properties as AnyNode[]) {
            const key = p.type === 'Property' ? staticKey(p.key as AnyNode, p.computed as boolean) : null;
            if (key === null) fail('Object.defineProperties with a computed key');
            else out.names.add(key);
          }
          return;
        }
        if (isObjectMethod('assign') && args[0] && isExportObject(args[0], scope)) {
          for (const arg of args.slice(1)) {
            if (arg.type === 'ObjectExpression') {
              for (const p of arg.properties as AnyNode[]) {
                if (p.type === 'SpreadElement') {
                  const s = requireSpecifier(p.argument as AnyNode);
                  if (s) reexports.push(s);
                  else fail('Object.assign spreads an unknown value');
                  continue;
                }
                const key = staticKey(p.key as AnyNode, p.computed as boolean);
                if (key === null) fail('Object.assign with a computed key');
                else out.names.add(key);
                visit(p.value as AnyNode, scope);
              }
            } else {
              const s = requireSpecifier(arg) ?? (arg.type === 'Identifier' ? requireBound.get(arg.name as string) ?? null : null);
              if (s) reexports.push(s);
              else fail('Object.assign copies an unknown value into the exports');
            }
          }
          return;
        }
        // Babel: Object.keys(_lib).forEach(function (key) { ... exports[key] = _lib[key] ... })
        if (
          callee.type === 'MemberExpression' && !callee.computed && (callee.property as AnyNode).name === 'forEach' &&
          (callee.object as AnyNode).type === 'CallExpression'
        ) {
          const keysCall = callee.object as AnyNode;
          const keysCallee = keysCall.callee as AnyNode;
          const target = (keysCall.arguments as AnyNode[])[0];
          if (
            keysCallee.type === 'MemberExpression' && (keysCallee.object as AnyNode).name === 'Object' && (keysCallee.property as AnyNode).name === 'keys' &&
            target?.type === 'Identifier' && requireBound.has(target.name as string) && args[0] && FUNCTION_TYPES.has(args[0].type)
          ) {
            reexports.push(requireBound.get(target.name as string)!);
            return; // the callback's dynamic `exports[key]` writes are this re-export
          }
        }
        // esbuild: __export(target_exports, { a: () => a, ... })
        if (name === '__export' && args.length === 2 && args[0].type === 'Identifier' && esbuildTargets.has(args[0].name as string) && args[1].type === 'ObjectExpression') {
          const target = esbuildTargets.get(args[0].name as string)!;
          for (const p of args[1].properties as AnyNode[]) {
            const key = p.type === 'Property' ? staticKey(p.key as AnyNode, p.computed as boolean) : null;
            if (key === null) target.complete = false;
            else target.names.add(key);
          }
          return;
        }
        // esbuild: __reExport(target_exports, require("x"), module.exports)
        if (name === '__reExport' && args[0]?.type === 'Identifier' && esbuildTargets.has(args[0].name as string)) {
          const target = esbuildTargets.get(args[0].name as string)!;
          for (const arg of args.slice(1)) {
            const s = requireSpecifier(arg);
            if (s) target.reexports.push(s);
          }
          return;
        }
        // tsc: __exportStar(require("./x"), exports); __export(require("./x")); tslib.__exportStar(...)
        if (name && REEXPORT_HELPERS.has(name) && addReexportArgs(args, scope)) return;

        visit(callee, scope);
        for (const arg of args) visit(arg, scope);
        return;
      }

      case 'MemberExpression': {
        const object = node.object as AnyNode;
        if (isModuleExports(node, scope)) {
          // A bare `module.exports` value (not a property read, not an assignment target) escapes.
          fail('module.exports is used as a value');
          return;
        }
        if (object.type === 'Identifier' && object.name === 'module' && scope.module) {
          return; // module.id, module.hot, module.require ...
        }
        if (isExportObject(object, scope) || isModuleExports(object, scope)) {
          // A property read: exports.x, module.exports.x, this.__exportStar
          if (node.computed) visit(node.property as AnyNode, scope);
          return;
        }
        visit(object, scope);
        if (node.computed) visit(node.property as AnyNode, scope);
        return;
      }

      case 'UnaryExpression':
        if (node.operator === 'typeof' && (node.argument as AnyNode).type === 'Identifier') return; // typeof exports / module
        visit(node.argument as AnyNode, scope);
        return;

      case 'BinaryExpression': {
        // require.main === module
        const isModuleRef = (n: AnyNode): boolean => n.type === 'Identifier' && n.name === 'module';
        if ((node.operator === '===' || node.operator === '!==' || node.operator === '==' || node.operator === '!=') &&
          (isModuleRef(node.left as AnyNode) || isModuleRef(node.right as AnyNode))) {
          return;
        }
        visit(node.left as AnyNode, scope);
        visit(node.right as AnyNode, scope);
        return;
      }

      case 'Property':
      case 'MethodDefinition':
      case 'PropertyDefinition':
        if (node.computed) visit(node.key as AnyNode, scope);
        visit(node.value as AnyNode, scope);
        return;

      case 'LabeledStatement':
        visit(node.body as AnyNode, scope);
        return;
      case 'BreakStatement':
      case 'ContinueStatement':
        return;

      default:
        for (const key of keys[node.type] ?? []) {
          const child = node[key];
          if (Array.isArray(child)) for (const c of child) { if (isNode(c)) visit(c, scope); }
          else if (isNode(child)) visit(child, scope);
        }
    }
  }

  const topScope: Scope = { exports: true, module: true, thisIsExports: true };
  for (const statement of ast.body as AnyNode[]) visit(statement, topScope);

  for (const local of new Set(exportedLocals)) {
    const result = analyzeExportedLocal(ast, local);
    for (const name of result.names) out.names.add(name);
    reexports.push(...result.reexports);
    if (!result.complete) fail(result.reason ?? `module.exports = ${local}`);
  }

  if (toCommonJsTarget) {
    const target = esbuildTargets.get(toCommonJsTarget)!;
    for (const name of target.names) out.names.add(name);
    if (!target.complete) fail('esbuild export map with a computed key');
    reexports.push(...target.reexports);
  }

  for (const spec of reexports) merge(out, analyzeReexport(file, spec, ctx), false);
  return out;
}

// ─── module.exports = <local binding> ─────────────────────────────────────────

interface LocalExports {
  names: Set<string>;
  reexports: string[];
  complete: boolean;
  reason?: string;
}

/**
 * Names exported by `module.exports = api` where `api` is a top-level object
 * literal, function or class: the literal's keys or the class's static members,
 * plus every `api.x = ...`, `Object.defineProperty(api, 'x')` and
 * `Object.assign(api, {...})`. Every other use of `api` (passed to a function,
 * aliased, reassigned, returned, deleted from) could add or remove properties
 * we cannot see, and makes the result incomplete.
 */
function analyzeExportedLocal(ast: Program, name: string): LocalExports {
  const result: LocalExports = { names: new Set(), reexports: [], complete: true };
  const fail = (reason: string): LocalExports => {
    if (result.complete) {
      result.complete = false;
      result.reason = reason;
    }
    return result;
  };

  // 1. The declaration.
  const decls: AnyNode[] = [];
  let declInit: AnyNode | null = null;
  for (const statement of ast.body as AnyNode[]) {
    if ((statement.type === 'FunctionDeclaration' || statement.type === 'ClassDeclaration') && (statement.id as AnyNode | null)?.name === name) {
      decls.push(statement);
      declInit = statement;
    }
    if (statement.type === 'VariableDeclaration') {
      for (const d of statement.declarations as AnyNode[]) {
        if ((d.id as AnyNode).type === 'Identifier' && (d.id as AnyNode).name === name) {
          decls.push(d);
          declInit = d.init as AnyNode | null;
        }
      }
    }
  }
  if (decls.length !== 1 || !declInit) return fail(`module.exports = ${name}, which is not a single top-level declaration`);

  const addKey = (key: AnyNode, computed: boolean): void => {
    const k = staticKey(key, computed);
    if (k === null) fail(`computed property on ${name}`);
    else result.names.add(k);
  };
  const addObjectLiteral = (obj: AnyNode): void => {
    for (const p of obj.properties as AnyNode[]) {
      if (p.type === 'SpreadElement') {
        const s = requireSpecifier(p.argument as AnyNode);
        if (s) result.reexports.push(s);
        else fail(`spread of an unknown value into ${name}`);
      } else addKey(p.key as AnyNode, p.computed as boolean);
    }
  };

  switch (declInit.type) {
    case 'ObjectExpression':
      addObjectLiteral(declInit);
      break;
    case 'FunctionDeclaration':
    case 'FunctionExpression':
    case 'ArrowFunctionExpression':
      break;
    case 'ClassDeclaration':
    case 'ClassExpression':
      for (const member of ((declInit.body as AnyNode).body as AnyNode[])) {
        if (member.type === 'StaticBlock') return fail(`static block in ${name}`);
        if ((member.type === 'MethodDefinition' || member.type === 'PropertyDefinition') && member.static) addKey(member.key as AnyNode, member.computed as boolean);
      }
      if (declInit.superClass) return fail(`${name} extends another class (inherited statics)`);
      break;
    default:
      return fail(`module.exports = ${name}, a ${declInit.type}`);
  }

  // 2. Every reference to the binding.
  const keys = visitorKeys();
  const isName = (n: AnyNode | null | undefined): boolean => !!n && n.type === 'Identifier' && n.name === name;
  const objectMethod = (call: AnyNode, method: string): boolean => {
    const callee = call.callee as AnyNode;
    return callee.type === 'MemberExpression' && !callee.computed && (callee.object as AnyNode).type === 'Identifier' &&
      (callee.object as AnyNode).name === 'Object' && (callee.property as AnyNode).name === method;
  };

  const onReference = (node: AnyNode, parent: AnyNode, grand: AnyNode | undefined): void => {
    if (parent.type === 'MemberExpression' && parent.object === node) {
      if (grand?.type === 'AssignmentExpression' && grand.left === parent) addKey(parent.property as AnyNode, parent.computed as boolean);
      else if (grand?.type === 'UnaryExpression' && grand.operator === 'delete') fail(`a property is deleted from ${name}`);
      return; // reads, calls of methods, name.prototype.x = ...
    }
    if ((parent.type === 'CallExpression' || parent.type === 'NewExpression') && parent.callee === node) return;
    if (parent.type === 'UnaryExpression' && parent.operator === 'typeof') return;
    if (parent.type === 'CallExpression' && (parent.arguments as AnyNode[])[0] === node) {
      const args = parent.arguments as AnyNode[];
      if (objectMethod(parent, 'defineProperty') && args[1]) return addKey(args[1], true);
      if (objectMethod(parent, 'defineProperties') && args[1]?.type === 'ObjectExpression') {
        for (const p of args[1].properties as AnyNode[]) {
          if (p.type === 'Property') addKey(p.key as AnyNode, p.computed as boolean);
          else fail(`Object.defineProperties spreads into ${name}`);
        }
        return;
      }
      if (objectMethod(parent, 'assign')) {
        for (const arg of args.slice(1)) {
          if (arg.type === 'ObjectExpression') addObjectLiteral(arg);
          else fail(`Object.assign copies an unknown value into ${name}`);
        }
        return;
      }
    }
    // module.exports = name  (the export itself)
    if (parent.type === 'AssignmentExpression' && parent.right === node) {
      const left = parent.left as AnyNode;
      if (left.type === 'MemberExpression' && (left.object as AnyNode).type === 'Identifier' && (left.object as AnyNode).name === 'module' &&
        (left.property as AnyNode).type === 'Identifier' && (left.property as AnyNode).name === 'exports') return;
    }
    fail(`${name} is used in a way that could change its properties (${parent.type})`);
  };

  const walk = (node: AnyNode, parents: AnyNode[]): void => {
    if (!result.complete) return;
    const parent = parents[parents.length - 1];
    if (node.type === 'Identifier') {
      if (isName(node) && parent) onReference(node, parent, parents[parents.length - 2]);
      return;
    }
    if (FUNCTION_TYPES.has(node.type)) {
      // A parameter or local with the same name hides the binding (not the function expression naming itself).
      const bound = functionBindings(node);
      if (bound.has(name) && !(node === declInit && node.type === 'FunctionExpression')) return;
      const body = node.body as AnyNode;
      walk(body, [...parents, node]);
      return;
    }
    const next = [...parents, node];
    const visitChild = (child: unknown, key: string): void => {
      if (!isNode(child)) return;
      // Binding and label positions are not references.
      if (key === 'id' && (node.type === 'VariableDeclarator' || node.type === 'ClassDeclaration' || node.type === 'ClassExpression')) return;
      if (key === 'label') return;
      if (key === 'property' && node.type === 'MemberExpression' && !node.computed) return;
      if (key === 'key' && (node.type === 'Property' || node.type === 'MethodDefinition' || node.type === 'PropertyDefinition') && !node.computed) return;
      walk(child, next);
    };
    for (const key of keys[node.type] ?? []) {
      const child = node[key];
      if (Array.isArray(child)) child.forEach((c) => visitChild(c, key));
      else visitChild(child, key);
    }
  };
  for (const statement of ast.body as AnyNode[]) walk(statement, [ast as AnyNode]);
  return result;
}

// ─── Declarations ─────────────────────────────────────────────────────────────

const DTS_SUFFIXES = ['.d.ts', '.d.mts', '.d.cts', '.ts', '.mts', '.cts'];

function resolveRelativeDeclaration(fromFile: string, specifier: string): string | null {
  const base = path.resolve(path.dirname(fromFile), specifier);
  const stem = base.replace(/\.(?:[cm]?js|d\.[cm]?ts|[cm]?ts)$/, '');
  for (const suffix of DTS_SUFFIXES) if (isFile(stem + suffix)) return stem + suffix;
  for (const suffix of DTS_SUFFIXES) if (isFile(path.join(base, `index${suffix}`))) return path.join(base, `index${suffix}`);
  return null;
}

function declarationTargets(fromFile: string, specifier: string): string[] | null {
  if (specifier.startsWith('.') || specifier.startsWith('/')) {
    const file = resolveRelativeDeclaration(fromFile, specifier);
    return file ? [file] : null;
  }
  const types = declarationFilesFor(specifier, path.dirname(fromFile));
  return types && types.length > 0 ? types : null;
}

export function analyzeDeclarationFile(file: string): ExportSet {
  return analyzeDeclarationIn(file, newCtx());
}

function analyzeDeclarationIn(file: string, ctx: Ctx): ExportSet {
  return cached(file, 'types', (c) => computeDeclaration(file, c), ctx);
}

/**
 * What `export = X` exposes as named members, as TypeScript sees it: members of
 * `declare namespace X`, static members of `declare class X` (plus `prototype`),
 * and the properties of a `declare const X: { ... }` type literal. A function
 * contributes nothing. Null when X's shape cannot be read from this file.
 */
function exportEqualsMembers(ast: Program, name: string): Set<string> | null {
  let found = false;
  const members = new Set<string>();
  const unwrap = (s: Node): Node => (s.type === 'ExportNamedDeclaration' && s.declaration ? s.declaration : s);
  for (const raw of ast.body) {
    const statement = unwrap(raw);
    if (statement.type === 'TSModuleDeclaration' && statement.id.type === 'Identifier' && statement.id.name === name) {
      found = true;
      const body = statement.body;
      // namespace A.B { } nests module declarations; only the simple form is followed.
      if (!body || body.type !== 'TSModuleBlock') return null;
      for (const member of body.body) {
        if (member.type === 'ExportAllDeclaration') return null;
        const inner = unwrap(member);
        if (member.type === 'ExportNamedDeclaration') for (const spec of member.specifiers) members.add(nameOf(spec.exported));
        for (const n of declaredNames(inner)) members.add(n);
      }
    } else if (statement.type === 'ClassDeclaration' && statement.id?.name === name) {
      found = true;
      if (statement.superClass) return null; // inherited statics
      members.add('prototype');
      for (const member of statement.body.body) {
        if ((member.type === 'MethodDefinition' || member.type === 'PropertyDefinition' || member.type === 'TSAbstractMethodDefinition' || member.type === 'TSAbstractPropertyDefinition') && member.static) {
          if (member.computed || (member.key.type !== 'Identifier' && member.key.type !== 'Literal')) return null;
          members.add(nameOf(member.key));
        }
      }
    } else if ((statement.type === 'FunctionDeclaration' || statement.type === 'TSDeclareFunction') && statement.id?.name === name) {
      found = true;
    } else if (statement.type === 'VariableDeclaration') {
      for (const d of statement.declarations) {
        if (d.id.type !== 'Identifier' || d.id.name !== name) continue;
        found = true;
        const annotation = d.id.typeAnnotation?.typeAnnotation;
        if (!annotation || annotation.type !== 'TSTypeLiteral') return null;
        for (const m of annotation.members) {
          if ((m.type !== 'TSPropertySignature' && m.type !== 'TSMethodSignature') || m.computed || (m.key.type !== 'Identifier' && m.key.type !== 'Literal')) return null;
          members.add(nameOf(m.key));
        }
      }
    }
  }
  return found ? members : null;
}

/** Top-level declarations a .d.ts file exports implicitly (see computeDeclaration). */
function implicitDeclarationNames(ast: Program): string[] {
  const names: string[] = [];
  for (const statement of ast.body) {
    if (statement.type === 'TSModuleDeclaration' && (statement.id.type !== 'Identifier' || statement.kind === 'global')) continue; // declare module "x" / declare global
    if (statement.type === 'TSImportEqualsDeclaration') continue;
    names.push(...declaredNames(statement));
  }
  return names;
}

function computeDeclaration(file: string, ctx: Ctx): ExportSet {
  let code: string;
  try {
    code = fs.readFileSync(file, 'utf8');
  } catch {
    return incomplete(`cannot read ${file}`);
  }
  const ast = parseDeclaration(code, file);
  if (!ast) return { ...incomplete(`cannot parse declarations ${file} (is TypeScript installed?)`), unparsed: true };

  const out = emptySet();
  let sawExport = false;
  // `export { ... }`, `export * from`, `export default` and `export =` turn off a declaration file's
  // implicit export of every top-level declaration; `export <declaration>` alone does not.
  let explicitExportStatement = false;
  for (const statement of ast.body) {
    switch (statement.type) {
      case 'ExportDefaultDeclaration':
        sawExport = true;
        explicitExportStatement = true;
        out.hasDefault = true;
        break;
      case 'ExportNamedDeclaration':
        sawExport = true;
        if (!statement.declaration) explicitExportStatement = true;
        if (statement.declaration) {
          for (const name of declaredNames(statement.declaration)) {
            out.names.add(name);
            if (isTypeOnlyDeclaration(statement.declaration)) out.typeOnly.add(name);
          }
        }
        for (const spec of statement.specifiers) {
          const exported = nameOf(spec.exported);
          if (exported === 'default') out.hasDefault = true;
          else {
            out.names.add(exported);
            if (statement.exportKind === 'type' || spec.exportKind === 'type') out.typeOnly.add(exported);
          }
        }
        break;
      case 'ExportAllDeclaration': {
        sawExport = true;
        explicitExportStatement = true;
        if (statement.exported) {
          out.names.add(nameOf(statement.exported));
          break;
        }
        const targets = declarationTargets(file, statement.source.value);
        if (!targets) {
          merge(out, incomplete(`cannot resolve declarations "${statement.source.value}" from ${file}`), false);
          break;
        }
        for (const target of targets) merge(out, analyzeDeclarationIn(target, ctx), false);
        break;
      }
      case 'TSExportAssignment': {
        sawExport = true;
        explicitExportStatement = true;
        out.hasDefault = true; // `export =` is importable as default with esModuleInterop
        const expr = statement.expression;
        if (expr.type !== 'Identifier') {
          merge(out, incomplete(`export = of a ${expr.type}`), false);
          break;
        }
        const members = exportEqualsMembers(ast, expr.name);
        if (members) for (const m of members) out.names.add(m);
        else merge(out, incomplete(`export = ${expr.name}, whose members cannot be read from this file`), false);
        break;
      }
      case 'TSImportEqualsDeclaration':
        if ((statement as { importKind?: string; isExport?: boolean }).isExport) {
          sawExport = true;
          out.names.add(statement.id.name);
        }
        break;
      default:
        break;
    }
  }
  if (!sawExport) return incomplete(`${path.basename(file)} has no top-level exports (global or ambient declarations)`);
  if (!explicitExportStatement && /\.d\.[cm]?ts$/.test(file)) {
    for (const statement of ast.body) {
      for (const name of implicitDeclarationNames({ ...ast, body: [statement] })) {
        out.names.add(name);
        if (isTypeOnlyDeclaration(statement)) out.typeOnly.add(name);
      }
    }
  }
  return out;
}

// ─── Package-level entry points ───────────────────────────────────────────────

/** Declaration files for a bare specifier: the package's own, else @types. */
export function declarationFilesFor(specifier: string, fromDir: string): string[] | null {
  const resolution = resolveSpecifier(specifier, fromDir);
  if (resolution && resolution.types.length > 0) return resolution.types;
  const at = specifier.startsWith('@') ? specifier.indexOf('/', specifier.indexOf('/') + 1) : specifier.indexOf('/');
  const name = at === -1 ? specifier : specifier.slice(0, at);
  const sub = at === -1 ? '' : specifier.slice(at);
  const dt = findPackage(definitelyTypedName(name), fromDir);
  if (!dt) return null;
  return typesInPackage(dt, sub ? `.${sub}` : '.');
}

function typesInPackage(pkg: PackageInfo, subpath: string): string[] | null {
  if (subpath === '.') {
    for (const field of ['types', 'typings']) {
      const value = pkg.json[field];
      if (typeof value === 'string') {
        const abs = path.resolve(pkg.dir, value);
        const file = isFile(abs) ? abs : siblingDeclaration(abs);
        if (file) return [file];
      }
    }
    const index = path.join(pkg.dir, 'index.d.ts');
    return isFile(index) ? [index] : null;
  }
  const file = resolveRelativeDeclaration(path.join(pkg.dir, 'index.d.ts'), subpath);
  return file ? [file] : null;
}

export interface ModuleExports {
  pkg: PackageInfo;
  subpath: string;
  /** False: the package's exports map (or files) do not provide this subpath. */
  exported: boolean | null;
  /** Null when no runtime file provides the subpath (a types-only entry). */
  runtime: ExportSet | null;
  /** Null when no declarations exist (package's own or @types). */
  types: ExportSet | null;
}

/**
 * Why `mod`'s type exports may have names its declaration files do not show:
 * a module augmentation in the project or in an installed package that
 * depends on it. Null when nothing augments it. Expensive the first time per
 * project (scans TypeScript files), so callers check it only before reporting.
 */
export function typeAugmentation(mod: ModuleExports, specifier: string): string | null {
  return findAugmentation(specifier, mod.pkg.name, mod.pkg.root);
}

const resolutionCache = new Map<string, { at: number; value: ModuleExports | null }>();
const RESOLUTION_TTL_MS = 10_000;

export function clearModuleExportsResolutionCache(): void {
  resolutionCache.clear();
}

/**
 * What a bare import specifier provides when imported from `fromDir`. Null
 * when the package is not installed.
 */
export function getModuleExports(specifier: string, fromDir: string, wantTypes: boolean): ModuleExports | null {
  const key = `${wantTypes ? 't' : 'r'}\0${specifier}\0${fromDir}`;
  const hit = resolutionCache.get(key);
  if (hit && Date.now() - hit.at < RESOLUTION_TTL_MS) return hit.value;

  const resolution = resolveSpecifier(specifier, fromDir);
  let value: ModuleExports | null = null;
  if (resolution) {
    const ctx = newCtx();
    let runtime: ExportSet | null = null;
    if (resolution.runtime.length > 0) {
      runtime = emptySet();
      for (const file of resolution.runtime) merge(runtime, analyzeRuntimeFileIn(file, ctx), true);
      if (resolution.partial) {
        runtime.complete = false;
        runtime.reason ??= 'the exports map could not be fully followed';
      }
    } else if (resolution.exported !== false && resolution.partial) {
      runtime = incomplete('the exports map could not be fully followed');
    }

    let types: ExportSet | null = null;
    if (wantTypes) {
      const files = resolution.types.length > 0 ? resolution.types : declarationFilesFor(specifier, fromDir);
      if (files && files.length > 0) {
        types = emptySet();
        for (const file of files) merge(types, analyzeDeclarationIn(file, ctx), true);
        if (resolution.partial && resolution.types.length > 0) {
          types.complete = false;
          types.reason ??= 'typesVersions or the exports map could not be fully followed';
        }
      }
    }
    value = { pkg: resolution.pkg, subpath: resolution.subpath, exported: resolution.exported, runtime, types };
  }
  resolutionCache.set(key, { at: Date.now(), value });
  return value;
}
