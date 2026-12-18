/**
 * install-guard.ts — check the packages in a shell command before it runs
 * (Claude Code PreToolUse hook, opt-in).
 *
 *   deny  the command cannot install what was intended: the package or
 *         version does not exist, or npm replaced it with a security
 *         placeholder. Claude sees the reason and can fix the name.
 *   ask   the package looks malicious (look-alike or install script on a new
 *         or obscure package), or the version was published in the last day
 *         and the package manager has no cooldown that covers it. The user
 *         decides; Claude is told why.
 *   none  warnings are passed to Claude as context; clean installs are silent.
 *
 * Anything uncertain lets the command through: network failures, private
 * registries, a check that runs out of time.
 */

import fs from 'fs';
import path from 'path';
import { parseInstallCommands, parsePythonInstallCommands } from './install-command.js';
import { assessPypiPackages, PypiClient, pypiLabel, readPypiIndexConfig, type PypiIndexConfig } from './pypi.js';
import { ASK_DEP_CHECKS, assessPackages, FACT_DEP_CHECKS, type PackageAssessment } from './assess.js';
import { cooldownTip, readReleaseCooldown, type ReleaseCooldown } from './cooldown.js';
import { readRegistryConfig, type RegistryConfig } from './registry-config.js';
import { RegistryClient } from './registry.js';
import { addOpenSsfFindings, openSsfFromEnv, type OpenSsfClient } from './openssf.js';
import type { PackageRequest } from './package-spec.js';

export interface InstallGuardOptions {
  client?: RegistryClient;
  registryConfig?: RegistryConfig;
  confirmRegistry?: (cwd: string, name: string) => boolean;
  /** Give up and let the command run after this long. */
  timeoutMs?: number;
  now?: () => number;
  /** Fresh-release window in hours (default: AI_GUARD_FRESH_HOURS, else 24; 0 turns it off). */
  freshHours?: number;
  /** Release cooldown in effect; by default read from the command's package manager configuration. */
  cooldown?: ReleaseCooldown | null;
  /** PyPI client for Python installs (pip, uv, pipx, Poetry, PDM, Pipenv, Rye). */
  pypiClient?: PypiClient;
  /** Which index Python packages come from; by default read from the environment and configuration. */
  pypiIndex?: PypiIndexConfig;
  /** OSV lookup for known malicious versions; null turns it off. Default: on unless AI_GUARD_OPENSSF=off. */
  openSsf?: OpenSsfClient | null;
}

