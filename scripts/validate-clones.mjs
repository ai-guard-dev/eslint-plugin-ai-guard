// Recall and false-positive check for the duplicate-code detector (cli/utils/clones).
//
// Builds a temporary Git repository whose committed state is this repository's
// src/ and cli/ code, then adds, as an uncommitted change:
//   - copies of real functions, in four variants: exact, renamed identifiers,
//     reformatted with comments, and changed literals. Each must be reported,
//     pointing at the original. (recall)
//   - copies interrupted by a statement every few lines, which leave no run of
//     50 identical tokens. None may be reported. (threshold)
//   - real functions from an unrelated code base (espree's own source). None
//     may be reported. (false positives)
//
// Usage: node scripts/validate-clones.mjs [--samples 40] [--verbose]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const root = path.resolve(import.meta.dirname, '..');
const require = createRequire(import.meta.url);
const verbose = process.argv.includes('--verbose');
const samplesArg = process.argv.indexOf('--samples');
const SAMPLES = samplesArg !== -1 ? Number(process.argv[samplesArg + 1]) : 40;

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-guard-clones-check-'));
// The bundle loads espree and typescript-estree relative to its own path, so
// it must live inside this project; in the temp folder no parser resolved and
// every file was skipped (0 files indexed).
const bundleDir = path.join(root, 'node_modules', '.cache', 'ai-guard-clones-check');
fs.mkdirSync(bundleDir, { recursive: true });
const bundle = path.join(bundleDir, 'clones.cjs');
require('esbuild').buildSync({
  entryPoints: [path.join(root, 'cli/utils/clones/run.ts')],
  bundle: true, platform: 'node', format: 'cjs', outfile: bundle, logLevel: 'silent',
  external: ['espree', '@typescript-eslint/*', 'eslint'], define: { 'import.meta.url': 'undefined' },
  nodePaths: [path.join(root, 'node_modules')],
});
const { findDuplicates } = require(bundle);
const espree = require('espree');
const ts = require('@typescript-eslint/typescript-estree');

const git = (args, cwd) => execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });

// ── The base repository ──────────────────────────────────────────────────────
const repo = path.join(work, 'repo');
for (const dir of ['src', 'cli']) fs.cpSync(path.join(root, dir), path.join(repo, dir), { recursive: true });
git(['init', '-q'], repo);
git(['-c', 'user.email=check@example.com', '-c', 'user.name=check', 'add', '-A'], repo);
git(['-c', 'user.email=check@example.com', '-c', 'user.name=check', 'commit', '-q', '-m', 'base', '--no-verify'], repo);

// ── Sample real functions (60+ tokens, 8+ lines) from the base ───────────────
function walkFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walkFiles(p) : /\.ts$/.test(e.name) && !/\.d\.ts$/.test(e.name) ? [p] : [];
  });
}
const candidates = [];
for (const file of walkFiles(repo).sort()) {
  const code = fs.readFileSync(file, 'utf8');
  let ast;
  try { ast = ts.parse(code, { range: true, loc: true, tokens: true }); } catch { continue; }
  for (const node of ast.body) {
    const fn = node.type === 'ExportNamedDeclaration' ? node.declaration : node;
    if (fn?.type !== 'FunctionDeclaration' || !fn.body) continue;
    const tokens = ast.tokens.filter((t) => t.range[0] >= fn.range[0] && t.range[1] <= fn.range[1]);
    if (tokens.length < 80 || fn.loc.end.line - fn.loc.start.line < 10) continue;
    candidates.push({ file: path.relative(repo, file).replace(/\\/g, '/'), name: fn.id.name, text: code.slice(fn.range[0], fn.range[1]), start: fn.range[0], tokens });
  }
}
// Spread the sample over the code base, deterministically.
const step = Math.max(1, Math.floor(candidates.length / SAMPLES));
const sample = candidates.filter((_, i) => i % step === 0).slice(0, SAMPLES);

// ── Variants ─────────────────────────────────────────────────────────────────
/** Applies replacements to token ranges (relative to the function text), from the end. */
function rewrite(c, pick) {
  let text = c.text;
  for (const t of [...c.tokens].reverse()) {
    const replacement = pick(t);
    if (replacement === undefined) continue;
    const s = t.range[0] - c.start;
    const e = t.range[1] - c.start;
    text = text.slice(0, s) + replacement + text.slice(e);
  }
  return text;
}
// TypeScript tokenizes contextual keywords as identifiers; renaming those would break the syntax.
const CONTEXTUAL = new Set(['of', 'as', 'async', 'await', 'get', 'set', 'from', 'type', 'keyof', 'readonly', 'declare', 'is', 'infer',
  'satisfies', 'static', 'abstract', 'implements', 'interface', 'namespace', 'module', 'unique', 'never', 'any', 'unknown', 'string',
  'number', 'boolean', 'symbol', 'bigint', 'object', 'undefined', 'asserts', 'accessor', 'override', 'out', 'constructor']);
