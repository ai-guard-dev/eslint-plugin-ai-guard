/**
 * Normalized token streams for clone detection.
 *
 * Files are tokenized with real parsers (espree for JavaScript,
 * typescript-estree for TypeScript), not regexes, so strings, templates,
 * regexes and JSX are single tokens and comments disappear. Each token is then
 * normalized so that copies with renamed variables and changed literals still
 * match (type-2 clones):
 *
 *   identifiers -> "I"   strings -> "S"   numbers -> "N"   templates -> "T"
 *   regexes -> "R"       JSX text -> "X"   keywords, punctuators: as written
 *
 * Boilerplate that is legitimately repeated is dropped from the stream:
 * import and re-export statements, and TypeScript type declarations.
 */
import { getEspree as loadEspree, getTsEstree as loadTsEstree } from '../../../src/utils/module-exports/parse.js';

export interface TokenStream {
  /** Normalized tokens. */
  tokens: string[];
  /** Start line of each token (1-based). */
  lines: number[];
  /** End line of each token. */
  endLines: number[];
  /** Function-like spans, for labelling a clone as "function x". Token index ranges, end exclusive. */
  functions: Array<{ name: string; start: number; end: number }>;
}

interface RawToken {
  type: string;
  value: string;
  range: [number, number];
  loc: { start: { line: number }; end: { line: number } };
}

interface RawNode {
  type: string;
  range?: [number, number];
  [key: string]: unknown;
}

interface Parser {
  parse(code: string, options: Record<string, unknown>): RawNode & { tokens?: RawToken[] };
}

// The same loaders the export analysis uses (espree, and typescript-estree when TypeScript is installed).
const getEspree = (): Parser | null => loadEspree() as unknown as Parser | null;
const getTsEstree = (): Parser | null => loadTsEstree() as unknown as Parser | null;

function parse(code: string, file: string): (RawNode & { tokens?: RawToken[] }) | null {
  const isTs = /\.[cm]?tsx?$/i.test(file);
  const jsx = /\.(?:jsx|tsx|js|mjs|cjs)$/i.test(file);
  if (!isTs) {
    const parser = getEspree();
    if (parser) {
      for (const sourceType of ['module', 'commonjs']) {
        try {
          return parser.parse(code, { ecmaVersion: 'latest', sourceType, range: true, loc: true, tokens: true, ecmaFeatures: { jsx } });
        } catch {
          // try the next source type, then TypeScript's parser (Flow-free JSX edge cases)
        }
      }
    }
  }
  const ts = getTsEstree();
  if (!ts) return null;
  try {
    return ts.parse(code, { filePath: file, jsx: isTs ? /\.tsx$/i.test(file) : true, range: true, loc: true, tokens: true, comment: false });
  } catch {
    return null;
  }
}

/** Statements whose tokens are boilerplate, not logic. */
const DROPPED_STATEMENTS = new Set([
  'ImportDeclaration', 'ExportAllDeclaration', 'TSImportEqualsDeclaration', 'TSExportAssignment', 'TSNamespaceExportDeclaration',
  'TSInterfaceDeclaration', 'TSTypeAliasDeclaration', 'TSEnumDeclaration', 'TSModuleDeclaration', 'TSDeclareFunction',
]);

function isNode(value: unknown): value is RawNode {
  return !!value && typeof value === 'object' && typeof (value as { type?: unknown }).type === 'string';
}

/** Ranges to drop: boilerplate statements anywhere at module level (also inside `export`). */
function droppedRanges(ast: RawNode): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const statement of (ast.body as RawNode[]) ?? []) {
    let target = statement;
    if (statement.type === 'ExportNamedDeclaration') {
      const decl = statement.declaration as RawNode | null;
      if (!decl) {
        if (statement.range) out.push(statement.range); // export { a, b } [from '...']
        continue;
      }
      target = decl;
      if (DROPPED_STATEMENTS.has(decl.type) && statement.range) {
        out.push(statement.range);
        continue;
      }
    }
    if (DROPPED_STATEMENTS.has(target.type) && statement.range) out.push(statement.range);
  }
  return out;
}

const FUNCTION_TYPES = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);

/** Function-like nodes with their names: declarations, `const f = () => {}`, methods, object properties. */
function collectFunctions(ast: RawNode): Array<{ name: string; range: [number, number] }> {
  const out: Array<{ name: string; range: [number, number] }> = [];
  const keyName = (key: unknown): string | null => {
    if (!isNode(key)) return null;
    if (key.type === 'Identifier' || key.type === 'PrivateIdentifier') return String(key.name);
    if (key.type === 'Literal') return String(key.value);
    return null;
  };
  const walk = (node: RawNode, parent: RawNode | null): void => {
    if (FUNCTION_TYPES.has(node.type) && node.range && (node.body as RawNode | undefined)?.type === 'BlockStatement') {
      let name: string | null = isNode(node.id) ? String(node.id.name) : null;
      if (!name && parent) {
        if (parent.type === 'VariableDeclarator') name = keyName(parent.id);
        else if (parent.type === 'MethodDefinition' || parent.type === 'Property' || parent.type === 'PropertyDefinition') name = keyName(parent.key);
        else if (parent.type === 'AssignmentExpression') {
          const left = parent.left as RawNode;
          name = left.type === 'MemberExpression' ? keyName(left.property) : keyName(left);
        }
      }
      out.push({ name: name ?? 'anonymous function', range: node.range });
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === 'parent' || key === 'tokens' || key === 'comments' || key === 'loc' || key === 'range') continue;
      if (Array.isArray(value)) for (const child of value) { if (isNode(child)) walk(child, node); }
      else if (isNode(value)) walk(value, node);
    }
  };
  walk(ast, null);
  return out;
}

function normalize(token: RawToken): string {
  switch (token.type) {
    case 'Identifier':
    case 'JSXIdentifier':
    case 'PrivateIdentifier':
      return 'I';
    case 'String':
      return 'S';
    case 'Numeric':
      return 'N';
    case 'Template':
      return 'T';
    case 'RegularExpression':
      return 'R';
    case 'JSXText':
      return 'X';
    default:
      return token.value; // keywords, punctuators, true/false/null
  }
}

/** Tokenizes a file. Null when it cannot be parsed. */
export function tokenizeFile(code: string, file: string): TokenStream | null {
  const ast = parse(code, file);
  if (!ast || !Array.isArray(ast.tokens)) return null;
  const dropped = droppedRanges(ast).sort((a, b) => a[0] - b[0]);
  const stream: TokenStream = { tokens: [], lines: [], endLines: [], functions: [] };
  const offsets: number[] = []; // source offset of each kept token
  let d = 0;
  for (const token of ast.tokens) {
    while (d < dropped.length && dropped[d][1] <= token.range[0]) d++;
    if (d < dropped.length && token.range[0] >= dropped[d][0] && token.range[1] <= dropped[d][1]) continue;
    stream.tokens.push(normalize(token));
    stream.lines.push(token.loc.start.line);
    stream.endLines.push(token.loc.end.line);
    offsets.push(token.range[0]);
  }
  // Map function source ranges to token index ranges.
  for (const fn of collectFunctions(ast)) {
    const start = lowerBound(offsets, fn.range[0]);
    const end = lowerBound(offsets, fn.range[1]);
    if (end > start) stream.functions.push({ name: fn.name, start, end });
  }
  return stream;
}

function lowerBound(sorted: number[], value: number): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] < value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
