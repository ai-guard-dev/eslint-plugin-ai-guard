import type { Command } from 'commander';
import chalk from 'chalk';
import path from 'path';
import fs from 'fs';
import { log } from '../utils/logger.js';
import { AGENT_RULES } from '../../src/configs/agent.js';
import { isJsonObject } from '../utils/json.js';

// ─── Types ────────────────────────────────────────────────────────────────────

interface ClaudeHookEntry {
  type: string;
  command: string;
}

interface ClaudeHookMatcher {
  /** Omitted for events without matcher support (Stop, SessionStart). */
  matcher?: string;
  hooks: ClaudeHookEntry[];
}

type HookEvent = 'PostToolUse' | 'Stop' | 'SessionStart' | 'PreToolUse';

interface ClaudeSettings {
  hooks?: {
    PostToolUse?: ClaudeHookMatcher[];
    Stop?: ClaudeHookMatcher[];
    SessionStart?: ClaudeHookMatcher[];
    PreToolUse?: ClaudeHookMatcher[];
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export interface MergeOptions {
  /** Register the Stop (final integrity check) and SessionStart (base snapshot) hooks. Default true. */
  stopHook?: boolean;
  /** Register the PreToolUse Bash guard against `--no-verify` / `HUSKY=0`. Default true. */
  bashGuard?: boolean;
  /** Check the npm packages in install commands before they run (network). Default false. */
  checkInstalls?: boolean;
}

// ─── Constants ────────────────────────────────────────────────────────────────

/**
 * Fast hook entry point. Claude Code fills in ${CLAUDE_PROJECT_DIR}, so the hook
 * is found when Claude works in a subfolder or a worktree; and node runs it
 * directly, without the shell wrapper in node_modules/.bin.
 */
const AI_GUARD_HOOK_COMMAND = 'node "${CLAUDE_PROJECT_DIR}/node_modules/eslint-plugin-ai-guard/dist/cli/hook.js" --agent claude';
const AI_GUARD_HOOK_MATCHER = 'Edit|MultiEdit|Write';
/** Matcher written by AI Guard ≤ 1.4.1; still recognized when merging. */
const LEGACY_HOOK_MATCHER = 'Edit|Write';
const BASH_MATCHER = 'Bash';
/** Claude Code runs commands through its PowerShell tool too, mostly on Windows. */
const COMMAND_MATCHER = 'Bash|PowerShell';
const CHECK_INSTALLS_FLAG = '--check-installs';
const SETTINGS_DIR = '.claude';
const SETTINGS_FILE = 'settings.json';
const SETTINGS_LOCAL_FILE = 'settings.local.json';

// ─── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Check if a hook entry is an AI Guard hook.
 */
function isAiGuardHook(hook: ClaudeHookEntry): boolean {
  return (
    hook.type === 'command' &&
    typeof hook.command === 'string' &&
    // hook.js (current), ai-guard-hook (1.4.8 to 1.4.13) or 'ai-guard claude-hook' (written by 1.4.x).
    (hook.command.includes('ai-guard-hook') || hook.command.includes('eslint-plugin-ai-guard/dist/cli/hook.js') || (hook.command.includes('ai-guard') && hook.command.includes('claude-hook')))
  );
}

/**
 * Check if a matcher block already contains an AI Guard hook.
 */
function matcherHasAiGuard(matcher: ClaudeHookMatcher): boolean {
  return Array.isArray(matcher.hooks) && matcher.hooks.some(isAiGuardHook);
}

/**
 * Read and parse Claude settings JSON. Returns null if file doesn't exist.
 * Throws on malformed JSON with a helpful message.
 */
export function readClaudeSettings(settingsPath: string): ClaudeSettings | null {
  if (!fs.existsSync(settingsPath)) {
    return null;
  }

  const raw = fs.readFileSync(settingsPath, 'utf-8').trim();
  if (raw === '') {
    return {};
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Failed to parse ${settingsPath}: ${msg}\n` +
      'Fix the JSON syntax or remove the file, then re-run this command.',
    );
  }
  if (!isJsonObject(parsed)) {
    throw new Error(`${settingsPath} must contain a JSON object. Fix it or remove the file, then re-run this command.`);
  }
  return parsed as ClaudeSettings;
}

/**
 * Write Claude settings JSON with readable formatting.
 */
export function writeClaudeSettings(
  settingsPath: string,
  settings: ClaudeSettings,
): void {
  const dir = path.dirname(settingsPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + '\n', 'utf-8');
}

function addHook(
  hooks: NonNullable<ClaudeSettings['hooks']>,
  event: HookEvent,
  matcher: string | undefined,
  alsoAccept: string[] = [],
  command: string = AI_GUARD_HOOK_COMMAND,
): boolean {
  const list = Array.isArray(hooks[event]) ? hooks[event] as ClaudeHookMatcher[] : [];
  hooks[event] = list;
  // Already installed under any matcher: leave the user's configuration alone.
  if (list.some(matcherHasAiGuard)) return false;
  const entry: ClaudeHookEntry = { type: 'command', command };
  const target = list.find((m) => (matcher === undefined ? m.matcher === undefined : m.matcher === matcher || alsoAccept.includes(m.matcher ?? '')));
  if (target) {
    if (!Array.isArray(target.hooks)) target.hooks = [];
    target.hooks.push(entry);
  } else {
    list.push(matcher === undefined ? { hooks: [entry] } : { matcher, hooks: [entry] });
  }
  return true;
}

/**
 * Merge the AI Guard hooks into existing settings:
 *  - PostToolUse (Edit|MultiEdit|Write): lint + per-file integrity feedback
 *  - SessionStart + Stop: integrity base snapshot and final check
 *  - PreToolUse (Bash|PowerShell): confirm commands that skip Git hooks
 * Returns { settings, changed, added } where `added` lists the events added.
 */
export function mergeAiGuardHook(
  settings: ClaudeSettings,
  options: MergeOptions = {},
): { settings: ClaudeSettings; changed: boolean; added: HookEvent[] } {
  // Deep-clone to avoid mutation
  const result: ClaudeSettings = JSON.parse(JSON.stringify(settings));
  if (!result.hooks || typeof result.hooks !== 'object') {
    result.hooks = {};
  }
  const hooks = result.hooks;
  const added: HookEvent[] = [];
  if (addHook(hooks, 'PostToolUse', AI_GUARD_HOOK_MATCHER, [LEGACY_HOOK_MATCHER])) added.push('PostToolUse');
  if (options.stopHook !== false) {
    if (addHook(hooks, 'SessionStart', undefined)) added.push('SessionStart');
    if (addHook(hooks, 'Stop', undefined)) added.push('Stop');
  }
  if (options.bashGuard !== false || options.checkInstalls === true) {
    const flags = `${options.bashGuard === false ? ' --bash-guard off' : ''}${options.checkInstalls ? ` ${CHECK_INSTALLS_FLAG}` : ''}`;
    if (addHook(hooks, 'PreToolUse', COMMAND_MATCHER, [], AI_GUARD_HOOK_COMMAND + flags)) added.push('PreToolUse');
    else {
      const covered = coverPowerShell(hooks);
      const enabled = options.checkInstalls === true && enableInstallCheck(hooks);
      if (covered || enabled) added.push('PreToolUse');
    }
  }
  return { settings: result, changed: added.length > 0, added };
}

/** Take AI Guard's hooks out, leaving every other hook and setting as it is. */
export function removeAiGuardHooks(settings: ClaudeSettings): { settings: ClaudeSettings; removed: string[] } {
  const result = structuredClone(settings);
  const removed: string[] = [];
  for (const [event, value] of Object.entries(result.hooks ?? {})) {
    if (!Array.isArray(value)) continue;
    const groups = value as ClaudeHookMatcher[];
    if (!groups.some(matcherHasAiGuard)) continue;
    removed.push(event);
    const kept = groups
      .map((g) => (matcherHasAiGuard(g) ? { ...g, hooks: g.hooks.filter((h) => !isAiGuardHook(h)) } : g))
      .filter((g) => !Array.isArray(g.hooks) || g.hooks.length > 0);
    if (kept.length > 0) result.hooks![event] = kept;
    else delete result.hooks![event];
  }
  if (removed.length > 0 && Object.keys(result.hooks ?? {}).length === 0) delete result.hooks;
  return { settings: result, removed };
}

/**
 * Setups written up to 1.4.14 watch only the Bash tool. Other hooks in the same
 * group keep their matcher; a matcher the user chose themselves is left alone.
 */
function coverPowerShell(hooks: NonNullable<ClaudeSettings['hooks']>): boolean {
  const groups = (hooks.PreToolUse ?? []) as ClaudeHookMatcher[];
  const group = groups.find((g) => g.matcher === BASH_MATCHER && matcherHasAiGuard(g));
  if (!group) return false;
  const others = group.hooks.filter((h) => !isAiGuardHook(h));
  if (others.length === 0) {
    group.matcher = COMMAND_MATCHER;
  } else {
    groups.push({ matcher: COMMAND_MATCHER, hooks: group.hooks.filter(isAiGuardHook) });
    group.hooks = others;
  }
  return true;
}

/** Turn on the install check in an AI Guard PreToolUse hook that is already configured. */
function enableInstallCheck(hooks: NonNullable<ClaudeSettings['hooks']>): boolean {
  let changed = false;
  for (const matcher of (hooks.PreToolUse ?? []) as ClaudeHookMatcher[]) {
    for (const hook of Array.isArray(matcher.hooks) ? matcher.hooks : []) {
      if (isAiGuardHook(hook) && !hook.command.includes(CHECK_INSTALLS_FLAG)) {
        hook.command = `${hook.command} ${CHECK_INSTALLS_FLAG}`;
        changed = true;
      }
    }
  }
  return changed;
}

// ─── Command registration ─────────────────────────────────────────────────────

export function registerInitClaudeCommand(program: Command): void {
  program
    // Kept for existing scripts and docs; hidden from help. `init-hooks --agent claude` does the same.
    .command('init-claude', { hidden: true })
    .description('Deprecated: use `ai-guard init-hooks --agent claude`. Configures Claude Code hooks for AI Guard')
    .option('--dry-run', 'Preview what would change without writing any files')
    .option('--local', 'Write to .claude/settings.local.json instead of settings.json')
    .option('--no-stop-hook', 'Do not register the SessionStart/Stop check-integrity hooks')
    .option('--no-bash-guard', 'Do not register the PreToolUse guard for `git commit --no-verify` / `HUSKY=0`')
    .option('--check-installs', 'Also check the packages in install commands (npm, pnpm, yarn, bun, npx; pip, uv, uvx, pipx, Poetry, PDM, Pipenv, Rye) against npm or PyPI before they run')
    .action((opts: { dryRun?: boolean; local?: boolean; stopHook?: boolean; bashGuard?: boolean; checkInstalls?: boolean }) => {
      const cwd = process.cwd();
      const isDryRun = opts.dryRun === true;
      const useLocal = opts.local === true;

      const settingsFileName = useLocal ? SETTINGS_LOCAL_FILE : SETTINGS_FILE;
      const settingsPath = path.join(cwd, SETTINGS_DIR, settingsFileName);
      const relPath = path.join(SETTINGS_DIR, settingsFileName);

      log.banner('AI GUARD × CLAUDE CODE');
      log.info(`${chalk.cyan('init-claude')} is now part of ${chalk.cyan('ai-guard init-hooks --agent claude')}; it keeps working.`);

      if (isDryRun) {
        log.print(`  ${chalk.yellow('⚑  DRY RUN — no files will be written')}`);
        log.blank();
      }

      // ── Step 1: Check for local AI Guard binary ────────────────────────────

      log.section('Prerequisites');

      const localBin = path.join(cwd, 'node_modules', '.bin', 'ai-guard');
      const localBinCmd = path.join(cwd, 'node_modules', '.bin', 'ai-guard.cmd');
      const hasLocalBin = fs.existsSync(localBin) || fs.existsSync(localBinCmd);

      if (hasLocalBin) {
        log.success('AI Guard binary found in node_modules');
      } else {
        log.warn('AI Guard binary not found in node_modules/.bin/');
        log.blank();
        log.print(`  ${chalk.bold('Install it first:')}`);
        log.print(`    ${chalk.cyan('npm install --save-dev eslint-plugin-ai-guard')}`);
        log.blank();
        log.print(`  Then re-run ${chalk.cyan('ai-guard init-claude')}`);
        log.blank();
        process.exit(1);
        return;
      }

      // ── Step 2: Read existing settings ─────────────────────────────────────

      log.section('Configuration');

      let existingSettings: ClaudeSettings;

      try {
        const parsed = readClaudeSettings(settingsPath);
        if (parsed !== null) {
          existingSettings = parsed;
          log.info(`Found existing ${chalk.white(relPath)}`);
        } else {
          existingSettings = {};
          log.info(`No existing ${chalk.white(relPath)} — will create one`);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        log.error(msg);
        log.blank();
        process.exit(1);
        return;
      }

      // ── Step 3: Merge hook ──────────────────────────────────────────────────

      const { settings: merged, changed, added } = mergeAiGuardHook(existingSettings, {
        stopHook: opts.stopHook !== false,
        bashGuard: opts.bashGuard !== false,
        checkInstalls: opts.checkInstalls === true,
      });

      if (!changed) {
        log.success('AI Guard hooks are already configured');
        log.blank();
        log.print(`  ${chalk.gray('No changes needed. The hook is already present in')} ${chalk.white(relPath)}`);
        log.blank();
        process.exit(0);
        return;
      }

      // ── Step 4: Write settings ─────────────────────────────────────────────

      if (isDryRun) {
        log.print(`  ${chalk.gray('[dry-run] would write:')} ${chalk.white(relPath)}`);
        log.blank();
        log.print(chalk.gray('─── Preview ─────────────────────────────────────────────'));
        log.blank();
        const preview = JSON.stringify(merged, null, 2);
        for (const line of preview.split('\n')) {
          log.print(chalk.gray(`  ${line}`));
        }
        log.blank();
        log.print(`  ${chalk.yellow('Dry run complete — no files written.')}`);
        log.print(`  Re-run without ${chalk.cyan('--dry-run')} to apply.`);
        log.blank();
        process.exit(0);
        return;
      }

      writeClaudeSettings(settingsPath, merged);
      log.success(`Wrote ${chalk.white(relPath)}`);

      // ── Step 5: Summary ────────────────────────────────────────────────────

      log.section('Setup Complete');
      log.blank();
      log.print(`  ${chalk.green('✔')}  ${chalk.bold('Hooks added:')} ${chalk.cyan(added.join(', '))}`);
      log.print(`  ${chalk.green('✔')}  ${chalk.bold('Command:')} ${chalk.cyan(AI_GUARD_HOOK_COMMAND)}`);
      log.print(`  ${chalk.green('✔')}  ${chalk.bold('Settings:')} ${chalk.cyan(relPath)}`);
      log.blank();
      log.info('PostToolUse: after Claude edits a file, findings and weakened checks are sent back to Claude.');
      if (opts.stopHook !== false) log.info('Stop: before Claude finishes, newly weakened checks (skips, suppressions, config downgrades) and problems the session introduced (placeholder code, agent-config issues) block once.');
      if (opts.bashGuard !== false) log.info('PreToolUse: commands that skip Git hooks (--no-verify, HUSKY=0) ask for confirmation.');
      if (opts.checkInstalls === true) log.info('PreToolUse: packages in install commands are checked on npm or PyPI first. Missing names are blocked; suspicious packages ask you.');
      log.blank();
      log.print(`  ${chalk.gray('Rules on every edit (agent preset):')}`);
      for (const rule of Object.keys(AGENT_RULES)) {
        log.print(`    ${chalk.yellow('•')} ${rule.replace('ai-guard/', '')}`);
      }
      log.blank();
      log.info(`To remove: delete the AI Guard hook entry from ${chalk.cyan(relPath)}`);
      log.blank();
    });
}
