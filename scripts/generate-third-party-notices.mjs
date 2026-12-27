// Generates THIRD-PARTY-NOTICES.md for the npm packages that tsup bundles into dist/.
// The package list comes from the bundles' own source maps, so it matches what is shipped.
// Published builds have no source maps, so this script runs its own build with them
// (AI_GUARD_SOURCEMAP=1). Run `npm run build` afterwards so dist/ has no .map files.
// Usage: node scripts/generate-third-party-notices.mjs && npm run build
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = path.resolve(import.meta.dirname, '..');

const tsup = path.join(root, 'node_modules', 'tsup', 'dist', 'cli-default.js');
const build = spawnSync(process.execPath, [tsup], {
  cwd: root,
  stdio: ['ignore', 'ignore', 'inherit'],
  env: { ...process.env, AI_GUARD_SOURCEMAP: '1' },
});
if (build.status !== 0) throw new Error(`Build with source maps failed (exit ${build.status})`);
const bundles = ['dist/cli/index.js.map', 'dist/cli/hook-engine.js.map', 'dist/mcp/server.js.map', 'dist/index.js.map'];

/** Resolve the package directory that a source-map path lives in (handles nested node_modules). */
function packageDirOf(source) {
  const marker = 'node_modules/';
  const at = source.lastIndexOf(marker);
  if (at === -1) return null;
  const rest = source.slice(at + marker.length).split('/');
  const name = rest[0].startsWith('@') ? rest.slice(0, 2).join('/') : rest[0];
  return source.slice(0, at + marker.length) + name;
}

/** uri-js ships punycode already bundled, so its map names a nested copy that npm installs higher up. */
function installedDir(dir) {
  const name = dir.replaceAll('\\', '/').split('node_modules/').pop();
  for (let at = dir; ; at = path.dirname(at)) {
    const candidate = at === dir ? dir : path.join(at, 'node_modules', name);
    if (fs.existsSync(path.join(candidate, 'package.json'))) return candidate;
    if (at === path.dirname(at)) throw new Error(`${name} is bundled but not installed (looked from ${dir})`);
  }
}

const dirs = new Set();
for (const rel of bundles) {
  const file = path.join(root, rel);
  if (!fs.existsSync(file)) throw new Error(`${rel} missing — run "npm run build" first`);
  const map = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const source of map.sources) {
    const dir = packageDirOf(source.replaceAll('\\', '/'));
    if (dir) dirs.add(installedDir(path.resolve(path.dirname(file), dir)));
  }
}

/** Some packages (esrecurse) keep the full license text in the README instead of a file. */
function readmeLicense(dir) {
  const file = path.join(dir, 'README.md');
  const section = fs.existsSync(file) ? /^#+ *licen[cs]e *\r?\n([\s\S]+?)(?=^#|(?![\s\S]))/im.exec(fs.readFileSync(file, 'utf8')) : null;
  return section && /copyright/i.test(section[1]) ? section[1].trim() : null;
}

const entries = [];
for (const dir of dirs) {
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  const licenseFile = fs.readdirSync(dir).find((f) => /^(licen[cs]e|copying)([-._]|$)/i.test(f));
  entries.push({
    name: pkg.name,
    version: pkg.version,
    license: typeof pkg.license === 'string' ? pkg.license : 'See license text',
    text: licenseFile ? fs.readFileSync(path.join(dir, licenseFile), 'utf8').trim() : readmeLicense(dir),
  });
}
entries.sort((a, b) => a.name.localeCompare(b.name));

const missing = entries.filter((e) => !e.text);
if (missing.length) throw new Error(`No license file found for: ${missing.map((e) => e.name).join(', ')}`);

const out = [
  '# Third-Party Notices',
  '',
  'The `dist/` files of eslint-plugin-ai-guard include code from the following open-source packages,',
  'bundled at build time. Their license texts are reproduced below.',
  '',
  ...entries.flatMap((e) => [`## ${e.name}@${e.version} (${e.license})`, '', '```text', e.text, '```', '']),
  ...bundledData(),
].join('\n');

/** Data files shipped in dist/ that come from other projects (not npm dependencies). */
function bundledData() {
  const source = fs.readFileSync(path.join(root, 'cli', 'data', 'popular-packages.ts'), 'utf8');
  const header = source.slice(source.indexOf('/*!'), source.indexOf('*/'));
  const from = /from (npm-high-impact@[^\s]+)/.exec(header)?.[1] ?? 'npm-high-impact';
  const license = header.slice(header.indexOf('(The MIT License)')).split('\n').map((l) => l.replace(/^ \* ?/, '')).join('\n').trim();
  return [
    `## ${from} — list of popular npm packages (MIT)`,
    '',
    'The package-check commands include a list of the most-downloaded npm packages, taken from npm-high-impact (https://github.com/wooorm/npm-high-impact).',
    '',
    '```text', license, '```', '',
  ];
}

fs.writeFileSync(path.join(root, 'THIRD-PARTY-NOTICES.md'), out);
console.log(`Wrote THIRD-PARTY-NOTICES.md (${entries.length} packages: ${entries.map((e) => e.name).join(', ')})`);
