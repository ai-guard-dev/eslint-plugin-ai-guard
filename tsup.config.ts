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
    entry: { 'cli/index': 'cli/index.ts', 'cli/hook': 'cli/hook-entry.ts' },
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
