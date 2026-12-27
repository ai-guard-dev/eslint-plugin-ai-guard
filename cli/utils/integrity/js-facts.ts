/**
 * Parse JavaScript/TypeScript and extract the facts integrity analysis compares:
 * directive comments, test declarations, assertion counts and `as any` casts.
 *
 * Parsing goes through ESLint's Linter with the same parsers the runner uses
 * (espree, or @typescript-eslint/parser for TS), so comments and strings are
 * handled by a real parser — `it.skip` inside a string or comment never counts.
 */

import { createRequire } from 'module';
import { IN_HOOK_BUNDLE } from '../hooks/bundle.js';
import path from 'path';
import {
  parseEslintDirectives,
  parseOxlintDirectives,
  parseTsDirectives,
  type CommentLike,
  type EslintDirective,
  type TsDirective,
} from '../directives.js';

export interface TestDecl {
  kind: 'test' | 'suite';
  title: string;
  /** Titles from the outermost suite to this declaration, joined with " > ". */
  path: string;
  line: number;
  /** Skipped by this declaration itself (`.skip`, `xit`, `fixme`). */
  skipped: boolean;
  /** Skipped by itself or by an enclosing suite. */
  effectiveSkipped: boolean;
  focused: boolean;
  todo: boolean;
  conditional: boolean;
  parameterized: boolean;
  /** Python: marked as expected to fail (xfail / expectedFailure); it runs, but failures no longer fail the run. */
  xfail?: boolean;
  /** Python: the body starts with a bare `return`, so nothing after it runs. */
  earlyReturn?: boolean;
}

export interface JsFacts {
  /** ESLint directives, plus Oxlint ones (marked `linter: 'oxlint'`). */
  eslintDirectives: EslintDirective[];
  tsDirectives: TsDirective[];
  tests: TestDecl[];
  assertions: { total: number; strict: number; loose: number };
  anyCasts: number[];
}

export type ParseOutcome = { ok: true; facts: JsFacts } | { ok: false; error: string };

type AstNode = { type: string; loc?: { start: { line: number; column: number } }; [key: string]: unknown };

const TEST_BASES = new Set(['it', 'test', 'specify', 'xit', 'xtest', 'xspecify', 'fit', 'ftest']);
const SUITE_BASES = new Set(['describe', 'suite', 'context', 'xdescribe', 'xcontext', 'xsuite', 'fdescribe']);
const SKIP_BASES = new Set(['xit', 'xtest', 'xspecify', 'xdescribe', 'xcontext', 'xsuite']);
const FOCUS_BASES = new Set(['fit', 'ftest', 'fdescribe']);
const MODIFIERS = new Set([
  'skip', 'only', 'todo', 'each', 'for', 'concurrent', 'sequential', 'failing', 'fails',
  'skipIf', 'runIf', 'fixme', 'describe', 'serial', 'parallel', 'fail', 'slow', 'shuffle',
  // @effect/vitest: it.effect, it.scoped, it.live, it.scopedLive, it.prop, it.effect.prop
  'effect', 'scoped', 'live', 'scopedLive', 'prop',
]);
const TABLE_MODIFIERS = new Set(['each', 'for']);
const CONDITIONAL_MODIFIERS = new Set(['skipIf', 'runIf']);

const LOOSE_MATCHERS = new Set(['toBeTruthy', 'toBeFalsy', 'toBeDefined', 'toHaveBeenCalled', 'toBeCalled']);
const STRICT_MATCHERS = new Set([
  'toBe', 'toEqual', 'toStrictEqual', 'toMatchObject', 'toHaveBeenCalledWith', 'toBeCalledWith',
  'toHaveBeenLastCalledWith', 'toHaveBeenNthCalledWith', 'toHaveReturnedWith', 'toHaveBeenCalledTimes',
  'toContain', 'toContainEqual', 'toHaveLength', 'toMatch', 'toBeNull', 'toBeUndefined', 'toBeNaN',
  'toBeCloseTo', 'toBeGreaterThan', 'toBeGreaterThanOrEqual', 'toBeLessThan', 'toBeLessThanOrEqual',
  'toHaveProperty', 'toBeInstanceOf',
]);
const ASSERT_STRICT = new Set(['equal', 'strictEqual', 'deepEqual', 'deepStrictEqual', 'notEqual', 'notStrictEqual',
  'notDeepStrictEqual', 'throws', 'rejects', 'doesNotThrow', 'match', 'doesNotMatch']);

// ─── Parser loading ───────────────────────────────────────────────────────────

