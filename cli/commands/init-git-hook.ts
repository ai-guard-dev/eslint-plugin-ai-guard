/**
 * init-git-hook.ts — ai-guard init-git-hook: a pre-commit gate that runs
 * `ai-guard verify --staged`.
 *
 * Works with every coding agent and with people: whoever commits, the staged
 * change is checked for placeholder code, weakened or focused tests, leaked
 * secrets and agent-config issues introduced by the commit. Pre-existing
 * problems never block. The agent hooks already flag `git commit --no-verify`,
 * so an agent cannot quietly skip the gate.
 *
 * Uses the project's hook manager when there is one (husky, lefthook,
 * simple-git-hooks); with the pre-commit framework it prints the config to
 * add; otherwise it writes the repository's own Git hook (local only).
 */

import type { Command } from 'commander';
import chalk from 'chalk';
import childProcess from 'child_process';
import fs from 'fs';
import path from 'path';
import { log } from '../utils/logger.js';
import { PKG_VERSION } from '../utils/version.js';

export type HookManager = 'husky' | 'lefthook' | 'simple-git-hooks' | 'pre-commit' | 'git';

export interface GitHookOptions {
  /** Also check npm dependencies the commit adds (network). */
  checkDeps?: boolean;
}

const MARKER = 'ai-guard verify';

export function gitHookCommand(opts: GitHookOptions = {}): string {
  const verify = 'npx --no ai-guard verify --staged --allow-unverified';
  return opts.checkDeps ? `${verify} && npx --no ai-guard verify-deps --staged` : verify;
}

const LEFTHOOK_FILES = ['lefthook.yml', 'lefthook.yaml', '.lefthook.yml', '.lefthook.yaml'];

export function detectHookManager(cwd: string): HookManager {
  if (LEFTHOOK_FILES.some((f) => fs.existsSync(path.join(cwd, f)))) return 'lefthook';
  if (fs.existsSync(path.join(cwd, '.husky'))) return 'husky';
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf8')) as Record<string, unknown>;
    if (pkg['simple-git-hooks']) return 'simple-git-hooks';
    const deps = { ...(pkg.devDependencies as Record<string, string> | undefined), ...(pkg.dependencies as Record<string, string> | undefined) };
    if (deps.husky) return 'husky';
    if (deps.lefthook) return 'lefthook';
  } catch { /* no package.json */ }
  if (fs.existsSync(path.join(cwd, '.pre-commit-config.yaml'))) return 'pre-commit';
  return 'git';
}

/** A shell hook script with the command appended, or null when it is already there. */
export function addToShellHook(existing: string | null, command: string): string | null {
  if (existing !== null && existing.includes(MARKER)) return null;
  if (existing === null || existing.trim() === '') return `#!/bin/sh\n${command}\n`;
  return `${existing.replace(/\s*$/, '')}\n${command}\n`;
}

/**
 * lefthook.yml with an ai-guard pre-commit command. Appends a new pre-commit
 * section when there is none; editing an existing section safely needs a YAML
 * parser, so then the snippet is returned for the user to add.
 */
export function addToLefthook(existing: string, command: string): { content: string } | { snippet: string } | null {
  if (existing.includes(MARKER)) return null;
  const snippet = `pre-commit:\n  commands:\n    ai-guard:\n      run: ${command}\n`;
  if (/^pre-commit:/m.test(existing)) return { snippet: `    ai-guard:\n      run: ${command}\n` };
  return { content: `${existing.replace(/\s*$/, '')}${existing.trim() === '' ? '' : '\n\n'}${snippet}` };
}

/** package.json with the command added to simple-git-hooks' pre-commit, or null when present. */
export function addToSimpleGitHooks(pkg: Record<string, unknown>, command: string): Record<string, unknown> | null {
  const hooks = { ...(pkg['simple-git-hooks'] as Record<string, string> | undefined) };
  const current = hooks['pre-commit'];
  if (typeof current === 'string' && current.includes(MARKER)) return null;
  hooks['pre-commit'] = current ? `${current} && ${command}` : command;
  return { ...pkg, 'simple-git-hooks': hooks };
}

export function preCommitSnippet(version = PKG_VERSION): string {
  return `  - repo: https://github.com/ai-guard-dev/eslint-plugin-ai-guard\n    rev: v${version}\n    hooks:\n      - id: ai-guard-verify\n`;
}

