import { Command } from 'commander';
import fs from 'fs';
import path from 'path';
import { registerRunCommand } from './commands/run.js';
import { registerChangedCommand } from './commands/changed.js';
import { registerInitCommand } from './commands/init.js';
import { registerDoctorCommand } from './commands/doctor.js';
import { registerPresetCommand } from './commands/preset.js';
import { registerIgnoreCommand } from './commands/ignore.js';
import { registerBaselineCommand } from './commands/baseline.js';
import { registerInitContextCommand } from './commands/init-context.js';
import { registerReportCommand } from './commands/report.js';
import { registerInitClaudeCommand } from './commands/init-claude.js';
import { registerClaudeHookCommand } from './commands/claude-hook.js';
import { registerIntegrityCommand } from './commands/integrity.js';
import { registerScanAgentConfigCommand } from './commands/scan-agent-config.js';
import { registerDuplicatesCommand } from './commands/duplicates.js';
import { registerVerifyCommand } from './commands/verify.js';
import { registerVerifyDepsCommand } from './commands/verify-deps.js';
import { registerInitHooksCommand } from './commands/init-hooks.js';
import { registerInitGitHookCommand } from './commands/init-git-hook.js';
import { registerInitOxlintCommand } from './commands/init-oxlint.js';
import { registerProtectCommand } from './commands/protect.js';
import { registerBadgeCommand } from './commands/badge.js';
import { setupOffer } from './utils/hooks/setup-offer.js';
import { log } from './utils/logger.js';
import { parseJsonObject, stringField } from './utils/json.js';

// ─── Version resolution ───────────────────────────────────────────────────────

function getVersion(): string {
  try {
    // In the bundled CLI output, __dirname is available (CJS bundle).
    const pkgPath = path.resolve(__dirname, '../../package.json');
    return stringField(parseJsonObject(fs.readFileSync(pkgPath, 'utf-8')), 'version') ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

// ─── Program ──────────────────────────────────────────────────────────────────

const program = new Command();

program
  .name('ai-guard')
  .usage('<command> [options]')
  .description(
    'Catch the mistakes AI coding agents make: weakened tests, placeholder code,\n' +
    'invented packages and APIs, hardcoded secrets, missing auth, floating promises.\n\n' +
    'Quick start (no install needed):\n' +
    '  npx eslint-plugin-ai-guard run      Scan this project\n' +
    '  npx eslint-plugin-ai-guard protect  Set up agent hooks and a commit gate\n' +
    '  npx eslint-plugin-ai-guard verify   Check the change before you commit\n\n' +
    'Once installed in the project, `npx ai-guard <command>` works too.\n' +
    'Run `ai-guard <command> --help` for a command\'s options.',
  )
  .version(getVersion(), '-v, --version', 'Print version number')
  .helpOption('-h, --help', 'Show help')
  .addHelpText(
    'after',
    '\nFalse positive or crash? Report it: https://github.com/ai-guard-dev/eslint-plugin-ai-guard/issues/new/choose',
  );

// ─── Register commands, in help groups ────────────────────────────────────────

program.commandsGroup('Set up:');
registerProtectCommand(program);
registerInitCommand(program);
registerInitHooksCommand(program);
registerInitGitHookCommand(program);
registerInitContextCommand(program);
registerInitOxlintCommand(program);

program.commandsGroup('Scan and verify:');
registerRunCommand(program);
registerChangedCommand(program);
registerVerifyCommand(program);
registerIntegrityCommand(program);
registerDuplicatesCommand(program);
registerVerifyDepsCommand(program);
registerScanAgentConfigCommand(program);

program.commandsGroup('Reports and baselines:');
registerReportCommand(program);
registerBadgeCommand(program);
registerBaselineCommand(program);

program.commandsGroup('Maintenance:');
registerDoctorCommand(program);
registerPresetCommand(program);
registerIgnoreCommand(program);
program.helpCommand('help [command]', 'Show help for a command');

// One line each in the command list; `ai-guard <command> --help` shows the full description.
const SUMMARIES: Record<string, string> = {
  protect: 'Set up everything: agent hooks, a pre-commit gate, agent-config check',
  init: 'Add AI Guard to your ESLint config',
  'init-hooks': 'Add hooks for Claude Code, Cursor and Codex (findings after each edit)',
  'init-git-hook': 'Add a pre-commit gate that runs `verify --staged`',
  'init-context': 'Write agent instructions (CLAUDE.md, .cursorrules, Copilot)',
  'init-oxlint': 'Add AI Guard to .oxlintrc.json',
  run: 'Scan the project (no ESLint config needed)',
  changed: 'Scan only the files changed in this PR or working tree',
  verify: 'Check the current change: new findings, weakened tests, agent config',
  integrity: 'Find changes that weaken checks: skipped tests, suppressions, CI',
  duplicates: 'Find code the change copied from elsewhere in the repository',
  'verify-deps': 'Check npm and PyPI packages before installing them',
  'scan-agent-config': 'Check CLAUDE.md, AGENTS.md, skills and MCP config',
  report: 'Write an HTML report to share',
  badge: 'Write a README badge with the scan result',
  baseline: 'Record existing findings, then report only new ones',
  doctor: 'Diagnose your setup and print fixes',
  preset: 'Choose an AI Guard preset for your ESLint config',
  ignore: 'Add default ignore patterns (.next, dist, build, coverage)',
};
for (const command of program.commands) {
  const summary = SUMMARIES[command.name()];
  if (summary) command.summary(summary);
}

// Hidden: kept for existing setups. init-claude is `init-hooks --agent claude`;
// claude-hook is the entry point the installed hooks call.
registerInitClaudeCommand(program);
registerClaudeHookCommand(program);

// ─── Setup offer ──────────────────────────────────────────────────────────────

const OFFER_AFTER = new Set(['run', 'changed', 'verify', 'integrity', 'verify-deps', 'scan-agent-config']);

// When an agent runs a check itself, tell it the automatic checks exist. stderr,
// and never next to machine-readable output. Commands end with process.exit().
program.hook('preAction', (_program, command) => {
  const { json, sarif, sarifOutput } = command.opts<{ json?: boolean; sarif?: boolean; sarifOutput?: string }>();
  if (!OFFER_AFTER.has(command.name()) || json || sarif || sarifOutput) return;
  process.once('exit', () => {
    const offer = setupOffer({ cwd: process.cwd() });
    if (offer) process.stderr.write(`\n${offer}\n`);
  });
});

// ─── Global error handling ────────────────────────────────────────────────────

program.configureOutput({
  writeErr(str) {
    // Strip commander's default "error: " prefix for cleaner output
    const cleaned = str.replace(/^error:\s*/i, '').trim();
    log.error(cleaned);
  },
});

process.on('unhandledRejection', (reason: unknown) => {
  const msg =
    reason instanceof Error ? reason.message : String(reason);
  log.error(`Unexpected error: ${msg}`);
  log.info('If this looks like a bug, please report it at:');
  log.info('  https://github.com/ai-guard-dev/eslint-plugin-ai-guard/issues');
  process.exit(1);
});

process.on('SIGINT', () => {
  log.blank();
  log.info('Cancelled.');
  process.exit(0);
});

// ─── Parse args ───────────────────────────────────────────────────────────────

program.parseAsync(process.argv).catch((err: unknown) => {
  const msg = err instanceof Error ? err.message : String(err);
  log.error(msg);
  process.exit(1);
});
