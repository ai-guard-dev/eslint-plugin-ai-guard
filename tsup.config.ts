import path from 'path';
import type { PluginBuild } from 'esbuild';
import { defineConfig } from 'tsup';

// Sourcemaps are not published: they were about 9 MB of the 14 MB package.
// Set AI_GUARD_SOURCEMAP=1 when building to get them locally
// (bash: `AI_GUARD_SOURCEMAP=1 npm run dev`).
const sourcemap = process.env.AI_GUARD_SOURCEMAP === '1';

// The executables (CLI, hook, MCP server) are minified for size, but keep their
// identifiers so stack traces in bug reports still name the functions.
const minifyExecutable = {
  minifyWhitespace: true,
  minifySyntax: true,
  minifyIdentifiers: false,
} as const;

// `@typescript-eslint/utils` is a runtime dependency (package.json
// "dependencies"), so it is always installed next to the package. Keeping it
// external stops each executable from carrying its own copy of it and of
// @typescript-eslint/scope-manager (about 0.5 MB per bundle).
const runtimeExternal = ['eslint', '@typescript-eslint/parser', '@typescript-eslint/utils', 'espree'];

/**
 * The agent hook starts a new process for every edit, so it must not open
 * ESLint's and typescript-eslint's ~500 files each time. Its engine bundles the
 * parts it needs (see cli/hook-bundle/).
 */
const hookBundle = {
  name: 'ai-guard-hook-bundle',
  setup(build: PluginBuild): void {
    build.onResolve({ filter: /^eslint$/ }, () => ({ path: path.resolve('cli/hook-bundle/eslint.ts') }));
    build.onResolve({ filter: /^typescript$/ }, () => ({ path: path.resolve('cli/hook-bundle/typescript.cjs') }));
    // typescript-eslint's utils subclass ESLint's internal classes, and its
    // project service needs the language server; no rule uses either.
    build.onResolve({ filter: /^(?:eslint\/use-at-your-own-risk|typescript\/lib\/tsserverlibrary)$/ }, () => ({ path: path.resolve('cli/hook-bundle/empty.cjs') }));
    // ESLint's ~290 core rules: AI Guard runs only its own.
    build.onLoad({ filter: /[\\/]eslint[\\/]lib[\\/]rules[\\/]index\.js$/ }, () => ({ contents: 'module.exports = new Map();', loader: 'js' }));
  },
};

/** hook.js stays tiny (it answers most calls itself) and loads the engine from a second file. */
const hookEntry = {
  name: 'ai-guard-hook-entry',
  setup(build: PluginBuild): void {
    build.onResolve({ filter: /commands\/claude-hook\.js$/ }, () => ({ path: './hook-engine.js', external: true }));
  },
};

export default defineConfig([
  // Plugin bundle — CJS + ESM dual output
  {
    entry: ['src/index.ts'],
    format: ['cjs', 'esm'],
    dts: true,
    clean: true,
    sourcemap,
    splitting: false,
    outDir: 'dist',
    target: 'node18',
    external: ['eslint', '@typescript-eslint/utils', 'espree'],
  },
  // CLI bundle — CJS only (required for shebang binary)
  {
    entry: { 'cli/index': 'cli/index.ts' },
    format: ['cjs'],
    dts: false,
    clean: false,
    sourcemap,
    ...minifyExecutable,
    splitting: false,
    outDir: 'dist',
    target: 'node18',
    external: runtimeExternal,
    tsconfig: 'tsconfig.cli.json',
    // CJS output has no import.meta; without the shim `import.meta.url` is
    // undefined and the CLI cannot locate its own bundled plugin when the
    // scanned project does not install eslint-plugin-ai-guard (npx usage).
    shims: true,
    banner: {
      js: '#!/usr/bin/env node',
    },
  },
  // Agent hook: a small entry point, and the engine it loads when there is work.
  {
    entry: { 'cli/hook': 'cli/hook-entry.ts' },
    format: ['cjs'],
    dts: false,
    clean: false,
    sourcemap,
    ...minifyExecutable,
    splitting: false,
    outDir: 'dist',
    target: 'node18',
    tsconfig: 'tsconfig.cli.json',
    esbuildPlugins: [hookEntry],
    esbuildOptions: (options) => { options.supported = { ...options.supported, 'dynamic-import': false }; },
    banner: { js: '#!/usr/bin/env node' },
  },
  {
    entry: { 'cli/hook-engine': 'cli/commands/claude-hook.ts' },
    format: ['cjs'],
    dts: false,
    clean: false,
    sourcemap,
    ...minifyExecutable,
    splitting: false,
    outDir: 'dist',
    target: 'node18',
    tsconfig: 'tsconfig.cli.json',
    shims: true,
    noExternal: [/.*/],
    define: { __AI_GUARD_HOOK_BUNDLE__: 'true' },
    esbuildPlugins: [hookBundle],
    // ESLint is CommonJS: its require('esquery') needs the CommonJS file, not the package's "module" one.
    esbuildOptions: (options) => { options.mainFields = ['main', 'module']; },
  },
  // MCP server bundle — CJS only (required for shebang binary)
  {
    entry: { 'mcp/server': 'src/mcp/server.ts' },
    format: ['cjs'],
    dts: false,
    clean: false,
    sourcemap,
    ...minifyExecutable,
    splitting: false,
    outDir: 'dist',
    target: 'node18',
    // eslint, the TS parser (peers) and @typescript-eslint/utils (a dependency)
    // stay external. The MCP SDK, zod and chalk are bundled (they are
    // devDependencies) so `npx` doesn't install ~90 extra packages.
    external: runtimeExternal,
    tsconfig: 'tsconfig.mcp.json',
    shims: true,
    banner: {
      js: '#!/usr/bin/env node',
    },
  },
]);
