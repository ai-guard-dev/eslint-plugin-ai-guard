/**
 * changed.ts — ai-guard changed command.
 *
 * Scans only the files that have changed in a PR or working tree,
 * instead of the full project. This is the primary CI/CD scan mode.
 *
 * Usage:
 *   ai-guard changed                  # Uncommitted changes + staged
 *   ai-guard changed --pr             # PR diff vs base branch (auto-detects GITHUB_BASE_REF)
 *   ai-guard changed --staged         # Staged files only
 *   ai-guard changed --base main      # Diff vs specific branch
 *   ai-guard changed --path packages/web  # Filter to subdirectory (monorepo)
 *   ai-guard changed --pr --baseline  # Report only findings not in .ai-guard-baseline.json
 *   ai-guard changed --pr --integrity enforce  # Also fail on weakened checks (skips, suppressions, …)
 *   ai-guard changed --test-integrity     # Also flag deleted, skipped, focused or weakened tests
 */

import type { Command } from 'commander';
import path from 'path';
import { canonicalPath } from '../../src/utils/canonical-path.js';
import fs from 'fs';
import ora from 'ora';
import chalk from 'chalk';
import { runEslint, isInlineSuppressionMode, type Preset, type EcosystemIssue, type InlineSuppressionMode } from '../utils/eslint-runner.js';
import { log, RULE_CATEGORY, CATEGORY_ICONS, CATEGORY_ORDER } from '../utils/logger.js';
import { buildSarifLog, sarifToJson, buildSarifDebugInfo } from '../utils/sarif.js';
import {
  getChangedFiles,
  isGitHubActions,
  getGitHubBaseRef,
} from '../utils/git-diff.js';
import {
  emitGitHubAnnotations,
  writeGitHubSummary,
  writeGitHubOutputs,
} from '../utils/github-summary.js';
import { BASELINE_FILE, filterBaselinedIssues, loadBaseline, resolveBaselinePath } from '../utils/baseline.js';
import { PKG_VERSION } from '../utils/version.js';
import { formatIssueCount, renderIssuesByFile, renderSuppressedIssues, partitionByTier, buildSignalSummary, resolveExitCode, uncheckedFilesLine } from './run.js';
import type { RunResult, FileResult } from '../utils/eslint-runner.js';
import { ISSUE_CATEGORY, ISSUE_REMEDIATION } from '../utils/eslint-runner.js';
import { isIntegrityOption, runCliIntegrity, type IntegrityOption } from '../utils/integrity/run.js';
import { integrityExitCode, type IntegrityEnvelope } from '../utils/integrity/types.js';
import { integrityJson, integrityTextLines } from '../utils/integrity/report.js';
import { analyzeTestIntegrity, type TestIntegrityReport } from '../utils/test-integrity.js';
import { repoRootFor, withRepoRelativePaths } from '../utils/repo-paths.js';

// ─── Register ─────────────────────────────────────────────────────────────────

