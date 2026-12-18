/**
 * verify-deps.ts — check npm and PyPI dependencies against their registry: the
 * ones a change added (default), every declared dependency (--all), or
 * packages named directly. npm dependencies come from package.json; Python
 * ones from requirements files, pyproject.toml and Pipfile. Shared by the CLI
 * command and tests.
 */

import childProcess from 'child_process';
import path from 'path';
import { canonicalPath } from '../../../src/utils/canonical-path.js';
import { getChangeSet } from '../change-set.js';
import { assessPackages, type PackageAssessment, type DepFinding, type PackageFacts, type Verdict } from './assess.js';
import { addedDependencies, allDependencies, listManifests, localPackageNames, type DependencyEntry } from './dependencies.js';
import { parsePackageArg, type PackageRequest } from './package-spec.js';
import { readRegistryConfig } from './registry-config.js';
import { cooldownTip, detectPackageManager, readReleaseCooldown, type ReleaseCooldown } from './cooldown.js';
import type { PackageManager } from './install-command.js';
import { RegistryClient } from './registry.js';
import { addOpenSsfFindings, openSsfFromEnv, type OpenSsfClient } from './openssf.js';
import { assessPypiPackages, parsePythonToolArg, PypiClient, readPypiIndexConfig, type PypiIndexConfig } from './pypi.js';
import { addedPythonDependencies, isPythonManifest, readPythonManifest, type PythonDependencyEntry } from './python-dependencies.js';
import fs from 'fs';
import type { RunResult, FileResult } from '../eslint-runner.js';

export interface DepsReportItem {
  /** Manifest the dependency was added to (package.json, requirements.txt, pyproject.toml...); null for packages named on the command line. */
  manifest: string | null;
  /** Registry the package comes from. */
  ecosystem: 'npm' | 'pypi';
  field: string | null;
  line: number | null;
  name: string;
  spec: string | null;
  verdict: Verdict;
  reason?: string;
  findings: DepFinding[];
  facts?: PackageFacts;
  similarTo?: string;
}

export interface DepsReport {
  success: boolean;
  root: string;
  mode: 'added' | 'all' | 'packages';
  /** What the change was compared with (added mode). */
  base: string | null;
  packages: DepsReportItem[];
  checked: number;
  blocked: number;
  warnings: number;
  skipped: number;
  unchecked: number;
  errors: Array<{ code: string; message: string; file?: string }>;
  /** The project's package manager, from package.json or its lockfile; null when unknown. */
  packageManager: PackageManager | null;
  /** Release cooldown that package manager enforces, if any. */
  cooldown: ReleaseCooldown | null;
  /** How to turn a cooldown on, when none is in effect. */
  cooldownTip: string | null;
  durationMs: number;
}

export interface VerifyDepsOptions {
  cwd: string;
  base?: string;
  staged?: boolean;
  all?: boolean;
  /** Check these package arguments instead of manifests. `pypi:name` names a Python package. */
  packages?: string[];
  /** Treat every named package as a PyPI package. */
  pypi?: boolean;
  minAgeDays?: number;
  minWeeklyDownloads?: number;
  /** Fresh-release window in hours (default 24; 0 turns the check off). */
  freshHours?: number;
  client?: RegistryClient;
  pypiClient?: PypiClient;
  /** Which index Python packages come from; by default read from the environment and configuration. */
  pypiIndex?: PypiIndexConfig;
  confirmRegistry?: (cwd: string, name: string) => boolean;
  now?: () => number;
  /** OSV and deps.dev lookups (OpenSSF data); null turns them off. Default: on unless AI_GUARD_OPENSSF=off. */
  openSsf?: OpenSsfClient | null;
}

function gitRoot(cwd: string): string {
  try {
    return canonicalPath(childProcess.execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim());
  } catch {
    return path.resolve(cwd);
  }
}

function emptyReport(root: string, mode: DepsReport['mode'], start: number): DepsReport {
  return { success: true, root, mode, base: null, packages: [], checked: 0, blocked: 0, warnings: 0, skipped: 0, unchecked: 0, errors: [], packageManager: null, cooldown: null, cooldownTip: null, durationMs: Date.now() - start };
}

type ManifestEntry = Pick<DependencyEntry, 'manifest' | 'line'> & { field: string; customIndex?: string };

