import path from 'path';
import { builtinModules, createRequire } from 'module';
import { ESLintUtils, AST_NODE_TYPES } from '@typescript-eslint/utils';
import type { TSESTree } from '@typescript-eslint/utils';
import { getModuleExports, typeAugmentation, type ModuleExports } from '../../utils/module-exports/analyze';
import { splitSpecifier } from '../../utils/module-exports/resolve';

const createRule = ESLintUtils.RuleCreator(
  (name) => `https://github.com/ai-guard-dev/eslint-plugin-ai-guard/blob/main/docs/rules/${name}.md`
);

// ─── Node built-ins ───────────────────────────────────────────────────────────

const BUILTINS = new Set(builtinModules.flatMap((m) => (m.startsWith('node:') ? [m] : [m, `node:${m}`])));
const builtinCache = new Map<string, Set<string> | null>();
const nodeRequire = createRequire(typeof __filename === 'string' ? __filename : import.meta.url);

/** What Node itself exports for a built-in module, from the Node running the linter. */
function builtinExports(specifier: string): Set<string> | null {
  if (builtinCache.has(specifier)) return builtinCache.get(specifier)!;
  let names: Set<string> | null = null;
  const emitWarning = process.emitWarning;
  try {
    process.emitWarning = (() => undefined) as typeof process.emitWarning; // experimental modules warn on load
    const mod: unknown = nodeRequire(specifier);
    names = mod && (typeof mod === 'object' || typeof mod === 'function') ? new Set(Object.keys(mod as object)) : null;
  } catch {
    names = null;
  } finally {
    process.emitWarning = emitWarning;
  }
  builtinCache.set(specifier, names);
  return names;
}

// ─── Suggestions ──────────────────────────────────────────────────────────────

/** Optimal string alignment distance, capped: enough to suggest `readFile` for `readfile` or `useNavigate` for `useNavigat`. */
function distance(a: string, b: string, cap: number): number {
  if (Math.abs(a.length - b.length) > cap) return cap + 1;
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    let rowMin = Infinity;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      rowMin = Math.min(rowMin, d[i][j]);
    }
    if (rowMin > cap) return cap + 1;
  }
  return d[a.length][b.length];
}

export function suggestExport(name: string, candidates: Iterable<string>): string | null {
  const lower = name.toLowerCase();
  const cap = name.length >= 6 ? 2 : 1;
  let best: { name: string; score: number } | null = null;
  for (const candidate of candidates) {
    if (candidate === name || candidate.startsWith('_') || candidate === 'default') continue;
    const score = candidate.toLowerCase() === lower ? 0 : distance(name, candidate, cap);
    if (score > cap) continue;
    if (!best || score < best.score || (score === best.score && candidate < best.name)) best = { name: candidate, score };
  }
  return best?.name ?? null;
}

// ─── Rule ─────────────────────────────────────────────────────────────────────

/** Files whose imports may name types: TypeScript, and anything not plain JavaScript (Vue/Svelte with lang="ts"). */
function mayImportTypes(filename: string): boolean {
  return !/\.(?:[cm]?js|jsx)$/i.test(filename);
}

export interface NoUnknownExportOptions {
  /** Package names, or `package:export`, never reported. */
  allow?: string[];
}

type MessageIds = 'unknownExport' | 'unknownSubpath' | 'noDefaultExport';

