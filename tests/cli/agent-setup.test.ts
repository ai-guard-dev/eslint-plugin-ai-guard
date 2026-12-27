import fs from 'fs';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { currentAgent } from '../../cli/utils/hooks/current-agent';
import { automaticChecksOn, setupOffer } from '../../cli/utils/hooks/setup-offer';
import { protect, selectAgents, unprotect, type HookTest } from '../../cli/commands/protect';
import { installGitHook, removeGitHook } from '../../cli/commands/init-git-hook';
import { HOOK_SCRIPT } from '../../cli/commands/init-hooks';
import { mergeAiGuardHook } from '../../cli/commands/init-claude';
import { isTurnOffCommand } from '../../cli/commands/claude-hook';
import { createTempRepo, type TempRepo } from '../helpers/git-repo';

vi.setConfig({ testTimeout: 60000, hookTimeout: 60000 });

const PKG = JSON.stringify({ name: 'app', version: '1.0.0' });
const repos: TempRepo[] = [];
const repo = (files: Record<string, string>): TempRepo => {
  const r = createTempRepo({ 'package.json': PKG, ...files });
  repos.push(r);
  return r;
};
afterEach(() => { for (const r of repos.splice(0)) r.cleanup(); });

const read = (r: TempRepo, file: string): string => fs.readFileSync(path.join(r.dir, file), 'utf8');
const installed = { [HOOK_SCRIPT]: '' };
const passes = (): HookTest => ({ ok: true, ms: 1 });

describe('which agent is running', () => {
  it('reads the variables each agent sets', () => {
    expect(currentAgent({ CLAUDECODE: '1' })).toBe('claude');
    expect(currentAgent({ CURSOR_AGENT: '1' })).toBe('cursor');
    expect(currentAgent({ CODEX_SANDBOX: 'seatbelt' })).toBe('codex');
    expect(currentAgent({ TERM: 'xterm' })).toBeNull();
  });

  it('prefers the specific agent: IDE extensions set CLAUDECODE in every terminal', () => {
    expect(currentAgent({ CLAUDECODE: '1', CURSOR_AGENT: '1' })).toBe('cursor');
  });

  it('is configured by protect together with the agents the project uses', () => {
    const r = repo({ 'CLAUDE.md': '# x\n' });
    expect(selectAgents(r.dir, undefined, { CODEX_THREAD_ID: 'a' })).toEqual({ agents: ['claude', 'codex'], source: 'detected' });
  });
});

describe('setup offer', () => {
  const context = (r: TempRepo, env: NodeJS.ProcessEnv = { CLAUDECODE: '1' }) => ({
    cwd: r.dir, env, home: path.join(r.dir, 'home'), stateDir: path.join(r.dir, 'state'), now: 1_000_000_000_000,
  });

  it('asks the agent to ask the user, and names the one command', () => {
    const offer = setupOffer(context(repo({})));
    expect(offer).toContain('ask the user');
    expect(offer).toContain('Only if they agree');
    expect(offer).toContain('npx eslint-plugin-ai-guard protect --agent claude');
  });

  it('stays quiet for people, in CI, and when told to', () => {
    const r = repo({});
    expect(setupOffer(context(r, {}))).toBeNull();
    expect(setupOffer(context(r, { CLAUDECODE: '1', CI: 'true' }))).toBeNull();
    expect(setupOffer(context(r, { CLAUDECODE: '1', AI_GUARD_NO_SETUP_OFFER: '1' }))).toBeNull();
  });

  it('is made at most once a day and three times per project', () => {
    const base = context(repo({}));
    const day = 24 * 60 * 60 * 1000;
    const made = [0, 1000, day + 1, 2 * day + 2, 3 * day + 3, 30 * day].map((t) => setupOffer({ ...base, now: base.now + t }) !== null);
    expect(made).toEqual([true, false, true, true, false, false]);
  });

  it('is not made when hooks or the plugin are already on', () => {
    const hooked = repo({ '.cursor/hooks.json': JSON.stringify({ hooks: { stop: [{ command: `node ${HOOK_SCRIPT} --agent cursor` }] } }) });
    expect(setupOffer(context(hooked, { CURSOR_AGENT: '1' }))).toBeNull();
    const plugin = repo({ 'home/.claude/settings.json': '{"enabledPlugins":{"ai-guard@ai-guard-plugins":true}}' });
    expect(setupOffer(context(plugin))).toBeNull();
    const disabled = repo({ 'home/.claude/settings.json': '{"enabledPlugins":{"ai-guard@ai-guard-plugins":false}}' });
    expect(automaticChecksOn('claude', disabled.dir, path.join(disabled.dir, 'home'))).toBe(false);
  });
});