let linterCtor: (new (opts: { configType: 'flat' }) => {
  verify(code: string, config: unknown[], opts: { filename: string }): Array<{ fatal?: boolean; message: string; line?: number }>;
}) | null = null;
/** A loaded parser, or why none could be loaded. */
type TsParserResult = { parser: unknown } | { parser: null; reason: string };
const tsParserCache = new Map<string, TsParserResult>();

async function getLinter(): Promise<NonNullable<typeof linterCtor>> {
  if (!linterCtor) {
    const mod = await import('eslint') as unknown as { Linter: NonNullable<typeof linterCtor> };
    linterCtor = mod.Linter;
  }
  return linterCtor;
}

type TsParserLoader = (cwd: string, isolated: boolean) => unknown;
let testLoader: TsParserLoader | null = null;

/** Replace how the TypeScript parser is loaded (tests only); null restores the default. */
export function setTsParserLoaderForTesting(loader: TsParserLoader | null): void {
  testLoader = loader;
  tsParserCache.clear();
}

function isModuleNotFound(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 'MODULE_NOT_FOUND';
}

function firstLine(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).split('\n')[0];
}

function defaultLoader(cwd: string, isolated: boolean): unknown {
  // A parser that is installed but fails to load (typescript-eslint 8 refuses
  // TypeScript 7, for example) is reported with its own message.
  let loadError: unknown = null;
  if (!isolated && !IN_HOOK_BUNDLE) {
    try {
      return createRequire(path.join(cwd, 'package.json'))('@typescript-eslint/parser');
    } catch (err) {
      if (!isModuleNotFound(err)) loadError = err;
    }
  }
  try {
    return require('@typescript-eslint/parser');
  } catch (err) {
    if (loadError) throw loadError;
    if (isModuleNotFound(err)) return null;
    throw err;
  }
}

function loadTsParser(cwd: string, isolated: boolean): TsParserResult {
  const key = isolated ? '(packaged)' : cwd;
  const cached = tsParserCache.get(key);
  if (cached) return cached;
  let result: TsParserResult;
  try {
    const parser = (testLoader ?? defaultLoader)(cwd, isolated);
    result = parser ? { parser } : { parser: null, reason: 'install @typescript-eslint/parser to analyze TypeScript' };
  } catch (err) {
    result = { parser: null, reason: `@typescript-eslint/parser failed to load: ${firstLine(err)}` };
  }
  tsParserCache.set(key, result);
  return result;
}

const TS_EXT = new Set(['.ts', '.tsx', '.mts', '.cts']);
export const JS_TS_EXTENSIONS = new Set(['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.mts', '.cts']);

interface ParsedSource { ast: AstNode; comments: CommentLike[] }

interface CapturedSource {
  ast: AstNode;
  getAllComments(): Array<{ type: string; value: string; loc: { start: { line: number; column: number }; end: { line: number; column: number } } }>;
}

async function parseSource(code: string, repoPath: string, cwd: string, isolated: boolean): Promise<ParsedSource | { error: string }> {
  const ext = path.extname(repoPath).toLowerCase();
  const isTs = TS_EXT.has(ext);
  const loaded = isTs ? loadTsParser(cwd, isolated) : null;
  if (loaded && 'reason' in loaded) return { error: `PARSER_UNAVAILABLE: ${loaded.reason}` };
  const tsParser = loaded?.parser ?? null;
  const Linter = await getLinter();
  const linter = new Linter({ configType: 'flat' });
  const jsx = ext === '.tsx' || ext === '.jsx' || (!isTs);

  for (const sourceType of ['module', 'script'] as const) {
    const holder: { sourceCode: CapturedSource | null } = { sourceCode: null };
    const plugin = {
      rules: {
        capture: {
          meta: { type: 'problem', schema: [] },
          create(context: { sourceCode?: CapturedSource; getSourceCode?: () => CapturedSource }) {
            holder.sourceCode = context.sourceCode ?? context.getSourceCode?.() ?? null;
            return {};
          },
        },
      },
    };
    const config = [{
      files: ['**/*.js', '**/*.jsx', '**/*.mjs', '**/*.cjs', '**/*.ts', '**/*.tsx', '**/*.mts', '**/*.cts'],
      plugins: { 'ai-guard-facts': plugin },
      rules: { 'ai-guard-facts/capture': 'error' },
      linterOptions: { noInlineConfig: false, reportUnusedDisableDirectives: 'off' },
      languageOptions: {
        ecmaVersion: 'latest',
        sourceType,
        ...(tsParser ? { parser: tsParser } : {}),
        parserOptions: { ecmaVersion: 'latest', sourceType, ecmaFeatures: { jsx } },
      },
    }];
    const messages = linter.verify(code, config, { filename: `integrity-input${ext || '.js'}` });
    const fatal = messages.find((m) => m.fatal);
    const sourceCode = holder.sourceCode;
    if (!fatal && sourceCode) {
      const comments = sourceCode.getAllComments().map((c) => ({
        type: c.type, value: c.value,
        line: c.loc.start.line, column: c.loc.start.column,
        endLine: c.loc.end.line, endColumn: c.loc.end.column,
      }));
      return { ast: sourceCode.ast, comments };
    }
    if (sourceType === 'script') return { error: `PARSE_ERROR: ${fatal?.message ?? 'could not parse'}${fatal?.line ? ` (line ${fatal.line})` : ''}` };
  }
  return { error: 'PARSE_ERROR' };
}

