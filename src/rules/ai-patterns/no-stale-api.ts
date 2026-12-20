import fs from 'fs';
import path from 'path';
import { ESLintUtils, AST_NODE_TYPES } from '@typescript-eslint/utils';
import type { TSESTree } from '@typescript-eslint/utils';
import { STALE_API_CATALOG, type StaleApiEntry } from './stale-api-catalog';

const createRule = ESLintUtils.RuleCreator(
  (name) => `https://github.com/ai-guard-dev/eslint-plugin-ai-guard/blob/main/docs/rules/${name}.md`
);

// ─── Installed version lookup (offline) ───────────────────────────────────────

interface VersionInfo {
  version: string;
  major: number;
}

const CACHE_TTL_MS = 10_000;
const versionCache = new Map<string, { at: number; value: VersionInfo | null }>();

export function clearStaleApiCache(): void {
  versionCache.clear();
}

function readJson(file: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function majorOf(version: string): number | null {
  const match = /^\s*v?(\d+)\.\d+/.exec(version);
  return match ? Number(match[1]) : null;
}

/** The lowest major a declared range allows: `^19.0.0` -> 19, `>=4.2` -> 4. Tags, URLs and workspaces -> null. */
function declaredMajor(range: string): number | null {
  if (/^(?:workspace|file|link|portal|git|github|https?|npm):|[/*x]|latest|next|\|\|/i.test(range.trim())) return null;
  const match = /^\s*(?:[\^~]|>=?|=)?\s*v?(\d+)(?:\.\d+)?/.exec(range);
  return match ? Number(match[1]) : null;
}

const DEPENDENCY_FIELDS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'];

/** The range a package.json declares for `pkg`, if any. */
function declaredRange(manifest: Record<string, unknown>, pkg: string): string | undefined {
  return DEPENDENCY_FIELDS
    .map((field) => manifest[field])
    .map((deps) => (deps && typeof deps === 'object' ? (deps as Record<string, unknown>)[pkg] : undefined))
    .find((r): r is string => typeof r === 'string');
}

/**
 * The version of `pkg` the file would load, but only when the project depends
 * on it directly: a package.json from the file up to the filesystem root must
 * declare it (the workspace package or the monorepo root). A copy installed only
 * as another package's dependency (express pulled in by an SDK) says nothing
 * about the APIs this code uses. Then: the nearest installed copy walking up,
 * else the declared range. Null when unknown, and the rule then stays quiet.
 */
function resolveVersion(pkg: string, fileDir: string): VersionInfo | null {
  const key = `${pkg}\0${fileDir}`;
  const cached = versionCache.get(key);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.value;

  let value: VersionInfo | null = null;
  const dirs: string[] = [];
  for (let dir = fileDir; ; dir = path.dirname(dir)) {
    dirs.push(dir);
    if (path.dirname(dir) === dir) break;
  }
  let declared: string | undefined;
  for (const dir of dirs) {
    const manifest = readJson(path.join(dir, 'package.json'));
    declared = manifest ? declaredRange(manifest, pkg) : undefined;
    if (declared !== undefined) break;
  }
  if (declared === undefined) {
    versionCache.set(key, { at: Date.now(), value: null });
    return null;
  }
  for (const dir of dirs) {
    const installed = readJson(path.join(dir, 'node_modules', pkg, 'package.json'));
    const version = typeof installed?.version === 'string' ? installed.version : null;
    const major = version ? majorOf(version) : null;
    if (version && major !== null) {
      value = { version, major };
      break;
    }
  }
  if (!value) {
    const major = declaredMajor(declared);
    if (major !== null) value = { version: declared, major };
  }
  versionCache.set(key, { at: Date.now(), value });
  return value;
}

// ─── AST helpers ──────────────────────────────────────────────────────────────

/** `a.b.c(...)` -> ['a', 'b', 'c']; null when any link is computed or not a plain name. */
function calleeChain(callee: TSESTree.Expression): string[] | null {
  const parts: string[] = [];
  let current: TSESTree.Node = callee;
  while (current.type === AST_NODE_TYPES.MemberExpression) {
    if (current.computed || current.property.type !== AST_NODE_TYPES.Identifier) return null;
    parts.unshift(current.property.name);
    current = current.object;
  }
  if (current.type === AST_NODE_TYPES.Identifier) parts.unshift(current.name);
  else if (current.type === AST_NODE_TYPES.ThisExpression) parts.unshift('this');
  else return parts.length > 0 ? ['', ...parts] : null;
  return parts;
}

function importedName(spec: TSESTree.ImportSpecifier): string {
  return spec.imported.type === AST_NODE_TYPES.Identifier ? spec.imported.name : String(spec.imported.value);
}

type MessageIds = 'staleApi';

export const noStaleApi = createRule<[], MessageIds>({
  name: 'no-stale-api',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow APIs that the installed version of a package has removed, such as `ReactDOM.render` with React 19, `useHistory` with React Router 6, or the openai v3 client with openai v4. Coding models learn from years of code written for older major versions and keep writing it. The rule reads the installed version offline and reports only APIs that version no longer has.',
    },
    schema: [],
    messages: {
      staleApi:
        '`{{name}}` {{change}}, and this project uses {{package}} {{version}}. {{replacement}}',
    },
  },
  defaultOptions: [],
  create(context) {
    const filename = context.physicalFilename || context.filename;
    if (!filename || filename.startsWith('<') || /[\\/]node_modules[\\/]/.test(filename)) return {};
    const fileDir = path.dirname(path.resolve(filename));
    const posixPath = filename.replace(/\\/g, '/');

    const applicable = new Map<StaleApiEntry, VersionInfo | null>();
    function versionFor(entry: StaleApiEntry): VersionInfo | null {
      if (!applicable.has(entry)) {
        const fileOk = !entry.files || entry.files.test(posixPath);
        const info = fileOk ? resolveVersion(entry.package, fileDir) : null;
        applicable.set(entry, info && info.major >= entry.since ? info : null);
      }
      return applicable.get(entry) ?? null;
    }

    function report(node: TSESTree.Node, name: string, entry: StaleApiEntry, info: VersionInfo): void {
      context.report({
        node,
        messageId: 'staleApi',
        data: { name, change: entry.change, package: entry.package, version: info.version, replacement: entry.replacement },
      });
    }

    /** Default and namespace imports of a catalogued source: local name -> source. */
    const namespaces = new Map<string, string>();

    function checkImportedName(source: string, name: string, node: TSESTree.Node): void {
      for (const entry of STALE_API_CATALOG) {
        if (entry.match.kind !== 'import' || entry.match.source !== source || !entry.match.names.includes(name)) continue;
        const info = versionFor(entry);
        if (info) report(node, name, entry, info);
      }
    }

    const catalogued = new Set(STALE_API_CATALOG.flatMap((e) => (e.match.kind === 'import' ? [e.match.source] : [])));

    /** Entries for a removed entry point (`names: ['*']`): any import of it is reported once, at the source string. */
    function checkWholeModule(source: string, node: TSESTree.Node): void {
      for (const entry of STALE_API_CATALOG) {
        if (entry.match.kind !== 'import' || entry.match.source !== source || !entry.match.names.includes('*')) continue;
        const info = versionFor(entry);
        if (info) report(node, source, entry, info);
      }
    }

    return {
      ImportDeclaration(node): void {
        const source = node.source.value;
        if (!catalogued.has(source) || node.importKind === 'type') return;
        checkWholeModule(source, node.source);
        for (const spec of node.specifiers) {
          if (spec.type === AST_NODE_TYPES.ImportSpecifier) {
            if (spec.importKind !== 'type') checkImportedName(source, importedName(spec), spec);
          } else {
            namespaces.set(spec.local.name, source);
          }
        }
      },

      // const { render } = require('react-dom');  const ReactDOM = require('react-dom');
      VariableDeclarator(node): void {
        const init = node.init;
        if (
          !init || init.type !== AST_NODE_TYPES.CallExpression || init.callee.type !== AST_NODE_TYPES.Identifier ||
          init.callee.name !== 'require' || init.arguments.length !== 1
        ) return;
        const arg = init.arguments[0];
        if (arg.type !== AST_NODE_TYPES.Literal || typeof arg.value !== 'string' || !catalogued.has(arg.value)) return;
        checkWholeModule(arg.value, arg);
        if (node.id.type === AST_NODE_TYPES.Identifier) {
          namespaces.set(node.id.name, arg.value);
          return;
        }
        if (node.id.type !== AST_NODE_TYPES.ObjectPattern) return;
        for (const property of node.id.properties) {
          if (property.type === AST_NODE_TYPES.Property && !property.computed && property.key.type === AST_NODE_TYPES.Identifier) {
            checkImportedName(arg.value, property.key.name, property);
          }
        }
      },

      // ReactDOM.render(...) after `import ReactDOM from 'react-dom'`
      MemberExpression(node): void {
        if (node.computed || node.object.type !== AST_NODE_TYPES.Identifier || node.property.type !== AST_NODE_TYPES.Identifier) return;
        const source = namespaces.get(node.object.name);
        if (source) checkImportedName(source, node.property.name, node);
      },

      CallExpression(node): void {
        if (node.callee.type !== AST_NODE_TYPES.MemberExpression) return;
        const chain = calleeChain(node.callee);
        if (!chain) return;
        for (const entry of STALE_API_CATALOG) {
          if (entry.match.kind !== 'call') continue;
          const want = entry.match.chain;
          if (chain.length <= want.length) continue;
          const tail = chain.slice(chain.length - want.length);
          if (!tail.every((part, i) => part === want[i])) continue;
          const receiver = chain[chain.length - want.length - 1];
          // `req.param()` itself, not `c.req.param()` (Hono's context) or `this.app.del()`.
          if (entry.match.receiver && (chain.length !== want.length + 1 || !entry.match.receiver.test(receiver))) continue;
          const info = versionFor(entry);
          if (info) report(node.callee, want.join('.'), entry, info);
        }
      },

      ExportNamedDeclaration(node): void {
        const names: Array<[string, TSESTree.Node]> = [];
        const decl = node.declaration;
        if (decl?.type === AST_NODE_TYPES.FunctionDeclaration && decl.id) names.push([decl.id.name, decl.id]);
        if (decl?.type === AST_NODE_TYPES.VariableDeclaration) {
          for (const d of decl.declarations) if (d.id.type === AST_NODE_TYPES.Identifier) names.push([d.id.name, d.id]);
        }
        for (const spec of node.specifiers) {
          if (spec.type === AST_NODE_TYPES.ExportSpecifier && spec.exported.type === AST_NODE_TYPES.Identifier) {
            names.push([spec.exported.name, spec.exported]);
          }
        }
        for (const [name, at] of names) {
          for (const entry of STALE_API_CATALOG) {
            if (entry.match.kind !== 'export' || !entry.match.names.includes(name)) continue;
            const info = versionFor(entry);
            if (info) report(at, name, entry, info);
          }
        }
      },
    };
  },
});

export default noStaleApi;
