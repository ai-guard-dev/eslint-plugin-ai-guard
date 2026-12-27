import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { testHook } from '../../cli/commands/protect';
import { HOOK_SCRIPT } from '../../cli/commands/init-hooks';
import { createTempRepo, type TempRepo } from '../helpers/git-repo';

vi.setConfig({ testTimeout: 60000, hookTimeout: 60000 });

/**
 * The hook ships its own copy of ESLint's engine and the TypeScript parser, so
 * these tests run the built files (`npm run build`), not the sources.
 */
const dist = path.join(process.cwd(), 'dist', 'cli');
const EMPTY_CATCH = 'try { load(); } catch (e) {}\n';

let repo: TempRepo;
beforeEach(() => { repo = createTempRepo({ 'package.json': '{"name":"app"}' }); });
afterEach(() => { repo.cleanup(); });

function hook(payload: Record<string, unknown>, args: string[] = []) {
  const result = spawnSync(process.execPath, [path.join(dist, 'hook.js'), '--agent', 'claude', ...args], {
    cwd: repo.dir,
    input: JSON.stringify({ cwd: repo.dir, ...payload }),
    encoding: 'utf8',
    env: { ...process.env, AI_GUARD_DEBUG: '1', AI_GUARD_STATE_DIR: path.join(repo.dir, '.state') },
  });
  expect(result.stderr).toBe('');
  return result.stdout === '' ? null : JSON.parse(result.stdout) as { decision?: string; reason?: string; hookSpecificOutput?: { additionalContext?: string } };
}

const edit = (file: string, text: string, args?: string[]) => {
  repo.write(file, text);
  return hook({ hook_event_name: 'PostToolUse', tool_name: 'Write', tool_input: { file_path: path.join(repo.dir, file) } }, args);
};

describe('built agent hook', () => {
  it.each(['src/a.js', 'src/a.jsx', 'src/a.ts', 'src/a.tsx', 'src/a.mts', 'src/a.cjs'])('reports a problem in %s', (file) => {
    const source = /\.[cm]?tsx?$/.test(file) ? `const n: number = 1;\n${EMPTY_CATCH}` : EMPTY_CATCH;
    expect(edit(file, source)?.reason).toContain('no-empty-catch');
  });

  it('works for the plugin, which loads nothing from the project', () => {
    expect(edit('src/a.ts', `const n: number = 1;\n${EMPTY_CATCH}`, ['--isolated'])?.reason).toContain('no-empty-catch');
  });

  it('is silent for clean code, ignored folders and other file types', () => {
    expect(edit('src/ok.ts', 'export const n: number = 1;\n')).toBeNull();
    expect(edit('dist/a.js', EMPTY_CATCH)).toBeNull();
    expect(edit('notes.txt', 'x')).toBeNull();
  });

  it('says so when a file does not parse', () => {
    expect(edit('src/a.ts', 'const = ;\n')?.hookSpecificOutput?.additionalContext).toContain('parse error');
  });

  it('stops the agent from finishing with a skipped test', () => {
    const test = "import { it, expect } from 'vitest';\nimport { add } from './add';\nit('adds', () => { expect(add(1, 1)).toBe(2); });\n";
    repo.write('src/add.test.ts', test);
    spawnSync('git', ['add', '.'], { cwd: repo.dir });
    spawnSync('git', ['commit', '-qm', 'test'], { cwd: repo.dir });
    hook({ hook_event_name: 'SessionStart', session_id: 's' });
    repo.write('src/add.test.ts', test.replace('it(', 'it.skip('));
    const stopped = hook({ hook_event_name: 'Stop', session_id: 's' });
    expect(stopped).toMatchObject({ decision: 'block' });
    expect(stopped?.reason).toContain('AI Guard');
    expect(stopped?.reason).toContain('integrity-test-skipped');
  });

  it('keeps the entry point tiny, so commands that need no check cost almost nothing', () => {
    expect(fs.statSync(path.join(dist, 'hook.js')).size).toBeLessThan(10_000);
  });

  it('passes the self-test that protect runs after setup', () => {
    const target = path.join(repo.dir, 'node_modules', 'eslint-plugin-ai-guard');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.symlinkSync(process.cwd(), target, 'junction');
    expect(fs.existsSync(path.join(repo.dir, HOOK_SCRIPT))).toBe(true);
    expect(testHook(repo.dir).ok).toBe(true);
    fs.unlinkSync(target); // the link only, before the folder is cleaned up
  });
});
