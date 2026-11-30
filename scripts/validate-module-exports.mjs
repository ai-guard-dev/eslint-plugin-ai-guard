// Differential check of the module-exports engine (src/utils/module-exports)
// against Node's own loader, over every package installed in node_modules.
//
// For each package root, the engine's runtime export set is compared with the
// names Node actually provides (`Object.keys(await import(pkg))`). A name Node
// exports that the engine misses while claiming the set is complete would let
// no-unknown-export report a correct import: that is a failure. Incomplete sets
// are fine (the rule stays quiet) and are counted as coverage.
//
// Imports every installed package in child processes (they are this
// repository's own dependencies). With --types, compares the declaration
// analysis with the TypeScript compiler's view instead (no code runs).
// Usage: node scripts/validate-module-exports.mjs [--types] [--verbose]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const root = path.resolve(import.meta.dirname, '..');
const require = createRequire(import.meta.url);
const verbose = process.argv.includes('--verbose');

// Bundle the engine (TypeScript) into a temporary CommonJS file.
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-guard-exports-check-'));
const engine = path.join(work, 'engine.cjs');
require('esbuild').buildSync({
  entryPoints: [path.join(root, 'src/utils/module-exports/analyze.ts')],
  bundle: true, platform: 'node', format: 'cjs', outfile: engine, logLevel: 'silent',
  external: ['espree', '@typescript-eslint/*'],
  define: { 'import.meta.url': 'undefined' },
  nodePaths: [path.join(root, 'node_modules')],
});
const { getModuleExports, typeAugmentation } = require(engine);

const nm = path.join(root, 'node_modules');
const names = [];
for (const entry of fs.readdirSync(nm)) {
  if (entry.startsWith('.')) continue;
  if (entry.startsWith('@')) {
    for (const sub of fs.readdirSync(path.join(nm, entry))) names.push(`${entry}/${sub}`);
  } else names.push(entry);
}

if (process.argv.includes('--types')) {
  checkTypes();
  process.exit(process.exitCode ?? 0);
}

/** The TypeScript compiler's exports for each package, from one program that imports them all. */
function checkTypes() {
  const ts = require('typescript');
  const candidates = names.filter((n) => !n.startsWith('@types/'));
  const file = path.join(nm, `.ai-guard-types-probe-${process.pid}.ts`);
  fs.writeFileSync(file, candidates.map((n, i) => `import * as m${i} from ${JSON.stringify(n)};`).join('\n'));
  try {
    const program = ts.createProgram([file], {
      module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, target: ts.ScriptTarget.ESNext,
      noEmit: true, skipLibCheck: true, esModuleInterop: true, allowJs: false, types: [],
    });
    const checker = program.getTypeChecker();
    const source = program.getSourceFile(file);
    let complete = 0;
    let incomplete = 0;
    let noTypes = 0;
    const failures = [];
    const reasons = new Map();
    source.statements.forEach((statement, i) => {
      const name = candidates[i];
      const moduleSymbol = checker.getSymbolAtLocation(statement.moduleSpecifier);
      if (!moduleSymbol) { noTypes++; return; } // TypeScript found no declarations either
      const tsNames = checker.getExportsOfModule(moduleSymbol).map((s) => s.name).filter((n) => n !== 'default' && n !== 'export=' && n !== '__esModule');
      const info = getModuleExports(name, root, true);
      if (!info || !info.types) { noTypes++; return; }
      if (!info.types.complete) {
        incomplete++;
        const why = (info.types.reason ?? 'unknown').replace(/[A-Z]:\\[^ ]+|\/[^ ]+/g, '<file>').replace(/"[^"]*"/g, '"…"');
        reasons.set(why, (reasons.get(why) ?? 0) + 1);
        if (verbose) console.log(`incomplete  ${name}: ${info.types.reason}`);
        return;
      }
      const missing = tsNames.filter((n) => !info.types.names.has(n));
      // The rule checks module augmentations before reporting; so does this comparison.
      const augmented = missing.length > 0 ? typeAugmentation(info, name) : null;
      if (augmented) {
        incomplete++;
        reasons.set('augmented by another package or the project', (reasons.get('augmented by another package or the project') ?? 0) + 1);
        return;
      }
      complete++;
      if (missing.length > 0) failures.push({ name, missing });
    });
    const analyzed = complete + incomplete;
    console.log(`\nTypes: ${candidates.length} packages, ${analyzed} with declarations analyzed, ${noTypes} without declarations`);
    console.log(`Complete: ${complete}/${analyzed} (${Math.round((complete / Math.max(analyzed, 1)) * 100)}%)`);
    console.log('Incomplete, by reason:');
    for (const [why, count] of [...reasons].sort((a, b) => b[1] - a[1]).slice(0, 12)) console.log(`  ${String(count).padStart(4)}  ${why}`);
    if (failures.length > 0) {
      console.log(`\nFAIL: ${failures.length} package(s) where TypeScript sees exports the engine missed while claiming completeness:`);
      for (const f of failures) console.log(`  ${f.name}: ${f.missing.slice(0, 10).join(', ')}${f.missing.length > 10 ? ` (+${f.missing.length - 10})` : ''}`);
      process.exitCode = 1;
    } else {
      console.log("\nNo false-positive risk: every name TypeScript sees is in the engine's complete type sets.");
    }
  } finally {
    fs.rmSync(file, { force: true });
    fs.rmSync(work, { recursive: true, force: true });
  }
}