export function registerChangedCommand(program: Command): void {
  program
    .command('changed')
    .description('Scan only changed files in the current PR or working tree (fastest CI mode)')
    .option('--pr', 'Scan files changed vs base branch (auto-detects GITHUB_BASE_REF in CI)')
    .option('--staged', 'Scan only staged (git add\'d) files')
    .option('--base <branch>', 'Base branch to diff against (raw name: main, develop — not origin/main)')
    .option('--path <dir>', 'Root path / working directory for scanning', '.')
    .option('--preset <name>', 'Rule preset: recommended (default) | strict | security | agent')
    .option('--strict', 'Use the strict rule preset (all rules at error)')
    .option('--security', 'Use the security-only rule preset')
    .option('--fail-on <level>', 'Fail CI on: high | medium | any | errors | none', 'high')
    .option('--baseline [file]', `Report only findings not recorded in the baseline (default file: ${BASELINE_FILE})`)
    .option('--integrity <mode>', 'Also detect weakened checks vs the base revision: off (default) | report | enforce', 'off')
    .option('--inline-suppressions <mode>', 'Inline eslint-disable directives covering AI Guard findings: allow (default) | require-reason | ignore')
    .option('--json', 'Output results as JSON')
    .option('--sarif', 'Output results as SARIF 2.1.0 (for GitHub Code Scanning)')
    .option('--sarif-output <file>', 'Write SARIF to this file path')
    .option('--sarif-stdout', 'Force SARIF to stdout even in CI (overrides auto-file behavior)')
    .option('--github-summary', 'Write GitHub step summary (auto-enabled in GitHub Actions)')
    .option('--max-warnings <n>', 'Fail if warnings exceed this count',
      (v: string) => Number.parseInt(v, 10))
    .option('--verbose', 'Expand all findings (disable grouping)')
    .option('--quiet', 'Show errors only')
    .option('--test-integrity', 'Also check whether the change weakened tests (deleted, skipped, focused, or less-asserted tests)')
    .option('--debug-timing', 'Print per-phase timing diagnostics')
    .option('--debug-git', 'Print full git resolution trace (useful for diagnosing zero-file issues)')
    .option('--debug-ci', 'Print CI environment state (GITHUB_* vars, SARIF path, summary path)')
    .option('--debug-sarif', 'Print SARIF tag/level normalization trace — diagnose schema issues')
    .option('--debug-sarif-paths', 'Print path normalization trace — diagnose GitHub Code Scanning path resolution')
    .option('--debug-sarif-persistence', 'Print persistence identity trace — fingerprints, automationDetails, category')
    .action(async (opts: {
      pr?: boolean;
      staged?: boolean;
      base?: string;
      path: string;
      preset?: string;
      strict?: boolean;
      security?: boolean;
      failOn: string;
      baseline?: string | boolean;
      integrity: string;
      inlineSuppressions?: string;
      json?: boolean;
      sarif?: boolean;
      sarifOutput?: string;
      sarifStdout?: boolean;
      githubSummary?: boolean;
      maxWarnings?: number;
      verbose?: boolean;
      quiet?: boolean;
      debugTiming?: boolean;
      debugGit?: boolean;
      debugCi?: boolean;
      debugSarif?: boolean;
      debugSarifPaths?: boolean;
      debugSarifPersistence?: boolean;
      testIntegrity?: boolean;
    }) => {
      if (!isIntegrityOption(opts.integrity)) {
        log.error(`Unknown --integrity '${opts.integrity}'. Valid modes: off, report, enforce`);
        process.exit(1);
        return;
      }
      if (opts.inlineSuppressions !== undefined && !isInlineSuppressionMode(opts.inlineSuppressions)) {
        log.error(`Unknown --inline-suppressions '${opts.inlineSuppressions}'. Valid modes: allow, require-reason, ignore`);
        process.exit(1);
        return;
      }
      const integrityOption: IntegrityOption = opts.integrity;
      const inlineSuppressions = opts.inlineSuppressions as InlineSuppressionMode | undefined;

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
      const inCI = isGitHubActions();
      // FIX: Pass raw branch name — getChangedFiles owns all ref normalization.
      // Previously, changed.ts prepended origin/ here AND git-diff.ts did it again
      // → git merge-base HEAD origin/origin/main — always fails.
      const baseRef = opts.base ?? (opts.pr || inCI ? getGitHubBaseRef() : undefined);

      // Resolve SARIF output path:
      // - CI: default to file output (predictable for upload-sarif)
      // - local: stdout unless --sarif-output specified
      // - --sarif-stdout: force stdout in any environment
      const sarifToFile = opts.sarif && !opts.sarifStdout && (opts.sarifOutput || inCI);
      const resolvedSarifPath = opts.sarifOutput ?? (sarifToFile ? 'ai-guard-results.sarif' : undefined);

      if (!opts.json && !opts.sarif) {
        log.banner('AI GUARD');
      }

      // ── Debug CI ────────────────────────────────────────────────────────────
      if (opts.debugCi) {
        const { printCIDebug } = await import('../utils/debug.js');
        printCIDebug({
          isGitHubActions: inCI,
          githubBaseRef: process.env.GITHUB_BASE_REF,
          githubSha: process.env.GITHUB_SHA,
          githubRef: process.env.GITHUB_REF,
          githubRepository: process.env.GITHUB_REPOSITORY,
          githubWorkflow: process.env.GITHUB_WORKFLOW,
          githubRunId: process.env.GITHUB_RUN_ID,
          githubEventName: process.env.GITHUB_EVENT_NAME,
          githubStepSummary: process.env.GITHUB_STEP_SUMMARY,
          githubOutput: process.env.GITHUB_OUTPUT,
          sarifOutputPath: resolvedSarifPath,
          preset,
          failOn: opts.failOn,
          scanMode: opts.staged ? 'staged' : baseRef ? 'pr-diff' : 'uncommitted',
        });
      }

      // ── Load baseline (fail fast, before scanning) ──────────────────────────
      const cwd = process.cwd();
      let baseline: BaselineContext | undefined;
      if (opts.baseline !== undefined && opts.baseline !== false) {
        const baselinePath = resolveBaselinePath(cwd, typeof opts.baseline === 'string' ? opts.baseline : undefined);
        const loaded = loadBaseline(baselinePath);
        if (loaded.status !== 'ok') {
          // Exit 2 = scan did not run. A configured-but-unusable baseline must
          // never degrade into "report everything" or "report nothing".
          const reason = loaded.status === 'missing' ? 'file not found' : loaded.reason;
          log.error(`Cannot use baseline ${path.relative(cwd, baselinePath) || baselinePath}: ${reason}`);
          if (loaded.status === 'missing') {
            log.error(`Create it with: ai-guard baseline --save --preset ${preset}`);
          }
          process.exit(2);
          return;
        }
        if (loaded.baseline.preset !== preset && !opts.json && !opts.sarif) {
          log.warn(`Baseline was recorded with preset '${loaded.baseline.preset}' but this scan uses '${preset}'. Findings from rules outside the baseline preset will all be reported as new.`);
        }
        baseline = { path: path.relative(cwd, baselinePath).replace(/\\/g, '/'), file: loaded.baseline };
      }

      // ── Check integrity (opt-in) ────────────────────────────────────────────
      // Compares the same base the changed-file scan uses: merge-base with the
      // PR base branch, HEAD for uncommitted changes, or the index for --staged.
      const integrityFor = (): Promise<IntegrityEnvelope | undefined> => {
        if (integrityOption === 'off') return Promise.resolve(undefined);
        return runCliIntegrity({
          cwd,
          mode: integrityOption,
          base: opts.staged ? undefined : baseRef,
          staged: opts.staged,
          baselinePath: typeof opts.baseline === 'string' ? opts.baseline : undefined,
        });
      };

      // ── Detect changed files ─────────────────────────────────────────────────
      const resolvedPath = path.resolve(opts.path);
      const workingDirectory = opts.path !== '.' ? opts.path : undefined;

      const spinner = opts.json || opts.sarif
        ? null
        : ora({ text: chalk.dim('Detecting changed files…'), color: 'cyan' }).start();

      const changedResult = getChangedFiles({
        staged: opts.staged ?? false,
        base: baseRef,
        cwd,
        workingDirectory,
        debug: opts.debugGit,
      });

      // Git could not produce the requested file list (unresolvable base,
      // failed git command). Exit 2 = scan did not run; "nothing changed"
      // would pass a PR nobody scanned, and no SARIF would be written.
      if (changedResult.error) {
        spinner?.stop();
        if (opts.debugGit) {
          const { printGitDebug } = await import('../utils/debug.js');
          printGitDebug(changedResult);
        }
        log.error(changedResult.error);
        if (opts.json) {
          // Keep stdout parseable for tools that read it: say why nothing ran.
          console.log(JSON.stringify({
            version: PKG_VERSION,
            error: { code: 'GIT_DIFF_FAILED', message: changedResult.error },
            integrity: await integrityFor(),
          }, null, 2));
        }
        process.exit(2);
        return;
      }

      // ── Test integrity (independent of which JS/TS files changed) ────────────
      let integrity: TestIntegrityReport | null = null;
      if (opts.testIntegrity) {
        try {
          integrity = await analyzeTestIntegrity({
            cwd,
            base: changedResult.mode === 'pr-diff' ? baseRef : undefined,
            staged: opts.staged,
          });
        } catch (err) {
          integrity = { base: baseRef ?? 'HEAD', findings: [], testFilesAnalyzed: 0, errors: [{ file: '', message: err instanceof Error ? err.message : String(err) }] };
        }
      }

      // ── Debug git output ─────────────────────────────────────────────────────
      if (opts.debugGit) {
        const { printGitDebug } = await import('../utils/debug.js');
        printGitDebug(changedResult);
      }

      if (changedResult.files.length === 0 && integrity && integrity.findings.length > 0) {
        spinner?.stop();
        const empty: RunResult = {
          files: [], totalErrors: 0, totalWarnings: 0, totalIssues: 0, filesScanned: 0, ruleBreakdown: new Map(),
          topFiles: [], durationMs: 0, ecosystemIssues: [], parserErrors: [], ignoredFiles: [], tsParserAvailable: true,
        };
        const scanModeEmpty: 'full' | 'changed' | 'staged' = changedResult.mode === 'staged' ? 'staged' : 'changed';
        handleResults(mergeTestIntegrity(empty, integrity, cwd), opts, preset, scanModeEmpty, 0, inCI, resolvedSarifPath, baseline, integrity);
        return;
      }

      if (changedResult.files.length === 0) {
        spinner?.stop();

        if (changedResult.mode === 'fallback') {
          // Git not available — fall back to full scan
          if (!opts.json && !opts.sarif) {
            log.warn('Git not available. Falling back to full scan.');
            log.blank();
          }
          // Delegate to full scan
          const result = await runEslint({
            preset,
            targetPath: resolvedPath.toString(),
            debugTiming: opts.debugTiming,
            inlineSuppressions,
          });
          result.integrity = await integrityFor();
          handleResults(result, opts, preset, 'full', 0, inCI, resolvedSarifPath, baseline);
          return;
        }

        // With --integrity, deleted tests or config-only changes still need
        // analysis even though there is no JS/TS file to lint.
        if (integrityOption !== 'off') {
          if (!opts.json && !opts.sarif) {
            log.blank();
            log.print(`  ${chalk.yellow('⚠')}  No changed JS/TS files to lint — running check-integrity analysis only`);
          }
          const empty: RunResult = {
            files: [], totalErrors: 0, totalWarnings: 0, totalIssues: 0, filesScanned: 0,
            ruleBreakdown: new Map(), topFiles: [], durationMs: 0, ecosystemIssues: [], parserErrors: [],
            ignoredFiles: [], tsParserAvailable: true, suppressedIssues: [], inlineSuppressions: inlineSuppressions ?? 'allow',
          };
          empty.integrity = await integrityFor();
          handleResults(empty, opts, preset, changedResult.mode === 'staged' ? 'staged' : 'changed', 0, inCI, resolvedSarifPath, baseline);
          return;
        }

        // Explicit warning when zero files — never silent
        if (!opts.json && !opts.sarif) {
          log.blank();
          log.print(`  ${chalk.yellow('⚠')}  No changed JS/TS files detected — nothing to scan`);
          if (changedResult.zeroFilesReason) {
            log.print(chalk.dim(`     ${changedResult.zeroFilesReason}`));
          }
          if (changedResult.filteredOut > 0) {
            log.print(chalk.dim(`     (${changedResult.filteredOut} file${changedResult.filteredOut !== 1 ? 's' : ''} filtered out)`));
          }
          if (!opts.debugGit) {
            log.print(chalk.dim('     Run with --debug-git for full git resolution trace.'));
          }
          if (integrity) printIntegrityStatus(integrity);
          log.blank();
        } else if (opts.json) {
          console.log(JSON.stringify({
            version: PKG_VERSION,
            preset,
            scanMode: changedResult.mode,
            changedFiles: 0,
            filesScanned: 0,
            totalIssues: 0,
            totalErrors: 0,
            totalWarnings: 0,
            zeroFilesReason: changedResult.zeroFilesReason,
            debugInfo: opts.debugGit ? changedResult.debugInfo : undefined,
            signalSummary: { high: 0, medium: 0, low: 0, informational: 0, ecosystemIssues: 0, parserErrors: 0 },
          }, null, 2));
        }
        process.exit(0);
        return;
      }

      // ── Scan changed files ─────────────────────────────────────────────────
      if (spinner) {
        spinner.text = chalk.dim(`Scanning ${changedResult.files.length} changed file${changedResult.files.length !== 1 ? 's' : ''}…`);
      }

      const result = await runEslint({
        preset,
        targetPath: resolvedPath.toString(),
        files: changedResult.files,
        debugTiming: opts.debugTiming,
        inlineSuppressions,
      });
      result.integrity = await integrityFor();

      spinner?.stop();

      const scanMode: 'full' | 'changed' | 'staged' =
        changedResult.mode === 'staged' ? 'staged' : 'changed';
      handleResults(integrity ? mergeTestIntegrity(result, integrity, cwd) : result, opts, preset, scanMode, changedResult.files.length, inCI, resolvedSarifPath, baseline, integrity);
    });
}