/** Parse source and return its AST, for config analyzers that inspect object literals. */
export async function parseAst(code: string, repoPath: string, cwd: string, isolated = false): Promise<AstNode | null> {
  const parsed = await parseSource(code, repoPath, cwd, isolated);
  return 'ast' in parsed ? parsed.ast : null;
}

/** Like parseAst, but says why parsing failed (`PARSER_UNAVAILABLE: …`, `PARSE_ERROR: …`). */
export async function parseAstOrError(code: string, repoPath: string, cwd: string, isolated = false): Promise<{ ast: AstNode } | { error: string }> {
  const parsed = await parseSource(code, repoPath, cwd, isolated);
  return 'ast' in parsed ? { ast: parsed.ast } : { error: parsed.error };
}

// ─── AST helpers ──────────────────────────────────────────────────────────────

function isNode(value: unknown): value is AstNode {
  return typeof value === 'object' && value !== null && typeof (value as { type?: unknown }).type === 'string';
}

const SKIP_KEYS = new Set(['parent', 'loc', 'range', 'tokens', 'comments']);

function children(node: AstNode): AstNode[] {
  const out: AstNode[] = [];
  for (const [key, value] of Object.entries(node)) {
    if (SKIP_KEYS.has(key)) continue;
    if (Array.isArray(value)) { for (const v of value) if (isNode(v)) out.push(v); }
    else if (isNode(value)) out.push(value);
  }
  return out;
}

function identName(node: unknown): string | null {
  return isNode(node) && node.type === 'Identifier' ? String(node.name) : null;
}

function memberProp(node: AstNode): string | null {
  if (node.type !== 'MemberExpression' || node.computed) return null;
  return identName(node.property);
}

interface CalleeInfo {
  base: string;
  modifiers: string[];
  tableApplied: boolean;
  conditional: boolean;
}

function flattenCallee(node: unknown): CalleeInfo | null {
  if (!isNode(node)) return null;
  if (node.type === 'Identifier') return { base: String(node.name), modifiers: [], tableApplied: false, conditional: false };
  if (node.type === 'MemberExpression') {
    const prop = memberProp(node);
    const inner = flattenCallee(node.object);
    if (!prop || !inner) return null;
    return { ...inner, modifiers: [...inner.modifiers, prop] };
  }
  if (node.type === 'CallExpression' || node.type === 'TaggedTemplateExpression') {
    const inner = flattenCallee(node.type === 'CallExpression' ? node.callee : node.tag);
    if (!inner) return null;
    const last = inner.modifiers[inner.modifiers.length - 1];
    if (TABLE_MODIFIERS.has(last)) return { ...inner, tableApplied: true };
    if (node.type === 'CallExpression' && CONDITIONAL_MODIFIERS.has(last)) return { ...inner, conditional: true };
    return null;
  }
  return null;
}

function titleOf(arg: unknown, hasCallback: boolean): string | null {
  if (!isNode(arg)) return null;
  if (arg.type === 'Literal' && typeof arg.value === 'string') return arg.value;
  if (arg.type === 'TemplateLiteral') {
    const quasis = (arg.quasis as AstNode[]).map((q) => String((q.value as { cooked?: string; raw: string }).cooked ?? (q.value as { raw: string }).raw));
    return quasis.join('${…}');
  }
  if (hasCallback && (arg.type === 'Identifier' || arg.type === 'MemberExpression')) {
    return arg.type === 'Identifier' ? `<${String(arg.name)}>` : '<expression>';
  }
  return null;
}

