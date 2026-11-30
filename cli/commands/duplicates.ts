/**
 * duplicates.ts — ai-guard duplicates command.
 *
 * Reports code a change copied from elsewhere in the repository (or within
 * itself): copies with renamed variables and changed literals included.
 *
 * Usage:
 *   ai-guard duplicates                  # uncommitted changes vs HEAD
 *   ai-guard duplicates --base main      # a branch vs its merge-base with main (PRs)
 *   ai-guard duplicates --staged         # what is about to be committed
 *   ai-guard duplicates --all            # every clone in the repository (an audit)
 *   ai-guard duplicates --json | --sarif
 */

import type { Command } from 'commander';
import fs from 'fs';
import path from 'path';
import chalk from 'chalk';
import { log } from '../utils/logger.js';
import { findDuplicates, describeClone, type DuplicateReport } from '../utils/clones/run.js';
import { DEFAULT_CLONE_OPTIONS } from '../utils/clones/detect.js';
import { isSafeGitRef } from '../utils/change-set.js';
import { buildSarifLog, sarifToJson } from '../utils/sarif.js';
import { emitGitHubAnnotations } from '../utils/github-summary.js';
import { isGitHubActions } from '../utils/git-diff.js';
import { PKG_VERSION } from '../utils/version.js';
import type { RunResult, FileResult } from '../utils/eslint-runner.js';

/** Code Scanning slot for this scan, separate from the main "ai-guard" slot. */
export const DUPLICATES_AUTOMATION_ID = 'ai-guard-duplicates';
export const DUPLICATE_RULE_ID = 'ai-guard/duplicates/new-duplicate';

/** Adapts the report to the RunResult shape used by SARIF and GitHub annotations. */
export function duplicatesToRunResult(report: DuplicateReport): RunResult {
  const byFile = new Map<string, FileResult>();
  for (const finding of report.findings) {
    const filePath = path.join(report.root, finding.location.file);
    let file = byFile.get(filePath);
    if (!file) {
      file = { filePath, issues: [], errorCount: 0, warningCount: 0 };
      byFile.set(filePath, file);
    }
    file.issues.push({ ruleId: DUPLICATE_RULE_ID, severity: 1, message: describeClone(finding), line: finding.location.startLine, column: 1, endLine: finding.location.endLine });
    file.warningCount++;
  }
  const files = [...byFile.values()];
  return {
    files,
    totalErrors: 0,
    totalWarnings: report.findings.length,
    totalIssues: report.findings.length,
    filesScanned: report.filesIndexed,
    ruleBreakdown: new Map(report.findings.length > 0 ? [[DUPLICATE_RULE_ID, report.findings.length]] : []),
    topFiles: files.map((f) => ({ path: f.filePath, count: f.issues.length })).sort((a, b) => b.count - a.count).slice(0, 5),
    durationMs: report.durationMs,
    ecosystemIssues: [],
    parserErrors: [],
    ignoredFiles: [],
    tsParserAvailable: true,
  };
}

export function duplicatesExitCode(report: DuplicateReport, failOn: string): number {
  if (!report.success) return 2;
  if (failOn === 'none') return 0;
  return report.findings.length > 0 ? 1 : 0;
}

function printReport(report: DuplicateReport, all: boolean): void {
  const scope = all ? 'whole repository' : `${report.changedFiles} changed file${report.changedFiles === 1 ? '' : 's'} vs ${report.base}`;
  const count = report.findings.length;
  log.print(`  ${chalk.bold('Duplicates')}  ${chalk.gray('·')}  ${scope}  ${chalk.gray('·')}  ${report.filesIndexed} files searched  ${chalk.gray('·')}  ` +
    `${count > 0 ? chalk.yellow(`${count} duplicate${count === 1 ? '' : 's'}`) : chalk.green('0 duplicates')}  ${chalk.gray('·')}  ${chalk.gray(`${report.durationMs}ms`)}`);
  log.blank();
  if (report.skipped) {
    log.info(`Skipped: ${report.skipped}.`);
    log.blank();
    return;
  }
  if (count === 0) {
    log.success(all ? 'No duplicated code found' : 'The change copies no code that already exists');
    log.blank();
    return;
  }
  let current = '';
  for (const f of report.findings) {
    if (f.location.file !== current) {
      current = f.location.file;
      log.print(`  ${chalk.white.underline(current)}`);
    }
    const where = chalk.gray(`${f.location.startLine}-${f.location.endLine}`.padEnd(10));
    log.print(`    ${where} ${chalk.yellow('warn ')}  ${describeClone(f)}`);
    for (const other of f.otherMatches.slice(0, 3)) log.print(`               ${chalk.gray(`also ${other.file}:${other.startLine}-${other.endLine}`)}`);
  }
  log.blank();
}