function gitHooksDir(cwd: string): string | null {
  try {
    const dir = childProcess.execFileSync('git', ['rev-parse', '--git-path', 'hooks'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return path.resolve(cwd, dir);
  } catch {
    return null;
  }
}

export interface GitHookResult {
  manager: HookManager;
  /** The command every commit runs. */
  command: string;
  /** added: written (or would be, in a dry run); configured: already there; manual: the user must add a snippet; error: nothing done. */
  status: 'added' | 'configured' | 'manual' | 'error';
  /** Repository-relative file that holds (or should hold) the hook. */
  file?: string;
  /** Text the user must add themselves (status "manual"). */
  snippet?: string;
  /** Follow-up instruction, e.g. a command that activates the hook manager. */
  followUp?: string;
  /** Why nothing was done (status "error"). */
  error?: string;
  /** The hook lives in .git/hooks, which is not shared with the team. */
  localOnly?: boolean;
}

export interface InstallGitHookOptions extends GitHookOptions {
  manager?: HookManager;
  dryRun?: boolean;
}

/** Add the pre-commit gate with the project's hook manager. Writes nothing in a dry run. */
export function installGitHook(cwd: string, opts: InstallGitHookOptions = {}): GitHookResult {
  const manager = opts.manager ?? detectHookManager(cwd);
  const command = gitHookCommand({ checkDeps: opts.checkDeps });
  const rel = (file: string): string => path.relative(cwd, file).replace(/\\/g, '/');
  const write = (file: string, content: string, executable = false): void => {
    if (opts.dryRun) return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content, 'utf8');
    if (executable) fs.chmodSync(file, 0o755);
  };

  if (manager === 'husky' || manager === 'git') {
    const dir = manager === 'husky' ? path.join(cwd, '.husky') : gitHooksDir(cwd);
    if (!dir) return { manager, command, status: 'error', error: 'Not a Git repository.' };
    const file = path.join(dir, 'pre-commit');
    const next = addToShellHook(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null, command);
    if (next === null) return { manager, command, status: 'configured', file: rel(file) };
    write(file, next, true);
    return { manager, command, status: 'added', file: rel(file), localOnly: manager === 'git' };
  }
  if (manager === 'lefthook') {
    const name = LEFTHOOK_FILES.find((f) => fs.existsSync(path.join(cwd, f))) ?? 'lefthook.yml';
    const file = path.join(cwd, name);
    const result = addToLefthook(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '', command);
    if (result === null) return { manager, command, status: 'configured', file: name };
    if ('snippet' in result) return { manager, command, status: 'manual', file: name, snippet: result.snippet };
    write(file, result.content);
    return { manager, command, status: 'added', file: name, followUp: 'npx lefthook install' };
  }
  if (manager === 'simple-git-hooks') {
    const file = path.join(cwd, 'package.json');
    const pkg = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    const next = addToSimpleGitHooks(pkg, command);
    if (next === null) return { manager, command, status: 'configured', file: 'package.json' };
    write(file, `${JSON.stringify(next, null, 2)}\n`);
    return { manager, command, status: 'added', file: 'package.json', followUp: 'npx simple-git-hooks' };
  }
  const configured = (() => {
    try {
      return fs.readFileSync(path.join(cwd, '.pre-commit-config.yaml'), 'utf8').includes('ai-guard-verify');
    } catch {
      return false;
    }
  })();
  if (configured) return { manager, command, status: 'configured', file: '.pre-commit-config.yaml' };
  return { manager, command, status: 'manual', file: '.pre-commit-config.yaml', snippet: preCommitSnippet() };
}

function withoutSimpleGitHook(text: string, commands: string[]): string {
  const pkg = JSON.parse(text) as Record<string, unknown>;
  const hooks = pkg['simple-git-hooks'] as Record<string, unknown> | undefined;
  const current = hooks?.['pre-commit'];
  if (!hooks || typeof current !== 'string') return text;
  const command = commands.find((c) => current === c || current.endsWith(` && ${c}`));
  if (!command) return text;
  if (current === command) delete hooks['pre-commit'];
  else hooks['pre-commit'] = current.slice(0, -` && ${command}`.length);
  if (Object.keys(hooks).length === 0) delete pkg['simple-git-hooks'];
  return `${JSON.stringify(pkg, null, 2)}\n`;
}

/**
 * Take the gate out of the project's hook files. Only the exact command AI Guard
 * wrote is removed; a line someone edited is left, and reported as `manual`.
 */
export function removeGitHook(cwd: string, dryRun = false): Array<{ file: string; status: 'removed' | 'manual' }> {
  const commands = [gitHookCommand({ checkDeps: true }), gitHookCommand()];
  const out: Array<{ file: string; status: 'removed' | 'manual' }> = [];
  const dir = gitHooksDir(cwd);
  const files = [path.join(cwd, '.husky', 'pre-commit'), ...(dir ? [path.join(dir, 'pre-commit')] : []),
    ...LEFTHOOK_FILES.map((f) => path.join(cwd, f)), path.join(cwd, 'package.json')];
  for (const file of new Set(files)) {
    if (!fs.existsSync(file)) continue;
    const text = fs.readFileSync(file, 'utf8');
    if (!text.includes(MARKER)) continue;
    let next = path.basename(file) === 'package.json' ? withoutSimpleGitHook(text, commands) : text;
    for (const command of commands) {
      next = next
        .replace(`pre-commit:\n  commands:\n    ai-guard:\n      run: ${command}\n`, '')
        .replace(`    ai-guard:\n      run: ${command}\n`, '')
        .replace(new RegExp(`^${command.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\r?\\n?`, 'm'), '');
    }
    const status = next.includes(MARKER) ? 'manual' : 'removed';
    if (status === 'removed' && !dryRun) {
      if (/^(?:#!.*)?\s*$/.test(next) && path.basename(file) === 'pre-commit') fs.rmSync(file);
      else fs.writeFileSync(file, next, 'utf8');
    }
    out.push({ file: path.relative(cwd, file).replace(/\\/g, '/'), status });
  }
  return out;
}

export function registerInitGitHookCommand(program: Command): void {
  program
    .command('init-git-hook')
    .description('Add a pre-commit gate that runs `ai-guard verify --staged`: blocks commits that add placeholder code, weakened tests, secrets or agent-config issues, whoever wrote them')
    .option('--manager <name>', 'husky | lefthook | simple-git-hooks | pre-commit | git (default: detected)')
    .option('--check-deps', 'Also check npm dependencies the commit adds (uses the npm registry)')
    .option('--dry-run', 'Show what would change without writing files')
    .action((opts: { manager?: string; checkDeps?: boolean; dryRun?: boolean }) => {
      const cwd = process.cwd();
      log.banner('AI GUARD × GIT');
      const managers: HookManager[] = ['husky', 'lefthook', 'simple-git-hooks', 'pre-commit', 'git'];
      if (opts.manager !== undefined && !managers.includes(opts.manager as HookManager)) {
        log.error(`Unknown --manager '${opts.manager}'. Use ${managers.join(', ')}.`);
        process.exit(2);
        return;
      }
      const result = installGitHook(cwd, { manager: opts.manager as HookManager | undefined, checkDeps: opts.checkDeps, dryRun: opts.dryRun });

      if (result.status === 'error') {
        log.error(result.error ?? 'Could not add the Git hook.');
        process.exit(2);
        return;
      }
      if (result.status === 'configured') {
        log.success(`Already configured (${result.file})`);
      } else if (result.status === 'added') {
        log.success(`${opts.dryRun ? 'Would update' : 'Updated'} ${result.manager === 'simple-git-hooks' ? 'package.json (simple-git-hooks)' : result.file}`);
        log.info(`Every commit now runs: ${chalk.cyan(result.command)}`);
        log.info('Only problems the commit introduces block it. People can still skip it with git commit --no-verify; the AI Guard agent hooks flag agents that try.');
        if (result.localOnly) log.warn('.git/hooks is not shared with your team. Use husky or lefthook to commit the hook with the repository.');
        if (result.followUp) log.info(`Run ${chalk.cyan(result.followUp)} ${result.manager === 'lefthook' ? 'if lefthook is not installed in Git yet' : 'to apply it'}.`);
      } else if (result.manager === 'lefthook') {
        log.warn(`${result.file} already has a pre-commit section. Add this under its commands:`);
        log.print(chalk.cyan(result.snippet ?? ''));
      } else {
        log.info('Add this to the repos list in .pre-commit-config.yaml:');
        log.print(chalk.cyan(result.snippet ?? ''));
        log.info('It runs the AI Guard installed in the project (npm install --save-dev eslint-plugin-ai-guard).');
      }
      if (opts.dryRun) log.print(`  ${chalk.yellow('Dry run: no files written.')}`);
      log.blank();
    });
}