function isCallbackLike(node: unknown): boolean {
  return isNode(node) && ['FunctionExpression', 'ArrowFunctionExpression', 'Identifier', 'MemberExpression', 'CallExpression'].includes(node.type);
}

interface Recognized {
  kind: 'test' | 'suite';
  title: string;
  skipped: boolean;
  focused: boolean;
  todo: boolean;
  conditional: boolean;
  parameterized: boolean;
}

/**
 * @effect/vitest `layer(L)("name", (it) => …)` and `it.layer(L)("name", …)`:
 * a suite whose tests share a layer. Anonymous `layer(L)((it) => …)` blocks
 * add no title; their tests are found by the normal traversal.
 */
function recognizeLayerSuite(call: AstNode): Recognized | null {
  const callee = call.callee;
  if (!isNode(callee) || callee.type !== 'CallExpression' || !isNode(callee.callee)) return null;
  const inner = callee.callee;
  const isLayer = identName(inner) === 'layer'
    || (inner.type === 'MemberExpression' && memberProp(inner) === 'layer' && ['it', 'describe'].includes(identName(inner.object) ?? ''));
  if (!isLayer) return null;
  const args = call.arguments as unknown[];
  if (args.length < 2 || !isCallbackLike(args[1])) return null;
  const title = titleOf(args[0], true);
  if (title === null) return null;
  return { kind: 'suite', title, skipped: false, focused: false, todo: false, conditional: false, parameterized: false };
}

function recognizeDeclaration(call: AstNode): Recognized | null {
  const layer = recognizeLayerSuite(call);
  if (layer) return layer;
  const info = flattenCallee(call.callee);
  if (!info) return null;
  const isTest = TEST_BASES.has(info.base);
  const isSuite = SUITE_BASES.has(info.base);
  if (!isTest && !isSuite) return null;
  if (!info.modifiers.every((m) => MODIFIERS.has(m))) return null;
  // `it.each(table)` is the table call; the declaration is the outer call.
  if (info.modifiers.some((m) => TABLE_MODIFIERS.has(m)) && !info.tableApplied) return null;
  const args = call.arguments as unknown[];
  const hasCallback = args.length > 1 && isCallbackLike(args[1]);
  const title = titleOf(args[0], hasCallback);
  if (title === null) return null;
  const todo = info.modifiers.includes('todo') || (!hasCallback && isTest && args.length === 1);
  return {
    kind: isSuite || info.modifiers.includes('describe') ? 'suite' : 'test',
    title,
    skipped: SKIP_BASES.has(info.base) || info.modifiers.includes('skip') || info.modifiers.includes('fixme'),
    focused: FOCUS_BASES.has(info.base) || info.modifiers.includes('only'),
    todo,
    conditional: info.conditional,
    parameterized: info.tableApplied,
  };
}

/** Matcher name for `expect(x)[.not|.resolves|.rejects].matcher(...)`, else null. */
function expectMatcher(call: AstNode): string | null {
  if (!isNode(call.callee) || call.callee.type !== 'MemberExpression') return null;
  const matcher = memberProp(call.callee);
  if (!matcher) return null;
  let obj: unknown = call.callee.object;
  while (isNode(obj) && obj.type === 'MemberExpression' && ['not', 'resolves', 'rejects'].includes(memberProp(obj) ?? '')) {
    obj = obj.object;
  }
  if (!isNode(obj) || obj.type !== 'CallExpression') return null;
  const callee = obj.callee;
  if (identName(callee) === 'expect') return matcher;
  if (isNode(callee) && callee.type === 'MemberExpression' && identName(callee.object) === 'expect' && memberProp(callee) === 'soft') return matcher;
  return null;
}

// ─── Extraction ───────────────────────────────────────────────────────────────

/**
 * Local names bound to @effect/vitest assertions: `assert` imported from
 * `@effect/vitest` under any name, and every function imported from
 * `@effect/vitest/utils` (`strictEqual`, `assertTrue`, `assertSome`, …).
 */
function effectAssertionNames(ast: AstNode): { assertObjects: Set<string>; functions: Set<string> } {
  const assertObjects = new Set<string>();
  const functions = new Set<string>();
  for (const statement of (ast.body as unknown[] | undefined) ?? []) {
    if (!isNode(statement) || statement.type !== 'ImportDeclaration' || !isNode(statement.source)) continue;
    const source = statement.source.value;
    if (source !== '@effect/vitest' && source !== '@effect/vitest/utils') continue;
    for (const spec of (statement.specifiers as unknown[]) ?? []) {
      if (!isNode(spec) || spec.type !== 'ImportSpecifier') continue;
      const local = identName(spec.local);
      if (!local) continue;
      const imported = isNode(spec.imported) ? (identName(spec.imported) ?? String(spec.imported.value)) : '';
      if (source === '@effect/vitest/utils') functions.add(local);
      else if (imported === 'assert') assertObjects.add(local);
    }
  }
  return { assertObjects, functions };
}