/** AI_GUARD_FRESH_HOURS, when it is a number of 0 or more. */
export function freshHoursFromEnv(env: NodeJS.ProcessEnv = process.env): number | undefined {
  const raw = env.AI_GUARD_FRESH_HOURS;
  if (raw === undefined || raw.trim() === '') return undefined;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

export interface InstallGuardResult {
  decision: 'deny' | 'ask' | null;
  /** deny: shown to Claude. ask: shown to the user in the permission prompt. */
  reason: string | null;
  /** Shown to Claude next to the tool result. */
  context: string | null;
  assessments: PackageAssessment[];
}

/** npx and friends use a locally installed package instead of downloading one. */
export function isInstalledLocally(cwd: string, name: string, bin?: string): boolean {
  let dir = path.resolve(cwd);
  for (let i = 0; i < 40; i++) {
    const modules = path.join(dir, 'node_modules');
    if (fs.existsSync(path.join(modules, ...name.split('/'), 'package.json'))) return true;
    if (bin && ['', '.cmd', '.ps1'].some((ext) => fs.existsSync(path.join(modules, '.bin', `${bin}${ext}`)))) return true;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return false;
}

function label(req: PackageRequest): string {
  if (req.ecosystem === 'pypi') return pypiLabel(req);
  return req.spec ? `${req.name}@${req.spec}` : req.name;
}

function lines(items: PackageAssessment[], keep: (f: PackageAssessment['findings'][number]) => boolean = () => true): string {
  return items
    .flatMap((a) => a.findings.filter(keep).map((f) => `- ${label(a.request)}: ${f.message}`))
    .join('\n');
}

const isError = (f: PackageAssessment['findings'][number]): boolean => f.severity === 'error';
const isAsk = (f: PackageAssessment['findings'][number]): boolean => ASK_DEP_CHECKS.has(f.check);

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** Check the packages a command installs or runs. Null: nothing to say. */
export async function guardInstallCommand(command: string, cwd: string, options: InstallGuardOptions = {}): Promise<InstallGuardResult | null> {
  const parsed = parseInstallCommands(command);
  // A command that names another registry or index is not checked against the public one.
  const intents = parsed.some((i) => i.customRegistry) ? [] : parsed;
  const pyParsed = parsePythonInstallCommands(command);
  const pyIntents = pyParsed.some((i) => i.customIndex) ? [] : pyParsed;
  const requests = intents.flatMap((intent) => (intent.kind === 'run'
    ? intent.packages.filter((p) => !isInstalledLocally(cwd, p.name, intent.bin))
    : intent.packages));
  const pyRequests = pyIntents.flatMap((intent) => intent.packages);
  if (requests.length === 0 && pyRequests.length === 0) return null;

  // The cooldown of the package manager that runs the install. Downloads to run
  // (npx, dlx) are not assumed to honour it.
  const managers = new Set(intents.map((i) => i.manager));
  const manager = managers.size === 1 ? intents[0].manager : null;
  const cooldown = options.cooldown !== undefined
    ? options.cooldown
    : manager && intents.every((i) => i.kind === 'add') ? readReleaseCooldown(cwd, manager) : null;

  const freshHours = options.freshHours ?? freshHoursFromEnv();
  const npmCheck = requests.length === 0 ? Promise.resolve([]) : assessPackages(requests, {
    client: options.client ?? new RegistryClient({ timeoutMs: 4000 }),
    registryConfig: options.registryConfig ?? readRegistryConfig(cwd),
    cwd,
    confirmRegistry: options.confirmRegistry,
    now: options.now,
    freshHours,
    cooldown,
  });
  const pyCheck = pyRequests.length === 0 ? Promise.resolve([]) : (async (): Promise<PackageAssessment[]> => {
    const index = options.pypiIndex ?? readPypiIndexConfig(cwd);
    return assessPypiPackages(pyRequests, {
      client: options.pypiClient ?? new PypiClient({ timeoutMs: 4000 }),
      index: pyIntents.some((i) => i.excludeNewer) ? { ...index, excludeNewer: true } : index,
      now: options.now,
      freshHours,
    });
  })();
  const openSsf = options.openSsf === undefined ? openSsfFromEnv(process.env, { timeoutMs: 3000 }) : options.openSsf;
  // Scorecard lookups are skipped here: the hook runs before every install and has to be quick.
  const checked = Promise.all([npmCheck, pyCheck]).then(([npm, py]) => addOpenSsfFindings([...npm, ...py], openSsf, { scorecards: false }));
  const assessments = await withTimeout(checked, options.timeoutMs ?? 10_000);
  if (!assessments) return null;

  const facts = assessments.filter((a) => a.findings.some((f) => FACT_DEP_CHECKS.has(f.check)));
  const suspects = assessments.filter((a) => a.verdict === 'block' && !facts.includes(a));
  const fresh = assessments.filter((a) => !facts.includes(a) && a.findings.some(isAsk));
  const warned = assessments.filter((a) => a.verdict === 'warning' && !fresh.includes(a));

  if (facts.length > 0) {
    return {
      decision: 'deny',
      reason: `AI Guard checked the packages before this command ran. It would not install what you intended:\n${lines([...facts, ...suspects], isError)}\nFix the package name or version, then run the command again.`,
      context: null,
      assessments,
    };
  }
  if (suspects.length > 0 || fresh.length > 0) {
    const detail = [lines(suspects, isError), lines(fresh, isAsk)].filter((s) => s !== '').join('\n');
    const what = suspects.length > 0 ? 'a package that looks risky' : 'a release published in the last day';
    // The cooldown tip is about npm-family package managers.
    const npmFresh = fresh.some((a) => a.request.ecosystem !== 'pypi');
    const tip = npmFresh ? `\nTo have the package manager wait for new releases on every install, ${cooldownTip(manager)}.` : '';
    const pinHint = fresh.length > 0 && !npmFresh ? 'name==version' : 'name@version';
    const fallback = suspects.length > 0 ? 'use the package that was intended instead' : `install the previous version (${pinHint}) or wait`;
    return {
      decision: 'ask',
      reason: `AI Guard: this command installs ${what}.\n${detail}${tip}\nRun it anyway?`,
      context: `AI Guard asked the user to confirm this command:\n${detail}\nIf the user declines, ${fallback}.`,
      assessments,
    };
  }
  if (warned.length > 0) {
    return {
      decision: null,
      reason: null,
      context: `AI Guard checked the packages in this command:\n${lines(warned)}\nMention these to the user if they matter for the task.`,
      assessments,
    };
  }
  return null;
}
