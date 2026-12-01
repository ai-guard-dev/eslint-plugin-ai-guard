/**
 * badge.ts — ai-guard badge command.
 *
 * Scans the project and writes a shields.io endpoint file
 * (https://shields.io/badges/endpoint-badge) with the result, then prints the
 * README snippet that displays it. No server and no telemetry: the badge reads
 * the committed file from the repository.
 *
 * Usage:
 *   ai-guard badge                         # scan, write .github/ai-guard-badge.json
 *   ai-guard badge --preset strict
 *   ai-guard badge --output docs/badge.json
 *   ai-guard badge --json                  # print the endpoint JSON only
 */

import type { Command } from 'commander';
import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';
import chalk from 'chalk';
import { runEslint, type Preset, type RunResult } from '../utils/eslint-runner.js';
import { log } from '../utils/logger.js';

export const DEFAULT_BADGE_PATH = '.github/ai-guard-badge.json';
export const BADGE_LINK = 'https://github.com/ai-guard-dev/eslint-plugin-ai-guard';
export const STATIC_BADGE_URL = 'https://img.shields.io/badge/AI%20Guard-enabled-0284c7';

/** The shields.io endpoint schema (version 1). */
export interface BadgeEndpoint {
  schemaVersion: 1;
  label: string;
  message: string;
  color: string;
  cacheSeconds: number;
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * Builds the badge from a scan. The message states what the scan found, so
 * the badge never claims more than it measured: errors first, then warnings,
 * then files that could not be parsed, and "passing" only when every file was
 * parsed and nothing was found.
 */
export function buildBadge(
  result: Pick<RunResult, 'totalErrors' | 'totalWarnings'> & { parserErrors: readonly unknown[] },
  preset: Preset,
): BadgeEndpoint {
  const label = preset === 'recommended' ? 'AI Guard' : `AI Guard (${preset})`;
  if (result.totalErrors > 0) {
    return { schemaVersion: 1, label, message: plural(result.totalErrors, 'error'), color: 'red', cacheSeconds: 3600 };
  }
  if (result.totalWarnings > 0) {
    return { schemaVersion: 1, label, message: plural(result.totalWarnings, 'warning'), color: 'yellow', cacheSeconds: 3600 };
  }
  if (result.parserErrors.length > 0) {
    return { schemaVersion: 1, label, message: `${plural(result.parserErrors.length, 'file')} not parsed`, color: 'lightgrey', cacheSeconds: 3600 };
  }
  return { schemaVersion: 1, label, message: 'passing', color: 'brightgreen', cacheSeconds: 3600 };
}

/** `owner/repo` from a GitHub remote URL (https or ssh), or null. */
export function parseGitHubRemote(url: string): string | null {
  const match = /github\.com[/:]([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(url.trim());
  return match ? `${match[1]}/${match[2]}` : null;
}

function git(cwd: string, args: string[]): string | null {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    // Not a Git repository or no such remote: the caller prints the generic snippet.
    return null;
  }
}

/** Default branch from origin/HEAD, falling back to the current branch (works before the first commit), then `main`. */
function defaultBranch(cwd: string): string {
  const head = git(cwd, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']);
  if (head) return head.replace(/^origin\//, '');
  return git(cwd, ['symbolic-ref', '--quiet', '--short', 'HEAD']) || 'main';
}

/** README markdown for a badge served from `badgePath` in `repo` on `branch`. */
export function badgeMarkdown(repo: string, branch: string, badgePath: string): string {
  const raw = `https://raw.githubusercontent.com/${repo}/${branch}/${badgePath.replace(/\\/g, '/').replace(/^\.\//, '')}`;
  return `[![AI Guard](https://img.shields.io/endpoint?url=${encodeURIComponent(raw)})](${BADGE_LINK})`;
}

export function registerBadgeCommand(program: Command): void {
  program
    .command('badge')
    .description('Scan the project and write a README badge (shields.io endpoint file) with the result')
    .option('--path <dir>', 'Directory to scan', '.')
    .option('--preset <name>', 'Rule preset: recommended (default) | strict | security | agent', 'recommended')
    .option('--output <file>', 'Where to write the endpoint file', DEFAULT_BADGE_PATH)
    .option('--json', 'Print the endpoint JSON to stdout instead of writing the file')
    .action(async (opts: { path: string; preset: string; output: string; json?: boolean }) => {
      if (!['recommended', 'strict', 'security', 'agent'].includes(opts.preset)) {
        log.error(`Unknown preset '${opts.preset}'. Valid presets: recommended, strict, security, agent`);
        process.exit(1);
        return;
      }
      const preset = opts.preset as Preset;

      let result: RunResult;
      try {
        result = await runEslint({ preset, targetPath: opts.path });
      } catch (err: unknown) {
        log.error(`Scan failed: ${err instanceof Error ? err.message : String(err)}`);
        process.exit(1);
        return;
      }
      // A badge that says "passing" must mean files were checked.
      if (result.filesScanned === 0) {
        log.error('No JavaScript or TypeScript file was scanned, so no badge was written. Run `ai-guard run` to see why.');
        process.exit(1);
        return;
      }

      const badge = buildBadge(result, preset);
      const json = JSON.stringify(badge, null, 2) + '\n';
      if (opts.json) {
        process.stdout.write(json);
        return;
      }

      const cwd = process.cwd();
      const outFile = path.resolve(cwd, opts.output);
      fs.mkdirSync(path.dirname(outFile), { recursive: true });
      fs.writeFileSync(outFile, json, 'utf8');
      const relOut = path.relative(cwd, outFile).replace(/\\/g, '/');

      log.blank();
      log.print(`  ${chalk.bold(`${badge.label}: ${badge.message}`)}  (${plural(result.filesScanned, 'file')} scanned)`);
      if (result.parserErrors.length > 0) {
        log.warn(`${plural(result.parserErrors.length, 'file')} not parsed, so not checked. Run \`ai-guard run\` to see which.`);
      }
      log.print(`  Wrote ${chalk.cyan(relOut)}. Commit it; the badge reads it from your repository.`);
      log.blank();

      const remote = git(cwd, ['remote', 'get-url', 'origin']);
      const repo = remote ? parseGitHubRemote(remote) : null;
      const branch = defaultBranch(cwd);
      if (repo) {
        log.print(`  ${chalk.bold('Add to your README:')}`);
        log.blank();
        log.print(`  ${badgeMarkdown(repo, branch, relOut)}`);
      } else {
        log.print(`  ${chalk.bold('No GitHub remote found.')} Serve ${relOut} at a public URL and use:`);
        log.blank();
        log.print('  [![AI Guard](https://img.shields.io/endpoint?url=<public URL of the file>)](' + BADGE_LINK + ')');
      }
      log.blank();
      log.print(`  Or a static badge that shows the project uses AI Guard:`);
      log.print(`  [![AI Guard](${STATIC_BADGE_URL})](${BADGE_LINK})`);
      log.blank();
      log.print(`  To keep it current, run ${chalk.cyan('ai-guard badge')} in CI on pushes to your default branch`);
      log.print(`  and commit the file when it changes (see docs/cli/badge.md).`);
      log.blank();
    });
}
