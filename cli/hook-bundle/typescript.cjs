'use strict';
// Stands in for `typescript` inside dist/cli/hook-engine.js. TypeScript is one 9 MB
// file that projects already have, so it is loaded from there and not bundled:
// next to AI Guard, then where the parser finds it (pnpm), then from the project.
// With --isolated (the Claude Code plugin), nothing is loaded from the project.
// eslint-disable-next-line @typescript-eslint/no-require-imports -- a CommonJS file has no static import
const { createRequire } = require('node:module');
// eslint-disable-next-line @typescript-eslint/no-require-imports -- a CommonJS file has no static import
const path = require('node:path');

function load() {
  const attempts = [
    () => createRequire(__filename)('typescript'),
    () => createRequire(createRequire(__filename).resolve('@typescript-eslint/parser'))('typescript'),
  ];
  if (!process.argv.includes('--isolated')) {
    attempts.push(() => createRequire(path.join(process.cwd(), 'package.json'))('typescript'));
  }
  let failure;
  for (const attempt of attempts) {
    try {
      return attempt();
    } catch (error) {
      failure = failure || error;
    }
  }
  throw failure;
}

module.exports = load();