export function registerDuplicatesCommand(program: Command): void {
  program
    .command('duplicates')
    .description('Report code the change copied from elsewhere in the repository (renamed variables and changed literals included)')
    .option('--base <ref>', 'Compare against the merge-base with this branch (pull requests)')
    .option('--staged', 'Check only what is staged for commit')
    .option('--all', 'Report every clone in the repository, not only the change\'s')
    .option('--include-tests', 'Also check test files, fixtures, stories and mocks')
    .option('--min-tokens <n>', `Minimum clone size in normalized tokens (default ${DEFAULT_CLONE_OPTIONS.minTokens})`)
    .option('--min-lines <n>', `Minimum clone size in lines of code (default ${DEFAULT_CLONE_OPTIONS.minLines})`)
    .option('--json', 'Output the report as JSON')
    .option('--sarif', 'Output SARIF 2.1.0 (automationDetails.id "ai-guard-duplicates")')
    .option('--sarif-output <file>', 'Write SARIF to this file')
    .option('--fail-on <level>', 'Exit 1 on: warning | none (default: none; duplicates are reported, not failed)', 'none')
    .action((opts: {
      base?: string; staged?: boolean; all?: boolean; includeTests?: boolean; minTokens?: string; minLines?: string;
      json?: boolean; sarif?: boolean; sarifOutput?: string; failOn: string;
    }) => {
      if (!['warning', 'warnings', 'any', 'none'].includes(opts.failOn)) {
        log.error(`Unknown --fail-on level '${opts.failOn}'. Use warning or none.`);
        process.exit(2);
        return;
      }
      if (opts.base !== undefined && !isSafeGitRef(opts.base)) {
        log.error(`Invalid Git ref: ${opts.base}`);
        process.exit(2);
        return;
      }
      if (opts.base !== undefined && opts.staged) {
        log.error('--base and --staged cannot be combined.');
        process.exit(2);
        return;
      }
      const positive = (value: string | undefined, name: string): number | undefined => {
        if (value === undefined) return undefined;
        const n = Number(value);
        if (!Number.isInteger(n) || n < 1) {
          log.error(`${name} must be a positive integer.`);
          process.exit(2);
        }
        return n;
      };
      const minTokens = positive(opts.minTokens, '--min-tokens');
      const minLines = positive(opts.minLines, '--min-lines');

      const report = findDuplicates({
        cwd: process.cwd(),
        base: opts.base,
        staged: opts.staged,
        all: opts.all,
        includeTests: opts.includeTests,
        clone: { ...(minTokens ? { minTokens } : {}), ...(minLines ? { minLines } : {}) },
      });
      if (!report.success) {
        log.error(`Duplicate detection could not run: ${report.error}`);
        process.exit(2);
        return;
      }
      const exitCode = duplicatesExitCode(report, opts.failOn);
      const machineOutput = opts.json || (opts.sarif && !opts.sarifOutput);

      if (isGitHubActions()) emitGitHubAnnotations(duplicatesToRunResult(report), machineOutput ? process.stderr : process.stdout);

      if (opts.sarif) {
        const sarif = sarifToJson(buildSarifLog(duplicatesToRunResult(report), PKG_VERSION, process.env.GITHUB_WORKSPACE ?? report.root, DUPLICATES_AUTOMATION_ID));
        if (opts.sarifOutput) fs.writeFileSync(opts.sarifOutput, sarif, 'utf8');
        else process.stdout.write(sarif + '\n');
        if (!opts.json) {
          process.exit(exitCode);
          return;
        }
      }
      if (opts.json) {
        process.stdout.write(JSON.stringify({ version: PKG_VERSION, ...report }, null, 2) + '\n');
        process.exit(exitCode);
        return;
      }
      log.banner('AI GUARD');
      printReport(report, opts.all === true);
      process.exit(exitCode);
    });
}