// Node's view, one child process per package so side effects and hangs stay contained.
// The probe lives in node_modules so ESM resolution starts where a project file's would.
const probe = path.join(nm, `.ai-guard-exports-probe-${process.pid}.mjs`);
fs.writeFileSync(probe, `
const spec = process.argv[2];
try {
  const ns = await import(spec);
  // cjs-module-lexer scans text without scopes, so bundled CommonJS files can list names
  // that a nested module assigned to its own local \`exports\`. Those bindings are undefined.
  const names = Object.keys(ns);
  process.stdout.write(JSON.stringify({ ok: true, names: names.filter((n) => ns[n] !== undefined), phantom: names.filter((n) => ns[n] === undefined) }));
} catch (e) {
  process.stdout.write(JSON.stringify({ ok: false, error: String(e && e.code || e).slice(0, 120) }));
}
process.exit(0);
`);

let phantomExcluded = 0;
let complete = 0;
let incomplete = 0;
let notLoadable = 0;
let typesOnly = 0;
const failures = [];
const reasons = new Map();

for (const name of names.sort()) {
  const info = getModuleExports(name, root, false);
  if (!info) continue;
  if (!info.runtime) { typesOnly++; continue; }
  const res = spawnSync(process.execPath, [probe, name], { cwd: root, encoding: 'utf8', timeout: 20000 });
  let node;
  try { node = JSON.parse(res.stdout); } catch { node = { ok: false, error: 'no output' }; }
  if (!node.ok) {
    notLoadable++;
    if (verbose) console.log(`not loadable ${name}: ${node.error}`);
    continue;
  }
  if (!info.runtime.complete) {
    incomplete++;
    const why = (info.runtime.reason ?? 'unknown').replace(/\(.*\)$/, '').replace(/ in .*$/, '').replace(/"[^"]*"/g, '"…"').replace(/[A-Z]:\\[^ ]+|\/[^ ]+/g, '<file>').trim();
    reasons.set(why, (reasons.get(why) ?? 0) + 1);
    if (verbose) console.log(`incomplete  ${name}: ${info.runtime.reason}`);
    continue;
  }
  complete++;
  // `__esModule` is the CJS interop marker Node's lexer lists as a name; no one imports it by name.
  const missing = node.names.filter((n) => n !== 'default' && n !== 'module.exports' && n !== '__esModule' && !info.runtime.names.has(n));
  phantomExcluded += (node.phantom ?? []).filter((n) => !info.runtime.names.has(n)).length;
  if (missing.length > 0) failures.push({ name, missing });
  else if (verbose) console.log(`ok          ${name} (${info.runtime.names.size} names)`);
}

fs.rmSync(work, { recursive: true, force: true });
fs.rmSync(probe, { force: true });

const analyzed = complete + incomplete;
console.log(`\nPackages: ${names.length} installed, ${analyzed} importable and analyzed, ${typesOnly} types-only, ${notLoadable} not importable by Node as a root import`);
console.log(`Complete (the rule can check imports): ${complete}/${analyzed} (${Math.round((complete / Math.max(analyzed, 1)) * 100)}%)`);
console.log(`Names Node's lexer lists with an undefined value that the engine excludes (bundled nested modules): ${phantomExcluded}`);
console.log('Incomplete, by reason:');
for (const [why, count] of [...reasons].sort((a, b) => b[1] - a[1]).slice(0, 12)) console.log(`  ${String(count).padStart(4)}  ${why}`);
if (failures.length > 0) {
  console.log(`\nFAIL: ${failures.length} package(s) where Node exports names the engine missed while claiming completeness:`);
  for (const f of failures) console.log(`  ${f.name}: ${f.missing.slice(0, 10).join(', ')}${f.missing.length > 10 ? ` (+${f.missing.length - 10})` : ''}`);
  process.exit(1);
}
console.log('\nNo false-positive risk: every name Node exports is in the engine\'s complete sets.');