const STRICT_UTIL = /equal|throws|instanceof|include|match|some|none|left|right|success|failure|exit/i;

function extractFacts(ast: AstNode, comments: CommentLike[]): JsFacts {
  const tests: TestDecl[] = [];
  const assertions = { total: 0, strict: 0, loose: 0 };
  const anyCasts: number[] = [];
  const effect = effectAssertionNames(ast);

  const visit = (node: AstNode, suitePath: string[], ancestorSkipped: boolean): void => {
    if (node.type === 'CallExpression') {
      const decl = recognizeDeclaration(node);
      if (decl) {
        const line = node.loc?.start.line ?? 0;
        const fullPath = [...suitePath, decl.title];
        const effectiveSkipped = decl.skipped || ancestorSkipped;
        tests.push({
          kind: decl.kind, title: decl.title, path: fullPath.join(' > '), line,
          skipped: decl.skipped, effectiveSkipped, focused: decl.focused, todo: decl.todo,
          conditional: decl.conditional, parameterized: decl.parameterized,
        });
        const nextPath = decl.kind === 'suite' ? fullPath : suitePath;
        for (const arg of node.arguments as unknown[]) if (isNode(arg)) visit(arg, nextPath, effectiveSkipped);
        return;
      }
      const matcher = expectMatcher(node);
      if (matcher) {
        assertions.total++;
        const argCount = (node.arguments as unknown[]).length;
        if (LOOSE_MATCHERS.has(matcher) || ((matcher === 'toThrow' || matcher === 'toThrowError') && argCount === 0)) assertions.loose++;
        else if (STRICT_MATCHERS.has(matcher) || matcher === 'toThrow' || matcher === 'toThrowError') assertions.strict++;
      } else if (isNode(node.callee)) {
        const callee = node.callee;
        const name = identName(callee);
        if (name === 'assert') { assertions.total++; assertions.loose++; }
        else if (name !== null && effect.functions.has(name)) {
          assertions.total++;
          if (STRICT_UTIL.test(name)) assertions.strict++; else assertions.loose++;
        } else if (callee.type === 'MemberExpression' && (identName(callee.object) === 'assert' || effect.assertObjects.has(identName(callee.object) ?? ''))) {
          assertions.total++;
          if (ASSERT_STRICT.has(memberProp(callee) ?? '')) assertions.strict++; else assertions.loose++;
        } else if (callee.type === 'MemberExpression' && identName(callee.object) === 'expect'
          && ['anything', 'any'].includes(memberProp(callee) ?? '')) {
          assertions.loose++;
        }
      }
    } else if ((node.type === 'TSAsExpression' || node.type === 'TSTypeAssertion')
      && isNode(node.typeAnnotation) && node.typeAnnotation.type === 'TSAnyKeyword') {
      anyCasts.push(node.loc?.start.line ?? 0);
    }
    for (const child of children(node)) visit(child, suitePath, ancestorSkipped);
  };
  visit(ast, [], false);

  return {
    eslintDirectives: [...parseEslintDirectives(comments), ...parseOxlintDirectives(comments)],
    tsDirectives: parseTsDirectives(comments),
    tests,
    assertions,
    anyCasts,
  };
}

export async function analyzeJs(code: string, repoPath: string, cwd: string, isolated = false): Promise<ParseOutcome> {
  const parsed = await parseSource(code, repoPath, cwd, isolated);
  if ('error' in parsed) return { ok: false, error: parsed.error };
  return { ok: true, facts: extractFacts(parsed.ast, parsed.comments) };
}

/** True for files that look like test files by name or location. */
export function isTestPath(repoPath: string): boolean {
  const p = repoPath.replace(/\\/g, '/');
  if (!JS_TS_EXTENSIONS.has(path.extname(p).toLowerCase())) return false;
  return /\.(test|spec|e2e|cy)\.[cm]?[jt]sx?$/i.test(p) || /(^|\/)(__tests__|tests?|e2e|cypress)\//i.test(p);
}

export function activeTests(facts: JsFacts): TestDecl[] {
  return facts.tests.filter((t) => t.kind === 'test' && !t.effectiveSkipped && !t.todo);
}
