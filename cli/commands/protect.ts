/**
 * protect.ts — ai-guard protect: one command that sets up everything AI Guard
 * does for a project, then prints one screen saying what is now protected.
 *
 *   npx ai-guard protect                 # install, agent hooks, Git hook, agent-config scan
 *   npx ai-guard protect --dry-run       # show what would change
 *   npx ai-guard protect --json          # machine-readable result (for agents)
 *   npx ai-guard protect --remove        # take the hooks out again
 *
 * Steps, each reusing the command that owns it:
 *
 *   1. install       eslint-plugin-ai-guard as a devDependency (the hooks run it from node_modules)
 *   2. agent hooks   Claude Code, Cursor, Codex (init-hooks)
 *   3. Git hook      pre-commit gate running `ai-guard verify --staged` (init-git-hook)
 *   4. self-test     runs the installed hook on a sample file, so "on" means it works
 *   5. agent config  read-only scan of CLAUDE.md, AGENTS.md, MCP config (scan-agent-config)
 *
 * Existing configuration is preserved and running it again changes nothing.
 */

import type { Command } from 'commander';
import chalk from 'chalk';
import childProcess from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { log } from '../utils/logger.js';
import { AGENTS, type AgentName } from '../utils/hooks/agents.js';
import { currentAgent } from '../utils/hooks/current-agent.js';
import { AGENT_LABELS, HOOK_SCRIPT, detectAgents, parseAgentList, planFor, removeAgentHooks, type AgentHookOptions, type RemovedHooks } from './init-hooks.js';
import { installGitHook, removeGitHook, type GitHookResult, type HookManager } from './init-git-hook.js';
import { scanAgentConfig } from '../utils/agent-config.js';
import { detectPackageManager } from '../utils/deps/cooldown.js';
import type { PackageManager } from '../utils/deps/install-command.js';
import { PKG_VERSION } from '../utils/version.js';

export const PACKAGE_NAME = 'eslint-plugin-ai-guard';
/** Optional peer dependency; without it TypeScript files cannot be parsed and the pre-commit gate cannot verify them. */
export const TS_PARSER = '@typescript-eslint/parser';

// ─── Agent detection ──────────────────────────────────────────────────────────

/** Instruction files that show which agents a project uses, beyond their config folders. */
const AGENT_SIGNALS: Record<AgentName, string[]> = {
  claude: ['.claude', 'CLAUDE.md'],
  codex: ['.codex', 'AGENTS.md'],
  cursor: ['.cursor', '.cursorrules'],
};

export interface AgentSelection {
  agents: AgentName[];
  /** How the list was chosen. */
  source: 'flag' | 'detected' | 'default';
}

/**
 * Agents to configure: --agent when given; otherwise the agent running this
 * command and any whose folder or instruction file exists; otherwise Claude Code, the most used agent, so a
 * fresh project still gets the edit and finish checks.
 */
export function selectAgents(cwd: string, flag: string | undefined, env: NodeJS.ProcessEnv = process.env): AgentSelection | string {
  if (flag !== undefined) {
    const parsed = parseAgentList(flag, cwd);
    return typeof parsed === 'string' ? parsed : { agents: parsed, source: 'flag' };
  }
  const found = new Set<AgentName>(detectAgents(cwd));
  const running = currentAgent(env);
  if (running) found.add(running);
  for (const agent of AGENTS) {
    if (AGENT_SIGNALS[agent].some((f) => fs.existsSync(path.join(cwd, f)))) found.add(agent);
  }
  if (found.size > 0) return { agents: AGENTS.filter((a) => found.has(a)), source: 'detected' };
  return { agents: ['claude'], source: 'default' };
}

// ─── Install ──────────────────────────────────────────────────────────────────

export function installArgs(manager: PackageManager, packages: string[] = [PACKAGE_NAME]): string[] {
  if (manager === 'npm') return ['install', '--save-dev', ...packages];
  if (manager === 'bun') return ['add', '--dev', ...packages];
  return ['add', '-D', ...packages];
}

export function isInstalled(cwd: string): boolean {
  return fs.existsSync(path.join(cwd, HOOK_SCRIPT));
}

/** A TypeScript project (tsconfig.json) without the TypeScript parser installed. */
export function needsTsParser(cwd: string): boolean {
  return fs.existsSync(path.join(cwd, 'tsconfig.json')) && !fs.existsSync(path.join(cwd, 'node_modules', ...TS_PARSER.split('/'), 'package.json'));
}