const variants = {
  exact: (c) => c.text,
  renamed: (c) => rewrite(c, (t) => (t.type === 'Identifier' && !CONTEXTUAL.has(t.value) ? `${t.value}Copy` : undefined)),
  reformatted: (c) => c.text.replace(/\n(?=[^\n]*[;{}])/g, '\n\n    // reviewed\n'),
  literals: (c) => rewrite(c, (t) => (t.type === 'String' ? `'changed value'` : t.type === 'Numeric' ? '42' : undefined)),
};
/** A copy with `void 0;` after every third statement line: no 50-token run survives. */
function interrupted(c) {
  let n = 0;
  return c.text.split('\n').map((line) => (/;\s*$/.test(line) && ++n % 3 === 0 ? `${line} void 0;` : line)).join('\n');
}

// Rename the copied function so the new file declares distinct names.
const declare = (text, name, suffix) => text.replace(new RegExp(`function\\s+${name}\\b`), `function ${name}${suffix}`);

const added = [];
const expected = []; // { file, startLine, endLine, variant, original }
for (const [variant, make] of Object.entries(variants)) {
  const lines = [];
  for (const c of sample) {
    const text = declare(make(c), c.name, `_${variant}`);
    const startLine = lines.length + 1;
    lines.push(...text.split('\n'), '');
    expected.push({ file: `src/added/${variant}.ts`, startLine, endLine: startLine + text.split('\n').length - 1, variant, original: c });
  }
  added.push([`src/added/${variant}.ts`, lines.join('\n')]);
}
added.push(['src/added/interrupted.ts', sample.map((c) => declare(interrupted(c), c.name, '_interrupted')).join('\n\n')]);

// Unrelated real code: top-level functions from espree's source.
const espreeSource = fs.readFileSync(require.resolve('espree').replace(/dist[\\/].*$/, 'dist/espree.cjs'), 'utf8');
const espreeAst = espree.parse(espreeSource, { ecmaVersion: 'latest', sourceType: 'script', range: true });
const unrelated = espreeAst.body.filter((n) => n.type === 'FunctionDeclaration' && n.range[1] - n.range[0] > 300).slice(0, 30)
  .map((n) => espreeSource.slice(n.range[0], n.range[1]));
added.push(['src/added/unrelated.js', unrelated.join('\n\n')]);

for (const [file, content] of added) {
  fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
  fs.writeFileSync(path.join(repo, file), content);
}

// ── Run and score ────────────────────────────────────────────────────────────
const report = findDuplicates({ cwd: repo, noCache: true });
if (!report.success) {
  console.error('detector failed:', report.error);
  process.exit(2);
}
const inAdded = (f, file) => f.location.file === file;
const overlaps = (f, e) => f.location.file === e.file && f.location.startLine <= e.endLine && e.startLine <= f.location.endLine;
const pointsAt = (f, e) => [f.match, ...f.otherMatches].some((m) => m.file === e.original.file);

const recall = {};
for (const e of expected) {
  recall[e.variant] ??= { found: 0, total: 0, misses: [] };
  recall[e.variant].total++;
  const hit = report.findings.some((f) => overlaps(f, e) && pointsAt(f, e));
  if (hit) recall[e.variant].found++;
  else recall[e.variant].misses.push(`${e.original.file}#${e.original.name}`);
}
const interruptedHits = report.findings.filter((f) => inAdded(f, 'src/added/interrupted.ts'));
const unrelatedHits = report.findings.filter((f) => inAdded(f, 'src/added/unrelated.js'));

console.log(`Base: ${report.filesIndexed} files indexed; ${sample.length} sampled functions (80+ tokens, 10+ lines); ${report.durationMs} ms`);
let failed = false;
for (const [variant, r] of Object.entries(recall)) {
  console.log(`  recall ${variant.padEnd(12)} ${r.found}/${r.total}`);
  if (r.found < r.total) {
    failed = true;
    for (const m of r.misses.slice(0, 5)) console.log(`      missed ${m}`);
  }
}
console.log(`  interrupted copies reported (must be 0): ${interruptedHits.length}`);
console.log(`  unrelated functions reported (must be 0): ${unrelatedHits.length} of ${unrelated.length}`);
for (const f of [...interruptedHits, ...unrelatedHits].slice(0, 5)) console.log(`      ${f.location.file}:${f.location.startLine}-${f.location.endLine} -> ${f.match.file}:${f.match.startLine} (${f.tokens} tokens)`);
if (verbose) for (const f of report.findings) console.log(`  ${f.location.file}:${f.location.startLine}-${f.location.endLine} -> ${f.match.file}:${f.match.startLine}-${f.match.endLine}`);

if (process.argv.includes('--keep')) console.log(`kept: ${repo}`);
else fs.rmSync(work, { recursive: true, force: true });
if (failed || interruptedHits.length > 0 || unrelatedHits.length > 0) process.exit(1);
console.log('\nAll copies found; no interrupted copy or unrelated function reported.');
