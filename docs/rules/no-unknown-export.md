# no-unknown-export

**Category:** AI Patterns | **Severity:** `warn` (recommended), `error` (strict) | **Confidence:** medium

---

## What it does

Reads the installed package, offline, and flags:

1. **Named imports the package does not export**: `import { useQueryState } from 'react-router'`, `const { parseAsync } = require('some-lib')`, `export { navigate } from 'router-lib'`. When a close match exists it is suggested: ``Did you mean `useNavigate`?``
2. **Subpaths the package does not provide**: `import x from 'pkg/dist/internal'` when the package's `exports` map does not list it (Node and bundlers refuse it with `ERR_PACKAGE_PATH_NOT_EXPORTED`), or a subpath with no file in a package without `exports`.
3. **Default imports of ES modules without a default export**: `import zod from 'esm-only-pkg'`.
4. **Node built-ins**, in JavaScript files, against the exports of the Node version running the linter: `import { existSync } from 'node:fs'` suggests `existsSync`.

## Why it matters

Coding models invent plausible API names on real packages as readily as they invent packages. The import looks right, often passes review, and fails only when the line runs: a `SyntaxError` for ES modules, or `undefined` and a `TypeError` later for CommonJS. In JavaScript projects nothing else catches it before runtime; in TypeScript projects the rule reports it the moment an agent writes it, through the AI Guard hooks, before `tsc` runs.

## How it decides

The rule reports only when it has **proven the package's complete export list**. When anything about a package cannot be analyzed statically, it stays silent for that package.

- **Resolution** follows Node's `exports` algorithm (subpath keys, `*` patterns, `null` targets, nested conditions) and the `main` / `module` / `browser` fields. It takes the targets of every standard condition (`import`, `require`, `node`, `browser`, `default`, …) together, so a name counts as exported if any build exports it. Custom conditions such as a package's own `"source"` condition are ignored.
- **ES modules** are read from their export declarations, following `export * from` across files and packages.
- **CommonJS** is read the way Node's `cjs-module-lexer` reads it (`exports.x =`, `module.exports.x =`, `Object.defineProperty(exports, 'x')`, object literals, `require` re-exports, TypeScript's `__exportStar`), plus esbuild's and Babel's output and `module.exports = <local object, class or function>`. Uses of a shadowed `exports` (helper functions, UMD factories, modules bundled inside the file) are told apart from the module's own. Anything else (`module.exports = createApi()`, conditional exports, `exports` passed to other code, computed keys) makes the export list unknown.
- **TypeScript files** may also import type-only names. The rule reads the package's declarations (its `types` condition, `types` field, a `.d.ts` next to the runtime file, or `@types/*`) with TypeScript's own rules, including the implicit export of every top-level declaration in a `.d.ts` file and `export =` namespaces. A name counts if either the runtime or the declarations export it. Before reporting, it checks that no module augmentation (`declare module 'pkg'`) in the project or in an installed package that depends on `pkg` adds names. Declarations are only read when TypeScript is installed.

### Validation

`node scripts/validate-module-exports.mjs` compares the analysis with Node's own loader for every installed package: any name Node exports that the analysis misses while claiming completeness is a failure. `--types` compares the declaration analysis with the TypeScript compiler (`checker.getExportsOfModule`) the same way. On this repository's 408 installed packages, both report no misses; the export list is proven for 77% of packages at runtime and 89% for declarations. The rule stays quiet on the rest.

## ❌ Bad

```js
import { useQueryState } from 'react-router';          // not exported
import { readFileAsync } from 'node:fs';                // not a Node API
const { parseAsync } = require('some-lib');              // some-lib exports parse only
import { helper } from 'some-lib/dist/internal/helper';  // not in the exports map
import pkg from 'esm-only-pkg';                          // no default export
```

## ✅ Good

```js
import { useSearchParams } from 'react-router';
import { readFile } from 'node:fs/promises';
const { parse } = require('some-lib');
import { helper } from 'some-lib/helpers';               // a listed subpath
import * as pkg from 'esm-only-pkg';
```

## What it does not flag

- Packages that are not installed ([`no-undeclared-import`](no-undeclared-import.md) reports those), relative imports and URLs.
- Packages whose exports cannot be determined statically.
- Namespace imports (`import * as x`) and dynamic `import()`.
- Type-only imports of deep subpaths in TypeScript, which TypeScript resolves even where a runtime would not.
- Node built-ins in TypeScript files: `@types/node` declares type-only names the runtime object does not have.

## Configuration

```js
rules: {
  'ai-guard/no-unknown-export': ['warn', {
    // Package names, or package:export, never reported.
    allow: ['legacy-lib', 'router-lib:experimental_useThing'],
  }],
}
```

Built-in names are checked against the Node version that runs the linter. If CI lints with an older Node than the project targets, a newer built-in API can be reported; run the linter on the project's Node version, or allow the name.
