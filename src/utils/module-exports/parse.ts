/**
 * Parsers for package files. JavaScript uses espree (a dependency, the parser
 * ESLint ships with); declaration files use typescript-estree, loaded lazily
 * from @typescript-eslint/utils' own location so it resolves under pnpm too,
 * and only when the project has TypeScript installed.
 */
import { createRequire } from 'module';
import type { TSESTree } from '@typescript-eslint/utils';

/** ESTree as both parsers produce it; typescript-estree's types cover espree's output. */
export type Program = TSESTree.Program;
export type Node = TSESTree.Node;

export interface Espree {
  parse(code: string, options: Record<string, unknown>): Program;
  VisitorKeys: Record<string, readonly string[]>;
}

export interface TsEstree {
  parse(code: string, options: Record<string, unknown>): Program;
}

const localRequire = createRequire(typeof __filename === 'string' ? __filename : import.meta.url);

let espree: Espree | null | undefined;
/** espree, the parser ESLint ships with (a dependency); null if it cannot be loaded. */
export function getEspree(): Espree | null {
  if (espree === undefined) {
    try {
      espree = localRequire('espree') as Espree;
    } catch {
      espree = null;
    }
  }
  return espree;
}

let tsEstree: TsEstree | null | undefined;
/** typescript-estree from @typescript-eslint/utils' location (resolves under pnpm); null without TypeScript. */
export function getTsEstree(): TsEstree | null {
  if (tsEstree === undefined) {
    try {
      const fromUtils = createRequire(localRequire.resolve('@typescript-eslint/utils/package.json'));
      tsEstree = fromUtils('@typescript-eslint/typescript-estree') as TsEstree;
    } catch {
      tsEstree = null;
    }
  }
  return tsEstree;
}

export function visitorKeys(): Record<string, readonly string[]> {
  return getEspree()?.VisitorKeys ?? {};
}

/**
 * Parses JavaScript. `module` first (ESM syntax only parses there); `commonjs`
 * for scripts that use `return` at the top level or other sloppy-mode code.
 * Null when espree is unavailable or the file does not parse either way.
 */
export function parseJavaScript(code: string, preferModule: boolean): { ast: Program; module: boolean } | null {
  const parser = getEspree();
  if (!parser) return null;
  const attempt = (sourceType: 'module' | 'commonjs'): Program | null => {
    try {
      return parser.parse(code, { ecmaVersion: 'latest', sourceType, range: false, loc: false, comment: false, tokens: false });
    } catch {
      return null;
    }
  };
  const order: Array<'module' | 'commonjs'> = preferModule ? ['module', 'commonjs'] : ['commonjs', 'module'];
  for (const sourceType of order) {
    const ast = attempt(sourceType);
    if (ast) return { ast, module: sourceType === 'module' };
  }
  return null;
}

/** Parses a declaration file. Null when TypeScript is not installed or the file does not parse. */
export function parseDeclaration(code: string, filePath: string): Program | null {
  const parser = getTsEstree();
  if (!parser) return null;
  try {
    return parser.parse(code, { filePath, jsx: false, loc: false, range: false, comment: false, errorOnUnknownASTType: false });
  } catch {
    return null;
  }
}

/** True when the program contains ESM syntax (import/export declarations). */
export function hasModuleSyntax(ast: Program): boolean {
  return ast.body.some((s) =>
    s.type === 'ImportDeclaration' || s.type === 'ExportNamedDeclaration' || s.type === 'ExportDefaultDeclaration' || s.type === 'ExportAllDeclaration');
}