// ─── Shared result handler ────────────────────────────────────────────────────

interface BaselineContext {
  /** Baseline path relative to cwd, POSIX separators (for output). */
  path: string;
  file: import('../utils/baseline.js').BaselineFile;
}

function handleResults(
  scanResult: RunResult,
  opts: {
    failOn: string;
    json?: boolean;
    sarif?: boolean;
    sarifOutput?: string;
    sarifStdout?: boolean;
    githubSummary?: boolean;
    maxWarnings?: number;
    verbose?: boolean;
    quiet?: boolean;
    path: string;
    preset?: string;
    debugGit?: boolean;
    debugSarif?: boolean;
    debugSarifPaths?: boolean;
    debugSarifPersistence?: boolean;
  },
  preset: string,
  scanMode: 'full' | 'changed' | 'staged',
  changedFilesCount: number,
  inCI: boolean,
  resolvedSarifPath?: string,
  baseline?: BaselineContext,
  integrity: TestIntegrityReport | null = null,
): void {
  // ── Baseline filtering ─────────────────────────────────────────────────────
  // Everything downstream (annotations, summary, SARIF, JSON, exit code) sees
  // only findings that are new relative to the baseline.
  const filtered = baseline ? filterBaselinedIssues(scanResult, baseline.file) : undefined;
  const result = filtered?.result ?? scanResult;
  const baselineSuppressed = filtered?.suppressed;

  // ── GitHub integrations ────────────────────────────────────────────────────
  if (inCI || opts.githubSummary) {
    writeGitHubSummary(result, { preset, scanMode, changedFilesCount, baselineSuppressed });
    writeGitHubOutputs(result, opts.sarifOutput);
    // stdout must stay valid JSON/SARIF when it carries machine-readable output.
    const stdoutIsData = opts.json || (Boolean(opts.sarif) && !resolvedSarifPath);
    emitGitHubAnnotations(result, stdoutIsData ? process.stderr : process.stdout);
  }

  // ── SARIF mode ─────────────────────────────────────────────────────────────
  if (opts.sarif) {
    // Resolve repo root — in GitHub Actions GITHUB_WORKSPACE is the checkout root.
    // URIs are repository-relative even when the scan runs in a subdirectory.
    const repoRoot = repoRootFor();
    // Code Scanning cannot anchor alerts to files that no longer exist (deleted test files).
    const sarifResult = withRepoRelativePaths({ ...result, files: result.files.filter((f) => fs.existsSync(path.resolve(f.filePath))) });
    const sarifLog = buildSarifLog(sarifResult, undefined, repoRoot);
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

    // Write to file if a path was resolved (CI default or explicit --sarif-output)
    if (resolvedSarifPath) {
      fs.writeFileSync(resolvedSarifPath, sarifJson, 'utf-8');
      if (opts.debugSarif) {
        process.stderr.write(`[debug-sarif] SARIF written to: ${resolvedSarifPath}\n`);
      }
    } else {
      // stdout mode: local usage or --sarif-stdout
      console.log(sarifJson);
    }
    process.exit(getFailOnExitCode(result, opts.failOn, opts.maxWarnings));
    return;
  }

  // ── JSON mode ──────────────────────────────────────────────────────────────
  if (opts.json) {
    const signalSummary = buildSignalSummary(result);
    const jsonOutput = {
      version: PKG_VERSION,
      preset,
      scanMode,
      scannedPath: opts.path,
      filesScanned: result.filesScanned,
      changedFilesCount,
      totalErrors: result.totalErrors,
      totalWarnings: result.totalWarnings,
      totalIssues: result.totalIssues,
      durationMs: result.durationMs,
      signalSummary,
      ruleBreakdown: Object.fromEntries(result.ruleBreakdown),
      topFiles: result.topFiles,
      files: result.files,
      ecosystemIssues: result.ecosystemIssues,
      parserErrors: result.parserErrors,
      tsParserAvailable: result.tsParserAvailable,
      inlineSuppressions: result.inlineSuppressions,
      suppressedIssues: result.suppressedIssues ?? [],
      integrity: result.integrity ? integrityJson(result.integrity) : undefined,
      baseline: baseline
        ? { path: baseline.path, mode: baseline.file.mode, preset: baseline.file.preset, suppressed: baselineSuppressed }
        : undefined,
      ...(integrity ? { testIntegrity: integrity } : {}),
    };
    console.log(JSON.stringify(jsonOutput, null, 2));
    process.exit(getFailOnExitCode(result, opts.failOn, opts.maxWarnings));
    return;
  }

  // ── Human-readable output ──────────────────────────────────────────────────
  const scanModeLabel = scanMode === 'changed'
    ? 'Changed files'
    : scanMode === 'staged'
    ? 'Staged files'
    : 'Full scan';

  const modeTag = changedFilesCount > 0
    ? `${changedFilesCount} changed`
    : '';

  // log.summary was renamed to log.scanStats; this call crashed human-readable `changed` output.
  log.scanStats(
    result.filesScanned,
    result.files.filter((f) => f.issues.length > 0).length,
    result.durationMs,
    `${preset} · ${scanModeLabel}${modeTag ? ` (${modeTag})` : ''}`,
  );

  if (baseline && baselineSuppressed !== undefined) {
    log.info(
      `Baseline ${chalk.white(baseline.path)}: ${baselineSuppressed} existing finding${baselineSuppressed !== 1 ? 's' : ''} hidden — showing only new findings`,
    );
  }
  if (integrity) printIntegrityStatus(integrity);

  const unchecked = uncheckedFilesLine(result);
  if (unchecked) {
    log.blank();
    log.error(`${unchecked}. Fix these parse errors; the scan exits 2 until then (or use --fail-on none).`);
    for (const pe of result.parserErrors.slice(0, 10)) log.print(chalk.dim(`     ${pe.filePath}:${pe.line}  ${pe.message}`));
    log.blank();
  }
  if (result.totalIssues === 0) {
    // With unchecked files listed above, the change is not clean.
    if (!unchecked) {
      log.blank();
      log.success(baseline
        ? `No new AI issues relative to the baseline — ${result.filesScanned} file${result.filesScanned !== 1 ? 's' : ''} scanned`
        : `No AI issues found — ${result.filesScanned} file${result.filesScanned !== 1 ? 's' : ''} scanned, all clean`);
      log.blank();
    }
  } else {
    const verbose = opts.verbose ?? false;
    const quiet = opts.quiet ?? false;
    const { actionableFiles, informationalFiles } = partitionByTier(result, quiet);

    // Category summary
    log.section('Summary by Category');
    const categoryErrors: Record<string, number> = {};
    const categoryWarnings: Record<string, number> = {};
    for (const file of actionableFiles) {
      for (const issue of file.issues) {
        const cat = RULE_CATEGORY[issue.ruleId] ?? 'Other';
        if (issue.severity === 2) categoryErrors[cat] = (categoryErrors[cat] ?? 0) + 1;
        else categoryWarnings[cat] = (categoryWarnings[cat] ?? 0) + 1;
      }
    }
    const allCategories = new Set([...CATEGORY_ORDER, ...Object.keys(categoryErrors), ...Object.keys(categoryWarnings)]);
    const sortedCats = [...allCategories].filter((c) => (categoryErrors[c] ?? 0) + (categoryWarnings[c] ?? 0) > 0)
      .sort((a, b) => {
        const ai = CATEGORY_ORDER.indexOf(a), bi = CATEGORY_ORDER.indexOf(b);
        if (ai !== -1 && bi !== -1) return ai - bi;
        if (ai !== -1) return -1;
        if (bi !== -1) return 1;
        return a.localeCompare(b);
      });
    for (const cat of sortedCats) {
      const icon = CATEGORY_ICONS[cat] ?? '⚪';
      log.category(icon, cat, categoryErrors[cat] ?? 0, categoryWarnings[cat] ?? 0);
    }
    log.blank();
    log.print(`  ${chalk.bold('Total:')} ${formatIssueCount(result.totalErrors, result.totalWarnings)}`);
    log.blank();

    if (actionableFiles.length > 0) {
      log.section('Issues by File');
      log.blank();
      renderIssuesByFile({ ...result, files: actionableFiles }, verbose, quiet);
    }

    const totalInfoCount = informationalFiles.reduce((n, f) => n + f.issues.length, 0);
    if (totalInfoCount > 0 && !quiet) {
      if (verbose) {
        log.section('Informational Hints');
        log.print(chalk.dim('  Stylistic hints with higher false-positive rate — review before acting.'));
        log.blank();
        renderIssuesByFile({ ...result, files: informationalFiles }, true, false);
      } else {
        log.blank();
        log.print(`  ${chalk.gray('▸')}  ${chalk.gray(`${totalInfoCount} informational hint${totalInfoCount !== 1 ? 's' : ''} — run with ${chalk.cyan('--verbose')} to expand`)}`);
      }
    }
  }

  renderSuppressedIssues(result);
  if (result.integrity) renderIntegrity(result.integrity);

  // Ecosystem issues
  if (result.ecosystemIssues.length > 0) {
    log.ecosystemSection('ESLint Config Issues');
    log.print(chalk.dim('  These issues come from your project\'s ESLint config, not from ai-guard.'));
    log.blank();
    const seen = new Map<string, { issue: EcosystemIssue; count: number }>();
    for (const issue of result.ecosystemIssues) {
      const key = `${issue.ruleId ?? 'null'}::${issue.message}`;
      const existing = seen.get(key);
      if (existing) { existing.count++; } else { seen.set(key, { issue, count: 1 }); }
    }
    for (const { issue, count } of seen.values()) {
      log.ecosystemIssue(issue, count);
    }
    log.blank();
  }

  log.divider();
  log.blank();
  log.section('Next Steps');
  if (result.totalIssues > 0 && baseline) {
    log.info(`Run ${chalk.cyan('ai-guard baseline --save')} after fixing or accepting these to update the baseline`);
    log.info(`Run ${chalk.cyan('ai-guard report')}   to generate a shareable HTML report`);
  } else if (result.totalIssues > 0) {
    log.info(`Run ${chalk.cyan('ai-guard baseline')} to save these issues and track only new ones`);
    log.info(`Run ${chalk.cyan('ai-guard report')}   to generate a shareable HTML report`);
  }
  if (result.ecosystemIssues.length > 0) {
    log.info(`Run ${chalk.cyan('ai-guard doctor')}   to diagnose ESLint config issues`);
  }
  log.blank();

  process.exit(getFailOnExitCode(result, opts.failOn, opts.maxWarnings));
}