/** Packages protect would install: AI Guard when missing, plus the TypeScript parser a TypeScript project needs. */
export function missingPackages(cwd: string): string[] {
  return [...(isInstalled(cwd) ? [] : [PACKAGE_NAME]), ...(needsTsParser(cwd) ? [TS_PARSER] : [])];
}

export interface InstallStep {
  status: 'installed' | 'present' | 'would-install' | 'skipped' | 'error';
  manager?: PackageManager;
  packages?: string[];
  command?: string;
  error?: string;
}

function runInstall(cwd: string, manager: PackageManager, packages: string[]): string | null {
  const result = childProcess.spawnSync(manager, installArgs(manager, packages), {
    cwd,
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    // npm, pnpm and yarn are .cmd shims on Windows; the arguments are fixed strings.
    shell: process.platform === 'win32',
    timeout: 300_000,
  });
  if (result.error) return result.error.message;
  if (result.status !== 0) {
    const tail = `${result.stderr ?? ''}${result.stdout ?? ''}`.trim().split(/\r?\n/).slice(-5).join('\n');
    return `${manager} exited with code ${result.status ?? 'unknown'}${tail ? `:\n${tail}` : ''}`;
  }
  return null;
}

// ─── Self-test ────────────────────────────────────────────────────────────────

export interface HookTest {
  ok: boolean;
  /** How long one edit check took. */
  ms: number;
}