function toItem(a: PackageAssessment, entry: ManifestEntry | null): DepsReportItem {
  return {
    manifest: entry?.manifest ?? null,
    ecosystem: a.request.ecosystem === 'pypi' ? 'pypi' : 'npm',
    field: entry?.field ?? null,
    line: entry?.line ?? null,
    name: a.request.name,
    spec: a.request.spec,
    verdict: a.verdict,
    ...(a.reason ? { reason: a.reason } : {}),
    findings: a.findings,
    ...(a.facts ? { facts: a.facts } : {}),
    ...(a.similarTo ? { similarTo: a.similarTo } : {}),
  };
}

export async function verifyDeps(options: VerifyDepsOptions): Promise<DepsReport> {
  const start = Date.now();
  const mode: DepsReport['mode'] = options.packages && options.packages.length > 0 ? 'packages' : options.all ? 'all' : 'added';
  let root = gitRoot(options.cwd);
  const report = emptyReport(root, mode, start);
  const requests: Array<{ request: PackageRequest; entry: ManifestEntry | null }> = [];
  const pyRequests: Array<{ request: PackageRequest; entry: PythonDependencyEntry | null }> = [];

  if (mode === 'packages') {
    root = path.resolve(options.cwd);
    report.root = root;
    for (const arg of options.packages ?? []) {
      const python = options.pypi || /^pypi:/i.test(arg);
      const request = python ? parsePythonToolArg(arg.replace(/^pypi:/i, '')) : parsePackageArg(arg.replace(/^npm:(?=[^@]*$|@)/i, ''));
      if (request && python) pyRequests.push({ request, entry: null });
      else if (request) requests.push({ request, entry: null });
      else report.errors.push({ code: 'NOT_A_REGISTRY_PACKAGE', message: `"${arg}" is not a${python ? ' PyPI' : 'n npm registry'} package name` });
    }
  } else {
    const manifests = listManifests(root);
    const local = localPackageNames(root, manifests);
    if (mode === 'all') {
      const { entries, errors } = allDependencies(root, manifests, local);
      report.errors.push(...errors.map((e) => ({ code: 'INVALID_MANIFEST', ...e })));
      requests.push(...entries.map((entry) => ({ request: entry.request, entry })));
      for (const file of listManifests(root, isPythonManifest)) {
        let text: string;
        try {
          text = fs.readFileSync(path.join(root, file), 'utf8');
        } catch (error) {
          report.errors.push({ code: 'INVALID_MANIFEST', file, message: `Could not read ${file}: ${error instanceof Error ? error.message : String(error)}` });
          continue;
        }
        const read = readPythonManifest(file, text);
        if (read.error) report.errors.push({ code: 'INVALID_MANIFEST', file, message: read.error });
        pyRequests.push(...read.entries.map((entry) => ({ request: entry.request, entry })));
      }
    } else {
      try {
        const changeSet = getChangeSet({ cwd: options.cwd, base: options.base, staged: options.staged });
        report.base = changeSet.baseLabel;
        const { entries, errors } = addedDependencies(changeSet, local);
        report.errors.push(...errors.map((e) => ({ code: 'INVALID_MANIFEST', ...e })));
        requests.push(...entries.map((entry) => ({ request: entry.request, entry })));
        const py = addedPythonDependencies(changeSet);
        report.errors.push(...py.errors.map((e) => ({ code: 'INVALID_MANIFEST', ...e })));
        pyRequests.push(...py.entries.map((entry) => ({ request: entry.request, entry })));
      } catch (error) {
        report.success = false;
        report.errors.push({ code: 'GIT_FAILED', message: error instanceof Error ? error.message : String(error) });
        report.durationMs = Date.now() - start;
        return report;
      }
    }
  }

  report.packageManager = detectPackageManager(root);
  report.cooldown = report.packageManager ? readReleaseCooldown(root, report.packageManager) : null;
  report.cooldownTip = report.cooldown && report.cooldown.minutes > 0 ? null : cooldownTip(report.packageManager);

  const assessments = await assessPackages(requests.map((r) => r.request), {
    client: options.client ?? new RegistryClient(),
    registryConfig: readRegistryConfig(root),
    cwd: root,
    minAgeDays: options.minAgeDays,
    minWeeklyDownloads: options.minWeeklyDownloads,
    confirmRegistry: options.confirmRegistry,
    now: options.now,
    freshHours: options.freshHours,
    cooldown: report.cooldown,
  });

  // Entries from a requirements file or Pipfile that names its own index are not looked up.
  const lookups = pyRequests.filter((r) => !r.entry?.customIndex);
  const pyAssessments = lookups.length === 0 ? [] : await assessPypiPackages(lookups.map((r) => r.request), {
    client: options.pypiClient ?? new PypiClient(),
    index: options.pypiIndex ?? readPypiIndexConfig(root),
    minAgeDays: options.minAgeDays,
    freshHours: options.freshHours,
    now: options.now,
  });

  // OpenSSF data: known malicious versions and vulnerabilities (OSV), Scorecard (deps.dev).
  const openSsf = options.openSsf === undefined ? openSsfFromEnv() : options.openSsf;
  const enriched = await addOpenSsfFindings([...assessments, ...pyAssessments], openSsf, {
    onError: (message) => report.errors.push({ code: 'OSV_UNAVAILABLE', message }),
  });
  report.packages = enriched.slice(0, assessments.length).map((a, i) => toItem(a, requests[i].entry));
  const pyEnriched = enriched.slice(assessments.length);
  const byRequest = new Map(lookups.map((r, i) => [r, pyEnriched[i]]));
  for (const r of pyRequests) {
    const a = byRequest.get(r) ?? { request: r.request, verdict: 'skipped' as const, reason: `installed from another index (${r.entry?.customIndex ?? 'unknown'})`, findings: [] };
    report.packages.push(toItem(a, r.entry));
  }
  for (const item of report.packages) {
    if (item.verdict === 'skipped') report.skipped++;
    else if (item.verdict === 'unchecked') report.unchecked++;
    else report.checked++;
    if (item.verdict === 'block') report.blocked++;
    if (item.verdict === 'warning') report.warnings++;
  }
  report.durationMs = Date.now() - start;
  return report;
}