export const noUnknownExport = createRule<[NoUnknownExportOptions], MessageIds>({
  name: 'no-unknown-export',
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow importing names a package does not export, subpaths its `exports` map does not list, and default imports of ES modules without a default export. Coding models invent plausible API names on real packages (`import { useQueryState } from "react-router"`). The rule reads the installed package offline and reports only when it has proven the package\'s full export list.',
    },
    schema: [
      {
        type: 'object',
        properties: { allow: { type: 'array', items: { type: 'string' } } },
        additionalProperties: false,
      },
    ],
    messages: {
      unknownExport: '`{{name}}` is not exported by {{source}}{{version}}.{{suggestion}} Check the package\'s documentation for the API you need.',
      unknownSubpath: '"{{specifier}}" is not available: {{reason}} The import fails at runtime and in bundlers. Import from the package root or a subpath listed in its package.json `exports`.',
      noDefaultExport: '{{source}}{{version}} is an ES module without a default export, so this default import is undefined or fails. Import the names you need: `import { ... } from "{{specifier}}"`, or `import * as name from "{{specifier}}"`.',
    },
  },
  defaultOptions: [{ allow: [] }],
  create(context, [options]) {
    const filename = context.physicalFilename || context.filename;
    if (!filename || filename.startsWith('<') || /[\\/]node_modules[\\/]/.test(filename) || /\.d\.[cm]?ts$/.test(filename)) return {};
    const fileDir = path.dirname(path.resolve(filename));
    const typesToo = mayImportTypes(filename);
    const allow = new Set(options.allow ?? []);

    const lookups = new Map<string, ModuleExports | null>();
    const lookup = (specifier: string): ModuleExports | null => {
      if (!lookups.has(specifier)) lookups.set(specifier, getModuleExports(specifier, fileDir, true));
      return lookups.get(specifier)!;
    };
    const augmentations = new Map<string, string | null>();
    const augmented = (mod: ModuleExports, specifier: string): boolean => {
      if (!augmentations.has(specifier)) augmentations.set(specifier, typeAugmentation(mod, specifier));
      return augmentations.get(specifier) !== null;
    };

    const isAllowed = (pkg: string, name?: string): boolean => allow.has(pkg) || (name !== undefined && allow.has(`${pkg}:${name}`));
    const label = (mod: ModuleExports): { source: string; version: string } => ({
      source: `"${mod.pkg.name}${mod.subpath === '.' ? '' : mod.subpath.slice(1)}"`,
      version: mod.pkg.version ? ` (${mod.pkg.version})` : '',
    });

    /** Whether `name` is proven missing. `typeOnly`: `import type` / `import { type X }`. */
    function provenMissing(mod: ModuleExports, specifier: string, name: string, typeOnly: boolean, runtimeOnly: boolean): boolean {
      const { runtime, types } = mod;
      if (runtimeOnly) return !!runtime && runtime.complete && !runtime.names.has(name);
      if (typeOnly) {
        if (!typesToo || !types || !types.complete || types.names.has(name)) return false;
        return !augmented(mod, specifier);
      }
      if (runtime?.names.has(name) || (typesToo && types?.names.has(name))) return false;
      if (!typesToo) {
        // JavaScript: a name the package's own declarations export as a value is importable even
        // when the runtime entry does not show it (a bundler alias swaps the build, as VitePress
        // does for its client API). Type-only names still cannot be imported from JavaScript.
        if (types && types.names.has(name) && !types.typeOnly.has(name)) return false;
        if (types && !types.complete && !types.unparsed) return false;
        return !!runtime && runtime.complete;
      }
      if (!runtime && !types) return false;
      if ((runtime && !runtime.complete) || (types && !types.complete)) return false;
      return !(types && augmented(mod, specifier));
    }

    function reportName(node: TSESTree.Node, mod: ModuleExports, name: string): void {
      const typeValues = [...(mod.types?.names ?? [])].filter((n) => typesToo || !mod.types?.typeOnly.has(n));
      const candidates = new Set([...(mod.runtime?.names ?? []), ...typeValues]);
      const suggestion = suggestExport(name, candidates);
      context.report({
        node,
        messageId: 'unknownExport',
        data: { name, ...label(mod), suggestion: suggestion ? ` Did you mean \`${suggestion}\`?` : '' },
      });
    }

    function checkBuiltin(specifier: string, names: Array<[string, TSESTree.Node]>): void {
      if (typesToo) return; // @types/node declares type-only exports the runtime does not have
      const exported = builtinExports(specifier);
      if (!exported) return;
      for (const [name, node] of names) {
        if (name === 'default' || exported.has(name) || isAllowed(specifier, name)) continue;
        const suggestion = suggestExport(name, exported);
        context.report({
          node,
          messageId: 'unknownExport',
          data: { name, source: `"${specifier}"`, version: ` in Node ${process.versions.node}`, suggestion: suggestion ? ` Did you mean \`${suggestion}\`?` : '' },
        });
      }
    }

    /**
     * Checks one import or re-export. `names`: [imported name, node, type-only].
     * `defaultNode`: the default import, if any. `runtimeOnly`: require().
     */
    function check(
      sourceNode: TSESTree.Node, specifier: string, names: Array<[string, TSESTree.Node, boolean]>,
      defaultNode: TSESTree.Node | null, wholeTypeOnly: boolean, runtimeOnly: boolean,
    ): void {
      if (BUILTINS.has(specifier)) {
        if (!wholeTypeOnly) checkBuiltin(specifier, names.filter(([, , t]) => !t).map(([n, node]) => [n, node]));
        return;
      }
      const split = splitSpecifier(specifier);
      if (!split || isAllowed(split.name)) return;
      const mod = lookup(specifier);
      if (!mod) return; // not installed: no-undeclared-import reports it

      if (mod.exported === false) {
        // Type-only deep imports resolve through TypeScript even when a runtime would refuse them.
        if (wholeTypeOnly || (names.length > 0 && names.every(([, , t]) => t))) return;
        const hasMap = mod.pkg.json.exports !== undefined;
        context.report({
          node: sourceNode,
          messageId: 'unknownSubpath',
          data: {
            specifier,
            reason: hasMap
              ? `the "exports" map of ${mod.pkg.name}${mod.pkg.version ? ` (${mod.pkg.version})` : ''} does not list "${mod.subpath}".`
              : `${mod.pkg.name}${mod.pkg.version ? ` (${mod.pkg.version})` : ''} has no file for "${mod.subpath}".`,
          },
        });
        return;
      }

      for (const [name, node, typeOnly] of names) {
        if (name === 'default' || isAllowed(mod.pkg.name, name)) continue;
        if (provenMissing(mod, specifier, name, wholeTypeOnly || typeOnly, runtimeOnly)) reportName(node, mod, name);
      }

      if (defaultNode && !wholeTypeOnly) {
        const { runtime, types } = mod;
        const esmWithoutDefault = !!runtime && runtime.complete && runtime.esm && !runtime.cjs && !runtime.hasDefault;
        const typesAgree = !typesToo || !types || (types.complete && !types.hasDefault && !augmented(mod, specifier));
        if (esmWithoutDefault && typesAgree && !isAllowed(mod.pkg.name, 'default')) {
          context.report({ node: defaultNode, messageId: 'noDefaultExport', data: { ...label(mod), specifier } });
        }
      }
    }

    const importedName = (n: TSESTree.Identifier | TSESTree.StringLiteral): string => (n.type === AST_NODE_TYPES.Identifier ? n.name : n.value);

    return {
      ImportDeclaration(node): void {
        const specifier = node.source.value;
        const wholeTypeOnly = node.importKind === 'type';
        const names: Array<[string, TSESTree.Node, boolean]> = [];
        let defaultNode: TSESTree.Node | null = null;
        for (const spec of node.specifiers) {
          if (spec.type === AST_NODE_TYPES.ImportSpecifier) {
            const name = importedName(spec.imported);
            if (name === 'default') defaultNode = spec;
            else names.push([name, spec, spec.importKind === 'type']);
          } else if (spec.type === AST_NODE_TYPES.ImportDefaultSpecifier) {
            defaultNode = spec;
          }
        }
        if (names.length === 0 && !defaultNode && node.specifiers.length > 0) return; // namespace import only
        if (node.specifiers.length === 0) {
          // Side-effect import: only the subpath can be wrong.
          if (BUILTINS.has(specifier)) return;
          const split = splitSpecifier(specifier);
          if (!split || isAllowed(split.name)) return;
          const mod = lookup(specifier);
          if (mod?.exported === false && mod.pkg.json.exports !== undefined) {
            context.report({ node: node.source, messageId: 'unknownSubpath', data: { specifier, reason: `the "exports" map of ${mod.pkg.name}${mod.pkg.version ? ` (${mod.pkg.version})` : ''} does not list "${mod.subpath}".` } });
          }
          return;
        }
        check(node.source, specifier, names, defaultNode, wholeTypeOnly, false);
      },

      // export { a, b as c } from 'pkg'
      ExportNamedDeclaration(node): void {
        if (!node.source) return;
        const names: Array<[string, TSESTree.Node, boolean]> = [];
        for (const spec of node.specifiers) {
          if (spec.type !== AST_NODE_TYPES.ExportSpecifier) continue;
          const local = spec.local.type === AST_NODE_TYPES.Identifier ? spec.local.name : String(spec.local.value);
          names.push([local, spec, spec.exportKind === 'type']);
        }
        check(node.source, node.source.value, names, null, node.exportKind === 'type', false);
      },

      // const { a, b } = require('pkg')
      VariableDeclarator(node): void {
        const init = node.init;
        if (
          node.id.type !== AST_NODE_TYPES.ObjectPattern || !init || init.type !== AST_NODE_TYPES.CallExpression ||
          init.callee.type !== AST_NODE_TYPES.Identifier || init.callee.name !== 'require' || init.arguments.length !== 1
        ) return;
        const arg = init.arguments[0];
        if (arg.type !== AST_NODE_TYPES.Literal || typeof arg.value !== 'string') return;
        const names: Array<[string, TSESTree.Node, boolean]> = [];
        for (const property of node.id.properties) {
          if (property.type !== AST_NODE_TYPES.Property || property.computed) continue;
          const key = property.key.type === AST_NODE_TYPES.Identifier ? property.key.name : property.key.type === AST_NODE_TYPES.Literal ? String(property.key.value) : null;
          if (key) names.push([key, property, false]);
        }
        check(arg, arg.value, names, null, false, true);
      },
    };
  },
});

export default noUnknownExport;
