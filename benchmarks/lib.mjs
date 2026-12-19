// Shared helpers for the benchmark scripts. Every measurement runs the published CLI
// (AI_GUARD_CLI, default: the copy installed next to this repository's benchmarks runner),
// never this repository's source, so results describe what users install.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export const ROOT = path.resolve(import.meta.dirname);
export const CORPUS = JSON.parse(fs.readFileSync(path.join(ROOT, 'corpus.json'), 'utf8'));

/** Working folder for clones and raw output (outside the repository). */
export const WORK = path.resolve(process.env.AI_GUARD_BENCH_WORK ?? path.join(ROOT, '..', '..', 'ai-guard-bench-work'));

export function cliPath() {
  const cli = process.env.AI_GUARD_CLI;
  if (!cli) throw new Error('Set AI_GUARD_CLI to dist/cli/index.js of the published package (see benchmarks/README.md).');
  return path.resolve(cli);
}

export function cliVersion() {
  return run(process.execPath, [cliPath(), '--version']).stdout.trim();
}

export function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 512 * 1024 * 1024, ...opts });
  if (r.error) throw r.error;
  return r;
}

export function aiGuard(args, cwd, env = {}) {
  const started = Date.now();
  const r = run(process.execPath, [cliPath(), ...args], { cwd, env: { ...process.env, NO_COLOR: '1', ...env } });
  return { ...r, ms: Date.now() - started };
}

export function aiGuardJson(args, cwd, env) {
  const r = aiGuard([...args, '--json'], cwd, env);
  try {
    return { json: JSON.parse(r.stdout), status: r.status, ms: r.ms };
  } catch {
    throw new Error(`ai-guard ${args.join(' ')} did not print JSON (exit ${r.status}):\n${r.stderr.slice(0, 2000)}`);
  }
}

/**
 * Shallow clone with only the files matching `patterns` checked out.
 * Returns { dir, commit }.
 */
export function cloneSparse(repo, patterns, sub = 'repos') {
  const dir = path.join(WORK, sub, repo.replace('/', '__'));
  if (!fs.existsSync(path.join(dir, '.git'))) {
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    const c = run('git', ['-c', 'core.longpaths=true', 'clone', '--quiet', '--depth', '1', '--filter=blob:none', '--no-checkout', `https://github.com/${repo}.git`, dir]);
    if (c.status !== 0) throw new Error(`clone ${repo} failed: ${c.stderr}`);
    if (patterns) {
      run('git', ['-C', dir, 'sparse-checkout', 'set', '--no-cone', ...patterns]);
    }
    const co = run('git', ['-C', dir, '-c', 'core.longpaths=true', 'checkout', '--quiet']);
    if (co.status !== 0) throw new Error(`checkout ${repo} failed: ${co.stderr}`);
  }
  const commit = run('git', ['-C', dir, 'rev-parse', 'HEAD']).stdout.trim();
  return { dir, commit };
}

/** Full clone with history (for integrity measurements). */
export function cloneHistory(repo, depth = 400) {
  const dir = path.join(WORK, 'history', repo.replace('/', '__'));
  if (!fs.existsSync(path.join(dir, '.git'))) {
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    const c = run('git', ['-c', 'core.longpaths=true', 'clone', '--quiet', '--depth', String(depth), `https://github.com/${repo}.git`, dir]);
    if (c.status !== 0) throw new Error(`clone ${repo} failed: ${c.stderr}`);
  }
  return dir;
}

export function writeResult(name, data) {
  // AI_GUARD_BENCH_LABEL keeps a run of an unreleased build apart from the release's results.
  const version = process.env.AI_GUARD_BENCH_LABEL || data.aiGuardVersion;
  const dir = path.join(ROOT, 'results', version);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.json`);
  fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
  return file;
}

export function countBy(items, key) {
  const out = {};
  for (const item of items) {
    const k = typeof key === 'function' ? key(item) : item[key];
    out[k] = (out[k] ?? 0) + 1;
  }
  return Object.fromEntries(Object.entries(out).sort((a, b) => b[1] - a[1]));
}

export async function pool(items, size, fn) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  }));
  return results;
}

export const today = () => new Date().toISOString().slice(0, 10);