const WARNING_LEVELS = new Set(['warning', 'warnings', 'any']);

/**
 * 0: nothing at the --fail-on level. 1: findings at that level.
 * 2: some packages could not be checked (network) or Git failed — never a silent pass.
 */
export function depsExitCode(report: DepsReport, failOn: string): number {
  if (!report.success) return 2;
  if (failOn === 'none') return 0;
  const failing = WARNING_LEVELS.has(failOn) ? report.blocked + report.warnings : report.blocked;
  if (failing > 0) return 1;
  return report.unchecked > 0 ? 2 : 0;
}

/** Findings as a RunResult, for SARIF and GitHub annotations. Only entries with a package.json location. */
export function depsToRunResult(report: DepsReport): RunResult {
  const byFile = new Map<string, FileResult>();
  const ruleBreakdown = new Map<string, number>();
  let errors = 0;
  let warnings = 0;
  for (const item of report.packages) {
    if (!item.manifest || item.line === null) continue;
    const filePath = path.join(report.root, item.manifest);
    let file = byFile.get(filePath);
    for (const f of item.findings) {
      if (!file) {
        file = { filePath, issues: [], errorCount: 0, warningCount: 0 };
        byFile.set(filePath, file);
      }
      const severity = f.severity === 'error' ? 2 : 1;
      const ruleId = `ai-guard/deps/${f.check}`;
      file.issues.push({ ruleId, severity, message: f.message, line: item.line, column: 1 });
      if (severity === 2) { file.errorCount++; errors++; } else { file.warningCount++; warnings++; }
      ruleBreakdown.set(ruleId, (ruleBreakdown.get(ruleId) ?? 0) + 1);
    }
  }
  const files = [...byFile.values()];
  return {
    files,
    totalErrors: errors,
    totalWarnings: warnings,
    totalIssues: errors + warnings,
    filesScanned: new Set(report.packages.map((p) => p.manifest).filter(Boolean)).size,
    ruleBreakdown,
    topFiles: files.map((f) => ({ path: f.filePath, count: f.issues.length })).sort((a, b) => b.count - a.count).slice(0, 5),
    durationMs: report.durationMs,
    ecosystemIssues: [],
    parserErrors: [],
    ignoredFiles: [],
    tsParserAvailable: true,
  };
}