// ─── Fail-on exit code logic ──────────────────────────────────────────────────

/**
 * Determine exit code based on --fail-on level.
 * Uses ISSUE_CONFIDENCE lookup (statically imported) for tier resolution.
 */
export function getFailOnExitCode(
  result: RunResult,
  failOn: string,
  maxWarnings?: number,
): number {
  // Lint findings follow --fail-on; check integrity contributes only in
  // enforce mode (1 = blocking finding, 2 = analysis could not run).
  return Math.max(resolveExitCode(result, failOn, maxWarnings), integrityExitCode(result.integrity));
}

function renderIntegrity(envelope: IntegrityEnvelope): void {
  log.section('Check Integrity');
  const lines = integrityTextLines(envelope);
  for (const line of lines) {
    if (line.startsWith('  HIGH')) log.print(chalk.red(line));
    else if (line.startsWith('  advisory')) log.print(chalk.yellow(line));
    else if (line.startsWith('            ')) log.print(chalk.white(line));
    else log.print(`  ${chalk.gray(line)}`);
  }
  log.blank();
}

// ─── Test integrity ───────────────────────────────────────────────────────────

/** Adds test-integrity findings to a lint result as ai-guard/test-integrity/* issues. */
export function mergeTestIntegrity(result: RunResult, integrity: TestIntegrityReport, cwd: string): RunResult {
  if (integrity.findings.length === 0) return result;
  const root = integrityRoot(cwd);
  const files = new Map<string, FileResult>(result.files.map((f) => [canonicalPath(f.filePath), { ...f, issues: [...f.issues] }]));
  const ruleBreakdown = new Map(result.ruleBreakdown);
  let totalErrors = result.totalErrors;
  let totalWarnings = result.totalWarnings;

  for (const finding of integrity.findings) {
    const abs = path.resolve(root, finding.file);
    let file = files.get(abs);
    if (!file) {
      file = { filePath: path.relative(canonicalPath(cwd), abs), issues: [], errorCount: 0, warningCount: 0 };
      files.set(abs, file);
    }
    const ruleId = `ai-guard/test-integrity/${finding.check}`;
    const severity = finding.severity === 'error' ? 2 : 1;
    const details = finding.details?.length ? ` [${finding.details.join('; ')}]` : '';
    file.issues.push({
      ruleId,
      severity,
      message: finding.message + details,
      line: finding.line,
      column: 1,
      confidence: finding.severity === 'error' ? 'high' : 'medium',
      category: ISSUE_CATEGORY[ruleId],
      remediation: ISSUE_REMEDIATION[ruleId],
    });
    if (severity === 2) {
      file.errorCount++;
      totalErrors++;
    } else {
      file.warningCount++;
      totalWarnings++;
    }
    ruleBreakdown.set(ruleId, (ruleBreakdown.get(ruleId) ?? 0) + 1);
  }

  const merged = [...files.values()];
  return {
    ...result,
    files: merged,
    totalErrors,
    totalWarnings,
    totalIssues: totalErrors + totalWarnings,
    ruleBreakdown,
    topFiles: merged.map((f) => ({ path: f.filePath, count: f.issues.length })).filter((f) => f.count > 0).sort((a, b) => b.count - a.count).slice(0, 5),
  };
}

function integrityRoot(cwd: string): string {
  try {
    return canonicalPath(require('child_process').execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }).trim());
  } catch {
    return cwd;
  }
}

function printIntegrityStatus(integrity: TestIntegrityReport): void {
  for (const error of integrity.errors) {
    log.warn(`Test integrity: ${error.message}${error.file ? ` (${error.file})` : ''}`);
  }
  if (integrity.findings.length === 0 && integrity.errors.length === 0) {
    log.print(`  ${chalk.green('✔')}  Test integrity: no weakened, skipped or focused tests (${integrity.testFilesAnalyzed} test file${integrity.testFilesAnalyzed === 1 ? '' : 's'} vs ${integrity.base})`);
  } else if (integrity.findings.length > 0) {
    log.print(`  ${chalk.yellow('!')}  Test integrity: ${integrity.findings.length} finding${integrity.findings.length === 1 ? '' : 's'} vs ${integrity.base} (listed with the issues below)`);
  }
}
