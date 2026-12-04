import type { Command } from 'commander';
import fs from 'fs';
import ora from 'ora';
import chalk from 'chalk';
import { runEslint, isInlineSuppressionMode, type Preset, type EcosystemIssue, type InlineSuppressionMode } from '../utils/eslint-runner.js';
import { log, RULE_CATEGORY, CATEGORY_ICONS, CATEGORY_ORDER, CONFIDENCE_TIER, type ConfidenceTier } from '../utils/logger.js';
import { buildSarifLog, sarifToJson, buildSarifDebugInfo } from '../utils/sarif.js';
import { emitGitHubAnnotations, writeGitHubSummary, writeGitHubOutputs } from '../utils/github-summary.js';
import { isGitHubActions } from '../utils/git-diff.js';
import { repoRootFor, withRepoRelativePaths } from '../utils/repo-paths.js';
import type { RunResult } from '../utils/eslint-runner.js';

export function registerRunCommand(program: Command): void {
  program
    .command('run')
    .description('Run ai-guard rules on your project (zero ESLint config required)')
    .option('--path <dir>', 'Directory or file to scan', '.')
    .option('--preset <name>', 'Rule preset: recommended (default) | strict | security | agent')
    .option('--strict', 'Use the strict rule preset (all rules at error)')
    .option('--security', 'Use the security-only rule preset')
    .option('--json', 'Output results as JSON (CI-friendly)')
    .option('--sarif', 'Output results as SARIF 2.1.0 (for GitHub Code Scanning)')
    .option('--fail-on <level>', 'Fail CI on: errors (default) | high | medium | any | none', 'errors')
    .option(
      '--max-warnings <n>',
      'Fail with exit code 1 if warnings exceed this count',
      (value: string) => Number.parseInt(value, 10),
    )
    .option('--verbose', 'Show all issues — disable grouping of repeated warnings')
    .option('--quiet', 'Only show errors — suppress warnings and informational hints')
    .option('--debug-timing', 'Print per-phase timing diagnostics')
    .option('--debug-sarif', 'Print SARIF tag/level normalization trace — diagnose schema issues')
    .option('--debug-sarif-paths', 'Print path normalization trace — diagnose GitHub Code Scanning path resolution')
    .option('--debug-sarif-persistence', 'Print persistence identity trace — fingerprints, automationDetails, category')
    .option('--sarif-output <file>', 'Write SARIF to this file instead of stdout')
    .option('--inline-suppressions <mode>', 'Inline eslint-disable directives covering AI Guard findings: allow (default) | require-reason | ignore')
    .action(async (opts: {
      inlineSuppressions?: string;
      path: string;
      preset?: string;
      strict?: boolean;
      security?: boolean;
      json?: boolean;
      sarif?: boolean;
      sarifOutput?: string;
      failOn: string;
      maxWarnings?: number;
      verbose?: boolean;
      quiet?: boolean;
      debugTiming?: boolean;
      debugSarif?: boolean;
      debugSarifPaths?: boolean;
      debugSarifPersistence?: boolean;
    }) => {
      if (
        opts.maxWarnings !== undefined &&
        (!Number.isInteger(opts.maxWarnings) || opts.maxWarnings < 0)
      ) {
        log.blank();
        log.error('--max-warnings must be a non-negative integer.');
        log.blank();
        process.exit(1);
        return;
      }

      if (opts.inlineSuppressions !== undefined && !isInlineSuppressionMode(opts.inlineSuppressions)) {
        log.blank();
        log.error(`Unknown --inline-suppressions '${opts.inlineSuppressions}'. Valid modes: allow, require-reason, ignore`);
        log.blank();
        process.exit(1);
        return;
      }

      let preset: Preset = 'recommended';
      if (opts.preset) {
        if (opts.preset === 'recommended' || opts.preset === 'strict' || opts.preset === 'security' || opts.preset === 'agent') {
          preset = opts.preset;
        } else {
          log.blank();
          log.error(`Unknown preset '${opts.preset}'. Valid presets: recommended, strict, security, agent`);
          log.blank();
          process.exit(1);
          return;
        }
      } else if (opts.strict) {
        preset = 'strict';
      } else if (opts.security) {
        preset = 'security';
      }

      // stdout carries JSON or SARIF: nothing else may be written to it.
      const machineStdout = Boolean(opts.json) || (Boolean(opts.sarif) && !opts.sarifOutput);

      if (opts.strict && opts.security && !machineStdout && !opts.preset) {
        log.warn('Both --strict and --security were provided. Using --strict.');
        log.blank();
      }

      if (!machineStdout) {
        log.banner('AI GUARD');
        log.blank();
      }

      const spinner = machineStdout
        ? null
        : ora({ text: 'Scanning…', color: 'cyan' }).start();

      let result: RunResult;
      try {
        result = await runEslint({
          preset,
          targetPath: opts.path,
          debugTiming: opts.debugTiming,
          inlineSuppressions: opts.inlineSuppressions as InlineSuppressionMode | undefined,
        });
        spinner?.stop();
      } catch (err: unknown) {
        spinner?.stop();
        const msg = err instanceof Error ? err.message : String(err);

        if (msg.toLowerCase().includes('typescript') && msg.toLowerCase().includes('parser')) {
          log.blank();
          log.error('TypeScript detected but parser not found.');
          log.blank();
          log.print(`  ${chalk.bold('Install the TypeScript parser:')}`);
          log.blank();
          log.print(`    ${chalk.cyan('npm install --save-dev @typescript-eslint/parser')}`);
          log.blank();
        } else {
          log.blank();
          log.error(msg);
          log.blank();
          log.print(`  ${chalk.bold('Fix:')} Run ${chalk.cyan('ai-guard doctor')} to diagnose your setup.`);
          log.blank();
        }
        process.exit(1);
        return;
      }

      // ─── GitHub Actions integration ────────────────────────────────────────────────

      // Auto-enable in GitHub Actions: annotations + step summary
      if (isGitHubActions()) {
        // Annotations go to stderr when stdout is reserved for JSON/SARIF.
        emitGitHubAnnotations(result, machineStdout ? process.stderr : process.stdout);
        writeGitHubSummary(result, { preset, scanMode: 'full' });
        writeGitHubOutputs(result);
      }

      // ─── SARIF mode ─────────────────────────────────────────────────────────────────

      if (opts.sarif || opts.sarifOutput) {
        // Resolve repo root: in GitHub Actions GITHUB_WORKSPACE is the checkout root.
        // Passing this lets normalizeSarifPath strip runner-absolute paths to clean
        // repository-relative URIs that GitHub Code Scanning can resolve.
        // URIs are repository-relative even when the scan runs in a subdirectory.
        const repoRoot = repoRootFor();
        const sarifLog = buildSarifLog(withRepoRelativePaths(result), undefined, repoRoot);
        const sarifJson = sarifToJson(sarifLog);

        // --debug-sarif: print SARIF metadata and tag trace to stderr
        if (opts.debugSarif) {
          const debugInfo = buildSarifDebugInfo(result, repoRoot);
          process.stderr.write('\n[debug-sarif] SARIF GitHub Compatibility Trace\n');
          process.stderr.write('[debug-sarif] ─────────────────────────────────────────\n');
          process.stderr.write('[debug-sarif] Rules Emitted:\n');
          for (const r of debugInfo.rulesEmitted) {
            process.stderr.write(`[debug-sarif]   - ${r.id}:\n`);
            process.stderr.write(`[debug-sarif]     confidence:        ${r.confidence}\n`);
            process.stderr.write(`[debug-sarif]     level:             ${r.level}\n`);
            process.stderr.write(`[debug-sarif]     security-severity: ${r.securitySeverity}\n`);
            process.stderr.write(`[debug-sarif]     precision:         ${r.precision}\n`);
            process.stderr.write(`[debug-sarif]     raw tags:          ${JSON.stringify(r.rawTags)}\n`);
            process.stderr.write(`[debug-sarif]     normalized tags:   ${JSON.stringify(r.sanitizedTags)}\n`);
            if (r.hasDuplicatesInRaw) {
              process.stderr.write(`[debug-sarif]     ⚠ had duplicates — deduplicated\n`);
            }
          }
          process.stderr.write('\n[debug-sarif] Results Emitted:\n');
          if (debugInfo.resultsEmitted.length === 0) {
            process.stderr.write('[debug-sarif]   (none)\n');
          } else {
            for (const res of debugInfo.resultsEmitted) {
              process.stderr.write(`[debug-sarif]   - ${res.ruleId} (${res.filePath}:${res.line}):\n`);
              process.stderr.write(`[debug-sarif]     level:             ${res.level}\n`);
              process.stderr.write(`[debug-sarif]     kind:              ${res.kind}\n`);
              process.stderr.write(`[debug-sarif]     security-severity: ${res.securitySeverity}\n`);
              process.stderr.write(`[debug-sarif]     precision:         ${res.precision}\n`);
              process.stderr.write(`[debug-sarif]     artifact uri:      ${res.normalizedUri}\n`);
            }
          }
          process.stderr.write('[debug-sarif] ─────────────────────────────────────────\n\n');
        }

        // --debug-sarif-paths: print path normalization trace to stderr
        if (opts.debugSarifPaths) {
          const debugInfo = buildSarifDebugInfo(result, repoRoot);
          process.stderr.write('\n[debug-sarif-paths] Path Normalization Trace\n');
          process.stderr.write('[debug-sarif-paths] ─────────────────────────────────────────\n');
          process.stderr.write(`[debug-sarif-paths] GITHUB_WORKSPACE: ${repoRoot ?? '(not set — local run)'}\n\n`);
          if (debugInfo.pathsDebug.length === 0) {
            process.stderr.write('[debug-sarif-paths]   (no files in results)\n');
          } else {
            for (const p of debugInfo.pathsDebug) {
              process.stderr.write(`[debug-sarif-paths]   original path:   ${p.originalPath}\n`);
              process.stderr.write(`[debug-sarif-paths]   artifact uri:    ${p.normalizedUri}\n`);
              process.stderr.write(`[debug-sarif-paths]   repo-relative:   ${p.isRepositoryRelative ? '✅ yes' : '❌ NO (GitHub may miss this)'}\n`);
              if (p.hasBackslashes)   process.stderr.write('[debug-sarif-paths]   ⚠ had backslashes — converted\n');
              if (p.hasDriveLetter)   process.stderr.write('[debug-sarif-paths]   ⚠ had drive letter — stripped\n');
              if (p.hasLeadingSlash)  process.stderr.write('[debug-sarif-paths]   ⚠ had leading slash — stripped\n');
              if (p.hasLeadingDotSlash) process.stderr.write('[debug-sarif-paths]   ⚠ had leading ./ — stripped\n');
              process.stderr.write('\n');
            }
          }
          process.stderr.write('[debug-sarif-paths] ─────────────────────────────────────────\n\n');
        }

        // --debug-sarif-persistence: print stable identity components to stderr
        if (opts.debugSarifPersistence) {
          const debugInfo = buildSarifDebugInfo(result, repoRoot);
          process.stderr.write('\n[debug-sarif-persistence] GitHub Persistence Identity Trace\n');
          process.stderr.write('[debug-sarif-persistence] ─────────────────────────────────────────\n');
          process.stderr.write(`[debug-sarif-persistence] automationDetails.id: ${debugInfo.automationId}\n`);
          process.stderr.write(`[debug-sarif-persistence] fingerprintKey:        ${debugInfo.fingerprintKey}\n`);
          process.stderr.write(`[debug-sarif-persistence] GITHUB_WORKSPACE:      ${repoRoot ?? '(not set)'}\n`);
          process.stderr.write(`[debug-sarif-persistence] totalResults:          ${debugInfo.totalResults}\n\n`);
          if (debugInfo.resultsEmitted.length === 0) {
            process.stderr.write('[debug-sarif-persistence]   (no findings — no fingerprints to show)\n');
          } else {
            process.stderr.write('[debug-sarif-persistence] Fingerprints (stable identity per finding):\n');
            for (const res of debugInfo.resultsEmitted) {
              process.stderr.write(`[debug-sarif-persistence]   ─ ${res.ruleId}\n`);
              process.stderr.write(`[debug-sarif-persistence]     file:        ${res.normalizedUri}:${res.line}\n`);
              process.stderr.write(`[debug-sarif-persistence]     fingerprint: ${res.fingerprint}\n`);
            }
          }
          process.stderr.write('[debug-sarif-persistence] ─────────────────────────────────────────\n\n');
        }

        if (opts.sarifOutput) {
          fs.writeFileSync(opts.sarifOutput, sarifJson, 'utf-8');
          if (opts.debugSarif) {
            process.stderr.write(`[debug-sarif] SARIF written to: ${opts.sarifOutput}\n`);
          }
        } else {
          console.log(sarifJson);
        }
        process.exit(scanDidNotRun(result) ? SCAN_NOT_RUN_EXIT_CODE : resolveExitCode(result, opts.failOn ?? 'errors', opts.maxWarnings));
        return;
      }

      // ─── JSON mode ─────────────────────────────────────────────────────────────────

      if (opts.json) {
        const signalSummary = buildSignalSummary(result);
        const jsonOutput = {
          preset,
          scannedPath: opts.path,
          filesScanned: result.filesScanned,
          totalErrors: result.totalErrors,
          totalWarnings: result.totalWarnings,
          totalIssues: result.totalIssues,
          durationMs: result.durationMs,
          timing: result.timing,
          signalSummary,
          ruleBreakdown: Object.fromEntries(result.ruleBreakdown),
          topFiles: result.topFiles,
          files: result.files,
          ecosystemIssues: result.ecosystemIssues,
          parserErrors: result.parserErrors,
          ignoredFiles: result.ignoredFiles,
          scanRan: !scanDidNotRun(result),
          tsParserAvailable: result.tsParserAvailable,
          inlineSuppressions: result.inlineSuppressions,
          suppressedIssues: result.suppressedIssues ?? [],
        };
        console.log(JSON.stringify(jsonOutput, null, 2));
        process.exit(scanDidNotRun(result) ? SCAN_NOT_RUN_EXIT_CODE : resolveExitCode(result, opts.failOn ?? 'errors', opts.maxWarnings));
        return;
      }

      // ─── Human output ────────────────────────────────────────────────────────

      // Scan stats header — note if TS parser missing
      log.scanStats(result.filesScanned, result.files.length, result.durationMs, preset);
      if (!result.tsParserAvailable) {
        log.print(
          chalk.dim(`  ℹ  TypeScript parser not found — .ts/.tsx files use espree fallback`) +
          chalk.dim(`  (install @typescript-eslint/parser for full TS support)`),
        );
      }
      log.blank();

      // ── Ignored files ─────────────────────────────────────────────────────────
      // Explicitly requested files matching AI Guard's default ignore patterns
      // were not analyzed — never report them as clean.

      if (result.ignoredFiles.length > 0) {
        log.print(
          `  ${chalk.yellow('⚠')}  ${chalk.bold.yellow(`${result.ignoredFiles.length} file${result.ignoredFiles.length !== 1 ? 's' : ''} not analyzed`)}  ${chalk.gray('— matched AI Guard default ignore patterns (node_modules, dist, build, generated, …)')}`,
        );
        for (const f of result.ignoredFiles.slice(0, 10)) log.print(chalk.dim(`     ${f}`));
        log.blank();
        if (scanDidNotRun(result)) {
          log.print(`  ${chalk.red('✖')}  ${chalk.bold.red('Scan did not run')}  ${chalk.gray('— no files were analyzed')}`);
          log.blank();
          process.exit(SCAN_NOT_RUN_EXIT_CODE);
          return;
        }
      }

      // ── Success state ─────────────────────────────────────────────────────────

      if (result.totalIssues === 0 && result.ecosystemIssues.length === 0 && result.parserErrors.length === 0) {
        log.print(
          `  ${chalk.green('✔')}  ${chalk.bold.green('No AI issues found')}  ${chalk.gray(`— ${result.filesScanned} file${result.filesScanned !== 1 ? 's' : ''} scanned, all clean`)}`,
        );
        log.blank();
        process.exit(0);
        return;
      }

      const unchecked = uncheckedFilesLine(result);
      if (unchecked) {
        log.print(`  ${chalk.red('✖')}  ${chalk.bold.red(unchecked)}  ${chalk.gray('— see Parser Errors below')}`);
        log.blank();
      } else if (result.totalIssues === 0) {
        log.print(
          `  ${chalk.green('✔')}  ${chalk.bold.green('No AI issues found')}  ${chalk.gray(`— ${result.filesScanned} file${result.filesScanned !== 1 ? 's' : ''} scanned, all clean`)}`,
        );
        log.blank();
      }

      // ── AI Guard Findings ──────────────────────────────────────────────────

      if (result.totalIssues > 0) {
        const verbose = opts.verbose ?? false;
        const quiet = opts.quiet ?? false;

        // Separate informational from actionable findings
        const { actionableFiles, informationalFiles } = partitionByTier(result, quiet);

        // Category summary with icons
        log.section('Summary by Category');

        const categoryErrors: Record<string, number> = {};
        const categoryWarnings: Record<string, number> = {};

        // Only count actionable (non-informational) issues in category summary
        for (const file of actionableFiles) {
          for (const issue of file.issues) {
            const cat = RULE_CATEGORY[issue.ruleId] ?? 'Other';
            if (issue.severity === 2) {
              categoryErrors[cat] = (categoryErrors[cat] ?? 0) + 1;
            } else {
              categoryWarnings[cat] = (categoryWarnings[cat] ?? 0) + 1;
            }
          }
        }

        const allCategories = new Set([
          ...CATEGORY_ORDER,
          ...Object.keys(categoryErrors),
          ...Object.keys(categoryWarnings),
        ]);

        const sortedCategories = [...allCategories].filter(
          (cat) => (categoryErrors[cat] ?? 0) + (categoryWarnings[cat] ?? 0) > 0,
        );

        sortedCategories.sort((a, b) => {
          const ai = CATEGORY_ORDER.indexOf(a);
          const bi = CATEGORY_ORDER.indexOf(b);
          if (ai !== -1 && bi !== -1) return ai - bi;
          if (ai !== -1) return -1;
          if (bi !== -1) return 1;
          return a.localeCompare(b);
        });

        for (const cat of sortedCategories) {
          const icon = CATEGORY_ICONS[cat] ?? '⚪';
          log.category(icon, cat, categoryErrors[cat] ?? 0, categoryWarnings[cat] ?? 0);
        }

        log.blank();

        log.print(
          `  ${chalk.bold('Total:')} ${formatIssueCount(result.totalErrors, result.totalWarnings)}`,
        );
        log.blank();

        // By Rule — with confidence indicators
        if (result.ruleBreakdown.size > 0) {
          log.section('By Rule');

          const sorted = [...result.ruleBreakdown.entries()].sort(
            (a, b) => b[1] - a[1],
          );
          for (const [rule, count] of sorted) {
            const shortRule = rule.replace(/^ai-guard\//, '');
            const tier = CONFIDENCE_TIER[rule] as ConfidenceTier | undefined;
            const tierLabel = tier === 'high'
              ? chalk.red.dim('[high]')
              : tier === 'medium'
              ? chalk.yellow.dim('[medium]')
              : tier === 'informational'
              ? chalk.gray.dim('[info]')
              : chalk.gray.dim('[low]');
            if (quiet && tier === 'informational') continue;
            log.print(
              `    ${chalk.gray('\u2022')} ${chalk.yellow(shortRule)} ${tierLabel}${chalk.gray(':')} ${chalk.white(String(count))}`,
            );
          }
          log.blank();
        }

        // Top Files
        if (result.topFiles.length > 0) {
          log.section('Top Files');
          for (const { path: fp, count } of result.topFiles) {
            log.print(
              `    ${chalk.gray('\u2022')} ${chalk.white(fp)} ${chalk.gray(`(${count})`)}`,
            );
          }
          log.blank();
        }

        // Issues by File — actionable findings
        if (actionableFiles.length > 0) {
          log.section('Issues by File');
          log.blank();
          renderIssuesByFile({ ...result, files: actionableFiles }, verbose, quiet);
        }

        // Informational hints — collapsed by default
        const totalInfoCount = informationalFiles.reduce((n, f) => n + f.issues.length, 0);
        if (totalInfoCount > 0 && !quiet) {
          if (verbose) {
            log.section('Informational Hints');
            log.print(chalk.dim(`  Stylistic hints with higher false-positive rate — review before acting.`));
            log.blank();
            renderIssuesByFile({ ...result, files: informationalFiles }, true, false);
          } else {
            log.blank();
            log.print(
              `  ${chalk.gray('\u25b8')}  ${chalk.gray(`${totalInfoCount} informational hint${totalInfoCount !== 1 ? 's' : ''} — run with ${chalk.cyan('--verbose')} to expand`)}`,
            );
          }
        }
      }

      // ── ESLint Ecosystem Issues ───────────────────────────────────────────────
      // Shown SEPARATELY — these are NOT ai-guard findings

      if (result.ecosystemIssues.length > 0) {
        log.ecosystemSection('ESLint Config Issues');
        log.print(
          chalk.dim(`  These issues come from your project's ESLint config, not from ai-guard.`),
        );
        log.blank();

        // Group by ruleId + message to de-duplicate
        const seen = new Map<string, { issue: EcosystemIssue; count: number }>();
        for (const issue of result.ecosystemIssues) {
          const key = `${issue.ruleId ?? 'null'}::${issue.message}`;
          const existing = seen.get(key);
          if (existing) {
            existing.count++;
          } else {
            seen.set(key, { issue, count: 1 });
          }
        }

        for (const { issue, count } of seen.values()) {
          log.ecosystemIssue(issue, count);
        }

        log.blank();
      }

      // ── Parser Errors ─────────────────────────────────────────────────────────

      if (result.parserErrors.length > 0) {
        log.ecosystemSection('Parser Errors');
        log.print(
          chalk.dim(`  These files could not be parsed, so AI Guard did not check them. The scan exits 2 until they parse (or use --fail-on none).`),
        );
        log.blank();

        for (const pe of result.parserErrors) {
          log.parserError(pe);
        }

        if (!result.tsParserAvailable) {
          log.blank();
          log.print(
            `  ${chalk.cyan('→ Fix:')} ${chalk.yellow('npm install --save-dev @typescript-eslint/parser')}`,
          );
          log.print(
            chalk.dim(`  TypeScript parser resolves most .ts/.tsx parse failures.`),
          );
        }
        log.blank();
      }

      renderSuppressedIssues(result);

      log.divider();
      log.blank();

      // ── Next steps ────────────────────────────────────────────────────────────

      log.section('Next Steps');
      if (result.totalIssues > 0) {
        log.info(`Run ${chalk.cyan('ai-guard baseline')} to save these issues and track only new ones`);
        log.info(`Run ${chalk.cyan('ai-guard report')}   to generate a shareable HTML report`);
        log.info(`Run ${chalk.cyan('ai-guard ignore')}   to suppress dist/build noise`);
      }
      if (result.ecosystemIssues.length > 0) {
        log.info(`Run ${chalk.cyan('ai-guard doctor')}   to diagnose ESLint config issues`);
      }
      if (!opts.verbose && hasGroupedWarnings(result)) {
        log.info(`Run with ${chalk.cyan('--verbose')} to expand grouped warnings`);
      }
      log.blank();

      process.exit(resolveExitCode(result, opts.failOn ?? 'errors', opts.maxWarnings));
    });
}

// ─── Issue rendering ──────────────────────────────────────────────────────────

const GROUP_THRESHOLD = 4; // Group if same rule appears >= this many times in a file

/** Partition files into actionable and informational based on confidence tier */
export function partitionByTier(
  result: RunResult,
  quiet: boolean,
): { actionableFiles: RunResult['files']; informationalFiles: RunResult['files'] } {
  const actionableFiles: RunResult['files'] = [];
  const informationalFiles: RunResult['files'] = [];

  for (const file of result.files) {
    const actionableIssues = file.issues.filter((i) => {
      const tier = CONFIDENCE_TIER[i.ruleId] as ConfidenceTier | undefined;
      if (quiet && (tier === 'informational' || i.severity === 1)) return false;
      return tier !== 'informational';
    });
    const infoIssues = file.issues.filter((i) => {
      const tier = CONFIDENCE_TIER[i.ruleId] as ConfidenceTier | undefined;
      return tier === 'informational';
    });

    if (actionableIssues.length > 0) {
      actionableFiles.push({ ...file, issues: actionableIssues });
    }
    if (infoIssues.length > 0) {
      informationalFiles.push({ ...file, issues: infoIssues });
    }
  }

  return { actionableFiles, informationalFiles };
}

/** Build signal summary for JSON output — replaces misleading numeric score */
export function buildSignalSummary(result: RunResult): {
  high: number; medium: number; low: number; informational: number;
  ecosystemIssues: number; parserErrors: number;
} {
  let high = 0, medium = 0, low = 0, informational = 0;
  for (const file of result.files) {
    for (const issue of file.issues) {
      const tier = CONFIDENCE_TIER[issue.ruleId] as ConfidenceTier | undefined;
      if (tier === 'high') high++;
      else if (tier === 'medium') medium++;
      else if (tier === 'informational') informational++;
      else low++;
    }
  }
  return {
    high, medium, low, informational,
    ecosystemIssues: result.ecosystemIssues.length,
    parserErrors: result.parserErrors.length,
  };
}

function hasGroupedWarnings(result: RunResult): boolean {
  for (const file of result.files) {
    const ruleCounts = new Map<string, number>();
    for (const issue of file.issues) {
      ruleCounts.set(issue.ruleId, (ruleCounts.get(issue.ruleId) ?? 0) + 1);
    }
    for (const count of ruleCounts.values()) {
      if (count >= GROUP_THRESHOLD) return true;
    }
  }
  return false;
}

export function renderIssuesByFile(result: RunResult, verbose: boolean, _quiet = false): void {
  for (const file of result.files) {
    log.print(
      `  ${chalk.bold.white(file.filePath)} ` +
        chalk.gray(
          `(${file.errorCount} error${file.errorCount !== 1 ? 's' : ''}, ` +
          `${file.warningCount} warning${file.warningCount !== 1 ? 's' : ''})`,
        ),
    );

    if (!verbose) {
      // Group repeated low-confidence warnings
      const ruleCounts = new Map<string, Array<typeof file.issues[0]>>();
      for (const issue of file.issues) {
        const arr = ruleCounts.get(issue.ruleId) ?? [];
        arr.push(issue);
        ruleCounts.set(issue.ruleId, arr);
      }

      for (const issues of ruleCounts.values()) {
        const tier = CONFIDENCE_TIER[issues[0].ruleId] ?? 'low';
        // Group low-confidence warnings if they repeat heavily
        if (tier === 'low' && issues.length >= GROUP_THRESHOLD) {
          const sev = issues[0].severity === 2 ? chalk.red('error') : chalk.yellow(' warn');
          const shortRule = chalk.gray(issues[0].ruleId.replace(/^ai-guard\//, ''));
          log.print(
            `    ${sev}  ${chalk.white(issues[0].message)}  ${shortRule}`,
          );
          log.print(
            chalk.dim(`           ↳ ${issues.length} occurrences — run with --verbose to expand`),
          );
        } else {
          for (const issue of issues) {
            renderSingleIssue(issue);
          }
        }
      }
    } else {
      for (const issue of file.issues) {
        renderSingleIssue(issue);
      }
    }

    log.blank();
  }
}

function renderSingleIssue(issue: { ruleId: string; severity: 1 | 2; message: string; line: number; column: number }): void {
  const sev = issue.severity === 2
    ? chalk.red('error')
    : chalk.yellow(' warn');
  const loc = chalk.gray(`${String(issue.line)}:${String(issue.column)}`).padEnd(12);
  const ruleShort = chalk.gray(issue.ruleId.replace(/^ai-guard\//, ''));
  const tier = CONFIDENCE_TIER[issue.ruleId] as ConfidenceTier | undefined;
  const tierTag = tier === 'informational'
    ? chalk.dim(' [info]')
    : '';
  log.print(
    `    ${loc} ${sev}  ${chalk.white(issue.message)}${tierTag}  ${ruleShort}`,
  );
}

// ─── Exit code ────────────────────────────────────────────────────────────────

/** Exit code when every explicitly requested file was ignored (nothing analyzed). Findings use 1. */
export const SCAN_NOT_RUN_EXIT_CODE = 2;

/**
 * True when explicitly requested files were all ignored. Directory scans never
 * hit this: glob traversal skips ignored files without reporting them.
 */
export function scanDidNotRun(result: RunResult): boolean {
  return result.filesScanned === 0 && result.ignoredFiles.length > 0;
}

/**
 * List AI Guard findings hidden by inline directives (they never count toward
 * totals or exit codes, but are never silently dropped either).
 */
export function renderSuppressedIssues(result: RunResult): void {
  const suppressed = result.suppressedIssues ?? [];
  if (suppressed.length === 0) return;
  log.section(`Hidden by inline directives (${suppressed.length})`);
  log.print(chalk.dim('  These AI Guard findings are suppressed by eslint-disable comments in the code.'));
  log.print(chalk.dim('  Use --inline-suppressions require-reason or ignore to make them count.'));
  log.blank();
  for (const s of suppressed.slice(0, 20)) {
    const reason = s.directive.justification ? chalk.gray(` — reason: ${s.directive.justification}`) : chalk.yellow(' — no reason given');
    log.print(`  ${chalk.white(`${s.filePath.replace(/\\/g, '/')}:${s.issue.line}`)}  ${chalk.cyan(s.issue.ruleId.replace('ai-guard/', ''))}  ${chalk.gray(s.directive.text)}${reason}`);
  }
  if (suppressed.length > 20) log.print(chalk.gray(`  …and ${suppressed.length - 20} more (see --json)`));
  log.blank();
}

/**
 * Files that could not be parsed were not checked, so the scan cannot vouch for
 * them: exit 2 (as when the scan did not run) rather than 0. Findings in the
 * files that were checked are listed either way.
 */
function withParseFailures(result: RunResult, code: number): number {
  return result.parserErrors.length > 0 ? Math.max(code, SCAN_NOT_RUN_EXIT_CODE) : code;
}

export function getRunExitCode(result: RunResult, maxWarnings?: number): number {
  if (result.totalErrors > 0) return withParseFailures(result, 1);
  if (maxWarnings !== undefined && result.totalWarnings > maxWarnings) return withParseFailures(result, 1);
  return withParseFailures(result, 0);
}

/** One line for terminal output when some files were not checked, or null. */
export function uncheckedFilesLine(result: RunResult): string | null {
  const n = new Set(result.parserErrors.map((e) => e.filePath)).size;
  if (n === 0) return null;
  return `${n} file${n !== 1 ? 's' : ''} could not be parsed and ${n !== 1 ? 'were' : 'was'} not checked`;
}

export function formatIssueCount(errors: number, warnings: number): string {
  const parts: string[] = [];
  if (errors > 0) parts.push(chalk.red.bold(`${errors} error${errors !== 1 ? 's' : ''}`));
  if (warnings > 0) parts.push(chalk.yellow.bold(`${warnings} warning${warnings !== 1 ? 's' : ''}`));
  return parts.join(chalk.gray(' · '));
}

// ─── Fail-on exit code resolution ───────────────────────────────────────────────────

/**
 * Determine exit code based on --fail-on level.
 *
 * - errors (default): exit 1 if any errors (severity 2) exist
 * - high:   exit 1 only if high-confidence findings exist
 * - medium: exit 1 if high OR medium findings exist
 * - any:    exit 1 if any findings (excluding informational)
 * - none:   always exit 0 (report-only mode)
 */
export function resolveExitCode(
  result: RunResult,
  failOn: string,
  maxWarnings?: number,
): number {
  if (maxWarnings !== undefined && result.totalWarnings > maxWarnings) return withParseFailures(result, 1);
  if (failOn === 'none') return 0;
  return withParseFailures(result, findingsExitCode(result, failOn, maxWarnings));
}

function findingsExitCode(result: RunResult, failOn: string, maxWarnings?: number): number {
  switch (failOn) {
    case 'errors': return result.totalErrors > 0 ? 1 : 0;
    case 'high': {
      const high = result.files.flatMap((f) => f.issues)
        .filter((i) => CONFIDENCE_TIER[i.ruleId] === 'high').length;
      return high > 0 ? 1 : 0;
    }
    case 'medium': {
      const highMed = result.files.flatMap((f) => f.issues)
        .filter((i) => CONFIDENCE_TIER[i.ruleId] === 'high' || CONFIDENCE_TIER[i.ruleId] === 'medium').length;
      return highMed > 0 ? 1 : 0;
    }
    case 'any': {
      const actionable = result.files.flatMap((f) => f.issues)
        .filter((i) => CONFIDENCE_TIER[i.ruleId] !== 'informational').length;
      return actionable > 0 ? 1 : 0;
    }
    default: return getRunExitCode(result, maxWarnings);
  }
}
