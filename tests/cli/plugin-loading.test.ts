/**
 * The CLI must lint with the rules it ships, never by importing files from
 * the scanned project. It used to fall back to `<cwd>/dist/index.js` (or
 * `src/index.ts`) when eslint-plugin-ai-guard was not resolvable from the
 * project — e.g. `npx ai-guard run` in a library without the plugin
 * installed — which executed the project's build output and then crashed with
 * "Could not load eslint-plugin-ai-guard".
 */

import { describe, it, expect, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync } from 'child_process';

const cli = path.join(process.cwd(), 'dist', 'cli', 'index.js');
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function project(files: Record<string, string>): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ai-guard-plugin-load-')));
  dirs.push(dir);
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), content, 'utf8');
  }
  return dir;
}

const SIDE_EFFECT = "import fs from 'fs'; fs.writeFileSync('SIDE_EFFECT.txt', 'executed'); export default { rules: {} };\n";

describe('plugin loading', () => {
  it('does not import the scanned project\'s dist/index.js or src/index.ts', () => {
    const dir = project({
      'package.json': '{"name":"my-lib","type":"module"}',
      'dist/index.js': SIDE_EFFECT,
      'src/index.ts': "import fs from 'fs'; fs.writeFileSync('SIDE_EFFECT_SRC.txt', 'executed');\nexport {};\n",
      'lib/a.js': 'export function f() {\n  try { run(); } catch (e) {}\n}\n',
    });
    const r = spawnSync(process.execPath, [cli, 'run', '--json'], { cwd: dir, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } });
    expect(fs.existsSync(path.join(dir, 'SIDE_EFFECT.txt'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'SIDE_EFFECT_SRC.txt'))).toBe(false);
    expect(r.stderr).not.toMatch(/Could not load eslint-plugin-ai-guard/);
    expect(r.status).toBe(1);
    expect(JSON.parse(r.stdout).totalErrors).toBeGreaterThan(0);
  }, 60000);

  it('runs every preset rule even when the project has an older plugin copy installed', () => {
    // A stale local copy that lacks most rules must not make ESLint crash on
    // "Could not find rule" — the CLI's presets and rules ship together.
    const dir = project({
      'package.json': '{"name":"app"}',
      'node_modules/eslint-plugin-ai-guard/package.json': '{"name":"eslint-plugin-ai-guard","version":"0.0.1","main":"index.js"}',
      'node_modules/eslint-plugin-ai-guard/index.js': 'module.exports = { rules: {} };\n',
      'a.js': 'export function f() {\n  try { run(); } catch (e) {}\n}\n',
    });
    const r = spawnSync(process.execPath, [cli, 'run', '--json'], { cwd: dir, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } });
    expect(r.status, r.stderr).toBe(1);
    expect(JSON.parse(r.stdout).totalErrors).toBeGreaterThan(0);
  }, 60000);
});