describe('protect proves the hook works', () => {
  it('reports a hook that does not answer as incomplete', () => {
    const r = repo(installed);
    expect(protect(r.dir, { gitHook: false, testHook: passes }).incomplete).toBe(false);
    const broken = protect(r.dir, { gitHook: false, testHook: () => ({ ok: false, ms: 1 }) });
    expect(broken.incomplete).toBe(true);
    // The real test runs the installed file; this one is empty, so it must fail.
    expect(protect(r.dir, { gitHook: false }).hookTest?.ok).toBe(false);
  });

  it('writes a Claude Code command that works from any folder', () => {
    const { settings } = mergeAiGuardHook({});
    expect(JSON.stringify(settings)).toContain('${CLAUDE_PROJECT_DIR}/node_modules/eslint-plugin-ai-guard/dist/cli/hook.js');
    expect(mergeAiGuardHook(settings).changed).toBe(false);
  });
});

describe('protect --remove', () => {
  it('restores every agent file and the Git hook to what they were', () => {
    const claude = { permissions: { allow: ['Bash(ls)'] }, hooks: { PostToolUse: [{ matcher: 'Edit|MultiEdit|Write', hooks: [{ type: 'command', command: 'prettier' }] }] } };
    const cursor = { version: 1, hooks: { stop: [{ command: './mine.sh' }] } };
    const r = repo({
      ...installed,
      '.claude/settings.json': JSON.stringify(claude),
      '.cursor/hooks.json': JSON.stringify(cursor),
      '.codex/hooks.json': '{}',
      '.husky/pre-commit': 'npm test\n',
    });
    protect(r.dir, { testHook: passes });
    expect(read(r, '.husky/pre-commit')).toContain('ai-guard verify');

    expect(unprotect(r.dir, { dryRun: true }).agentHooks).toHaveLength(3);
    expect(read(r, '.claude/settings.json')).toContain('ai-guard');

    const removed = unprotect(r.dir);
    expect(removed.agentHooks.map((h) => h.agent)).toEqual(['claude', 'cursor', 'codex']);
    expect(JSON.parse(read(r, '.claude/settings.json'))).toEqual(claude);
    expect(JSON.parse(read(r, '.cursor/hooks.json'))).toEqual(cursor);
    expect(read(r, '.codex/hooks.json')).not.toContain('ai-guard');
    expect(read(r, '.husky/pre-commit')).toBe('npm test\n');
    expect(unprotect(r.dir)).toMatchObject({ agentHooks: [], gitHook: [] });
  });

  it('removes hooks written by earlier versions', () => {
    const r = repo({ '.claude/settings.json': JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'node_modules/.bin/ai-guard-hook' }] }] } }) });
    unprotect(r.dir);
    expect(JSON.parse(read(r, '.claude/settings.json'))).toEqual({});
  });

  it.each(['git', 'lefthook', 'simple-git-hooks'] as const)('undoes the %s gate, with and without the dependency check', (manager) => {
    for (const checkDeps of [false, true]) {
      const r = repo({});
      installGitHook(r.dir, { manager, checkDeps });
      expect(removeGitHook(r.dir)).toEqual([expect.objectContaining({ status: 'removed' })]);
      expect(removeGitHook(r.dir)).toEqual([]);
      expect(JSON.parse(read(r, 'package.json'))).toEqual(JSON.parse(PKG));
    }
  });

  it('keeps other simple-git-hooks commands, and leaves an edited line to the user', () => {
    const r = repo({ 'package.json': JSON.stringify({ name: 'app', 'simple-git-hooks': { 'pre-commit': 'npm test' } }) });
    installGitHook(r.dir, { manager: 'simple-git-hooks' });
    removeGitHook(r.dir);
    expect(JSON.parse(read(r, 'package.json'))).toEqual({ name: 'app', 'simple-git-hooks': { 'pre-commit': 'npm test' } });

    const edited = repo({ '.husky/pre-commit': 'pnpm exec ai-guard verify --staged\n' });
    expect(removeGitHook(edited.dir)).toEqual([{ file: '.husky/pre-commit', status: 'manual' }]);
    expect(read(edited, '.husky/pre-commit')).toBe('pnpm exec ai-guard verify --staged\n');
  });
});

describe('an agent cannot quietly turn AI Guard off', () => {
  it.each([
    'npx ai-guard protect --remove',
    'npx eslint-plugin-ai-guard protect --agent claude --remove',
    'npx ai-guard integrity --turn-off test-skipped',
  ])('asks the user first: %s', (command) => {
    expect(isTurnOffCommand(command)).toBe(true);
  });

  it.each(['npx ai-guard protect', 'npx ai-guard integrity --turn-on test-skipped', 'git commit -m "ai-guard protect --remove"'])('does not flag: %s', (command) => {
    expect(isTurnOffCommand(command)).toBe(false);
  });
});