/** Run the installed hook on a throwaway file with a problem it must report. */
export function testHook(cwd: string): HookTest {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-guard-test-'));
  try {
    const file = path.join(dir, 'sample.js');
    fs.writeFileSync(file, 'export function load(run) {\n  try { run(); } catch (e) {}\n}\n', 'utf8');
    const start = Date.now();
    const result = childProcess.spawnSync(process.execPath, [path.join(cwd, HOOK_SCRIPT), '--agent', 'claude'], {
      cwd,
      input: JSON.stringify({ hook_event_name: 'PostToolUse', tool_name: 'Write', cwd: dir, tool_input: { file_path: file } }),
      encoding: 'utf8',
      timeout: 60_000,
      windowsHide: true,
      env: { ...process.env, AI_GUARD_HOOK_TEST: '1' },
    });
    return { ok: result.status === 0 && (result.stdout ?? '').includes('no-empty-catch'), ms: Date.now() - start };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ─── Remove ───────────────────────────────────────────────────────────────────

export interface UnprotectResult {
  dryRun: boolean;
  agentHooks: RemovedHooks[];
  gitHook: ReturnType<typeof removeGitHook>;
}

/** Undo protect's hooks. The package stays installed: it may also be used as a lint plugin. */
export function unprotect(cwd: string, opts: { agents?: readonly AgentName[]; gitHook?: boolean; dryRun?: boolean } = {}): UnprotectResult {
  const dryRun = opts.dryRun === true;
  return {
    dryRun,
    agentHooks: removeAgentHooks(cwd, opts.agents, dryRun),
    gitHook: opts.gitHook === false ? [] : removeGitHook(cwd, dryRun),
  };
}

function printUnprotectResult(result: UnprotectResult): void {
  const verb = result.dryRun ? 'would remove' : 'removed';
  for (const h of result.agentHooks) log.success(`${AGENT_LABELS[h.agent]}: ${verb} ${h.events.join(', ')} from ${h.file}`);
  for (const h of result.gitHook) {
    if (h.status === 'removed') log.success(`Git hook: ${verb} the pre-commit gate from ${h.file}`);
    else log.warn(`Git hook: ${h.file} was edited by hand. Remove its \`ai-guard verify\` line yourself.`);
  }
  if (result.agentHooks.length + result.gitHook.length === 0) log.info('No AI Guard hooks found in this project.');
  else log.info(`${PACKAGE_NAME} is still installed. Uninstall it with your package manager if you no longer lint with it.`);
  log.blank();
}

// ─── Plan + run ───────────────────────────────────────────────────────────────

export interface ProtectOptions {
  agent?: string;
  manager?: HookManager;
  dryRun?: boolean;
  install?: boolean;
  agentHooks?: boolean;
  gitHook?: boolean;
  checkInstalls?: boolean;
  /** Hook self-test, replaceable in tests. */
  testHook?: (cwd: string) => HookTest;
  /** Install runner, replaceable in tests. Returns an error message or null. */
  runInstall?: (cwd: string, manager: PackageManager, packages: string[]) => string | null;
}

export interface AgentHookStep {
  agent: AgentName;
  label: string;
  file: string;
  status: 'added' | 'configured';
  events: string[];
}

export interface ProtectResult {
  version: string;
  root: string;
  dryRun: boolean;
  install: InstallStep;
  agents: { source: AgentSelection['source'] | 'skipped'; steps: AgentHookStep[]; error?: string };
  /** Result of running the installed hook once; absent when no hooks were set up or in a dry run. */
  hookTest?: HookTest;
  gitHook: GitHookResult | { status: 'skipped' };
  agentConfig: { files: number; errors: number; warnings: number; unpinnedServers: number };
  /** True when a step failed and protection is incomplete. */
  incomplete: boolean;
}

export function protect(cwd: string, opts: ProtectOptions = {}): ProtectResult {
  const dryRun = opts.dryRun === true;
  const rel = (file: string): string => path.relative(cwd, file).replace(/\\/g, '/');
  const result: ProtectResult = {
    version: PKG_VERSION,
    root: cwd,
    dryRun,
    install: { status: 'skipped' },
    agents: { source: 'skipped', steps: [] },
    gitHook: { status: 'skipped' },
    agentConfig: { files: 0, errors: 0, warnings: 0, unpinnedServers: 0 },
    incomplete: false,
  };

  // 1. Install
  const packages = missingPackages(cwd);
  if (packages.length === 0) {
    result.install = { status: 'present' };
  } else if (opts.install === false) {
    result.install = { status: 'skipped', packages };
  } else if (!fs.existsSync(path.join(cwd, 'package.json'))) {
    result.install = { status: 'error', packages, error: 'No package.json here. Run protect from the project root, or create one with `npm init -y`.' };
  } else {
    const manager = detectPackageManager(cwd) ?? 'npm';
    const command = `${manager} ${installArgs(manager, packages).join(' ')}`;
    if (dryRun) {
      result.install = { status: 'would-install', manager, packages, command };
    } else {
      const error = (opts.runInstall ?? runInstall)(cwd, manager, packages);
      const stillMissing = missingPackages(cwd);
      result.install = error === null && stillMissing.length === 0
        ? { status: 'installed', manager, packages, command }
        : { status: 'error', manager, packages, command, error: error ?? `Still missing from node_modules after the install: ${stillMissing.join(', ')}.` };
    }
  }
  const hooksCanRun = isInstalled(cwd) || (dryRun && result.install.status === 'would-install');
  if (result.install.status === 'error') result.incomplete = true;

  // 2. Agent hooks
  if (opts.agentHooks !== false) {
    const selection = selectAgents(cwd, opts.agent);
    if (typeof selection === 'string') {
      result.agents = { source: 'skipped', steps: [], error: selection };
      result.incomplete = true;
    } else if (!hooksCanRun) {
      result.agents = { source: 'skipped', steps: [], error: `Skipped: the hooks run ${PACKAGE_NAME} from node_modules, which is not installed.` };
    } else {
      const hookOpts: AgentHookOptions = { checkInstalls: opts.checkInstalls === true };
      try {
        const steps = selection.agents.map((agent) => {
          const plan = planFor(agent, cwd, hookOpts);
          if (plan.changed && !dryRun) plan.write();
          return { agent, label: AGENT_LABELS[agent], file: rel(plan.file), status: plan.changed ? 'added' : 'configured', events: plan.added } as AgentHookStep;
        });
        result.agents = { source: selection.source, steps };
      } catch (error) {
        result.agents = { source: selection.source, steps: [], error: error instanceof Error ? error.message : String(error) };
        result.incomplete = true;
      }
    }
  }

  if (result.agents.steps.length > 0 && !dryRun) {
    result.hookTest = (opts.testHook ?? testHook)(cwd);
    if (!result.hookTest.ok) result.incomplete = true;
  }

  // 3. Git hook
  if (opts.gitHook !== false) {
    try {
      result.gitHook = installGitHook(cwd, { manager: opts.manager, dryRun });
    } catch (error) {
      result.gitHook = { manager: opts.manager ?? 'git', command: '', status: 'error', error: error instanceof Error ? error.message : String(error) };
    }
  }

  // 4. Agent config (read-only)
  const report = scanAgentConfig({ root: cwd });
  result.agentConfig = {
    files: report.files.length,
    errors: report.errorCount,
    warnings: report.warningCount,
    unpinnedServers: report.servers.filter((s) => s.pinned === false).length,
  };

  return result;
}

// ─── Output ───────────────────────────────────────────────────────────────────

const OK = chalk.green('✔');
const WARN = chalk.yellow('⚠');
const FAIL = chalk.red('✖');
const SKIP = chalk.gray('–');

function row(icon: string, label: string, text: string): void {
  log.print(`  ${icon}  ${chalk.bold(label.padEnd(13))} ${text}`);
}

export function printProtectResult(result: ProtectResult): void {
  const would = (done: string, pending: string): string => (result.dryRun ? pending : done);

  // Install
  const inst = result.install;
  const names = (inst.packages ?? [PACKAGE_NAME]).join(', ');
  if (inst.status === 'present') row(OK, 'Installed', chalk.gray(`${PACKAGE_NAME} already in node_modules`));
  else if (inst.status === 'installed') row(OK, 'Installed', `${names} ${chalk.gray(`(${inst.manager ?? 'npm'}, devDependencies)`)}`);
  else if (inst.status === 'would-install') row(WARN, 'Install', `would run ${chalk.cyan(inst.command ?? '')}`);
  else if (inst.status === 'skipped') row(SKIP, 'Install', chalk.gray(`skipped (--no-install); missing ${names}`));
  else row(FAIL, 'Install', chalk.red(inst.error ?? 'failed'));
  if (inst.packages?.includes(TS_PARSER) && inst.status !== 'installed' && inst.status !== 'would-install') {
    log.print(`     ${chalk.gray(`TypeScript files cannot be checked until ${TS_PARSER} is installed.`)}`);
  }

  // Agent hooks
  if (result.agents.error) row(result.agents.error.startsWith('Skipped') ? SKIP : FAIL, 'Agent hooks', result.agents.error);
  else if (result.agents.source === 'skipped') row(SKIP, 'Agent hooks', chalk.gray('skipped'));
  for (const step of result.agents.steps) {
    const text = step.status === 'configured'
      ? chalk.gray(`${step.label}: already configured (${step.file})`)
      : `${step.label} → ${step.file} ${chalk.gray(`(${would('added', 'would add')} ${step.events.join(', ')})`)}`;
    row(OK, 'Agent hooks', text);
  }
  if (result.hookTest?.ok) row(OK, 'Tested', `the hook caught a sample problem ${chalk.gray(`(${(result.hookTest.ms / 1000).toFixed(1)} s)`)}`);
  else if (result.hookTest) row(FAIL, 'Tested', `the hook did not report a sample problem. Run ${chalk.cyan('npx ai-guard doctor')}`);
  if (result.agents.steps.some((s) => s.agent === 'codex')) log.print(`     ${chalk.gray(`Codex runs new hooks only after you approve them once: open Codex and run ${chalk.cyan('/hooks')}`)}`);
  if (result.agents.source === 'default') {
    log.print(`     ${chalk.gray(`No agent detected, so Claude Code was set up. Others: ${chalk.cyan('ai-guard protect --agent cursor,codex')}`)}`);
  }

  // Git hook
  const git = result.gitHook;
  if (git.status === 'skipped') row(SKIP, 'Git hook', chalk.gray('skipped'));
  else if (git.status === 'configured') row(OK, 'Git hook', chalk.gray(`already configured (${git.file})`));
  else if (git.status === 'added') {
    row(OK, 'Git hook', `${git.file} ${chalk.gray(`(${would('pre-commit gate added', 'would add pre-commit gate')})`)}`);
    if (git.localOnly) log.print(`     ${chalk.gray('.git/hooks is local to this clone. Use husky or lefthook to share the hook with your team.')}`);
    if (git.followUp) log.print(`     ${chalk.gray(`Then run ${chalk.cyan(git.followUp)}`)}`);
  } else if (git.status === 'manual') {
    row(WARN, 'Git hook', `add this to ${git.file}:`);
    log.print(chalk.cyan((git.snippet ?? '').replace(/^/gm, '     ')));
  } else row(FAIL, 'Git hook', chalk.red(git.error ?? 'failed'));

  // Agent config
  const cfg = result.agentConfig;
  if (cfg.files === 0) row(OK, 'Agent config', chalk.gray('no agent instruction or MCP files to check'));
  else if (cfg.errors + cfg.warnings === 0) row(OK, 'Agent config', `${cfg.files} file${cfg.files !== 1 ? 's' : ''} clean`);
  else {
    const parts = [cfg.errors > 0 ? chalk.red(`${cfg.errors} error${cfg.errors !== 1 ? 's' : ''}`) : '', cfg.warnings > 0 ? chalk.yellow(`${cfg.warnings} warning${cfg.warnings !== 1 ? 's' : ''}`) : ''].filter(Boolean);
    row(cfg.errors > 0 ? FAIL : WARN, 'Agent config', `${parts.join(', ')} in ${cfg.files} file${cfg.files !== 1 ? 's' : ''} ${chalk.gray('→')} ${chalk.cyan('ai-guard scan-agent-config')}`);
  }
  log.blank();

  // What it means
  const hooked = result.agents.steps.map((s) => s.label);
  const gitOn = git.status === 'added' || git.status === 'configured';
  if (hooked.length > 0 || gitOn) {
    log.section(result.dryRun ? 'After this runs' : 'Now protected');
    if (hooked.length > 0) {
      const live = result.agents.steps.filter((s) => s.agent !== 'cursor').map((s) => s.label);
      if (live.length > 0) log.print(`    • ${live.join(', ')}: every edit is checked and findings go straight back to the agent`);
      if (hooked.includes(AGENT_LABELS.cursor)) log.print('    • Cursor: the agent gets the findings before it finishes (Cursor hooks cannot answer edits)');
      log.print('    • The agent cannot finish with skipped, deleted or weakened tests, or loosened checks');
      log.print('    • Commands that skip Git hooks (--no-verify, HUSKY=0) need your confirmation');
    }
    if (gitOn) log.print('    • Every commit is checked for placeholder code, weakened tests and leaked secrets');
    log.blank();
  }
  if (result.dryRun) log.print(`  ${chalk.yellow('Dry run: no files written, nothing installed.')}`);
  else if (!result.incomplete) {
    log.print(`  ${chalk.gray('Next:')} ${chalk.cyan('npx ai-guard run')} ${chalk.gray('to scan the existing code,')} ${chalk.cyan('npx ai-guard init-context')} ${chalk.gray('to teach agents the rules')}`);
  }
  log.blank();
}

// ─── Command ──────────────────────────────────────────────────────────────────

export function registerProtectCommand(program: Command): void {
  program
    .command('protect')
    .description('Set up everything in one step: install AI Guard, add hooks for Claude Code, Cursor and Codex, add a pre-commit gate, and check agent config')
    .option('--agent <list>', `Agents to configure: ${AGENTS.join(', ')}, or all (default: detected; Claude Code when none is found)`)
    .option('--manager <name>', 'Git hook manager: husky | lefthook | simple-git-hooks | pre-commit | git (default: detected)')
    .option('--check-installs', 'Also check npm and PyPI packages before agents install them (uses the npm registry and PyPI)')
    .option('--no-install', `Do not install ${PACKAGE_NAME}`)
    .option('--no-agent-hooks', 'Skip the coding-agent hooks')
    .option('--no-git-hook', 'Skip the pre-commit gate')
    .option('--remove', 'Take the agent hooks and the pre-commit gate out again (the package stays installed)')
    .option('--dry-run', 'Show what would change without writing files or installing')
    .option('--json', 'Print the result as JSON')
    .action((opts: { agent?: string; manager?: string; checkInstalls?: boolean; install?: boolean; agentHooks?: boolean; gitHook?: boolean; remove?: boolean; dryRun?: boolean; json?: boolean }) => {
      const managers: HookManager[] = ['husky', 'lefthook', 'simple-git-hooks', 'pre-commit', 'git'];
      if (opts.manager !== undefined && !managers.includes(opts.manager as HookManager)) {
        log.error(`Unknown --manager '${opts.manager}'. Use ${managers.join(', ')}.`);
        process.exit(2);
        return;
      }
      const cwd = process.cwd();
      if (opts.remove) {
        const agents = opts.agent === undefined ? undefined : parseAgentList(opts.agent, cwd);
        if (typeof agents === 'string') {
          log.error(agents);
          process.exit(2);
          return;
        }
        // Naming agents means "only these": the shared pre-commit gate stays.
        const removed = unprotect(cwd, { agents, gitHook: opts.gitHook !== false && agents === undefined, dryRun: opts.dryRun });
        if (opts.json) process.stdout.write(`${JSON.stringify(removed, null, 2)}\n`);
        else {
          log.banner('AI GUARD × PROTECT');
          printUnprotectResult(removed);
        }
        process.exit(removed.gitHook.some((h) => h.status === 'manual') ? 1 : 0);
        return;
      }
      if (!opts.json) {
        log.banner('AI GUARD × PROTECT');
        const missing = missingPackages(cwd);
        if (missing.length > 0 && opts.install !== false && !opts.dryRun && fs.existsSync(path.join(cwd, 'package.json'))) {
          log.info(`Installing ${missing.join(', ')}…`);
          log.blank();
        }
      }
      const result = protect(cwd, {
        agent: opts.agent,
        manager: opts.manager as HookManager | undefined,
        dryRun: opts.dryRun,
        install: opts.install,
        agentHooks: opts.agentHooks,
        gitHook: opts.gitHook,
        checkInstalls: opts.checkInstalls,
      });
      if (opts.json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      else printProtectResult(result);
      process.exit(result.incomplete ? 1 : 0);
    });
}
