/**
 * ai_guard_check_package: check npm or PyPI packages before installing them.
 *
 * npm: contacts registry.npmjs.org and api.npmjs.org. Packages that the
 * workspace installs from a private registry (.npmrc, .yarnrc.yml,
 * bunfig.toml) are skipped, so their names are never sent to the public
 * registry.
 * PyPI (ecosystem "pypi"): contacts pypi.org, unless the workspace installs
 * Python packages from another index (pip.conf, uv, Poetry, PDM, Pipfile).
 */
import { assessPackages, type PackageAssessment } from '../../../cli/utils/deps/assess.js';
import { parsePackageArg, type PackageRequest } from '../../../cli/utils/deps/package-spec.js';
import { readRegistryConfig } from '../../../cli/utils/deps/registry-config.js';
import { detectPackageManager, readReleaseCooldown } from '../../../cli/utils/deps/cooldown.js';
import { RegistryClient } from '../../../cli/utils/deps/registry.js';
import { assessPypiPackages, parsePythonToolArg, PypiClient, readPypiIndexConfig } from '../../../cli/utils/deps/pypi.js';
import { addOpenSsfFindings, openSsfFromEnv, type OpenSsfClient } from '../../../cli/utils/deps/openssf.js';
import { getWorkspaceRoot } from '../utils/workspace.js';
import type { CheckPackageResult, CheckedPackage } from '../types.js';

export const MAX_PACKAGES = 20;

function toResult(input: string, a: PackageAssessment): CheckedPackage {
  return {
    input,
    name: a.request.name,
    spec: a.request.spec,
    verdict: a.verdict,
    ...(a.reason ? { reason: a.reason } : {}),
    findings: a.findings,
    ...(a.facts ? { facts: a.facts } : {}),
    ...(a.similarTo ? { similarTo: a.similarTo } : {}),
  };
}

export async function checkPackageTool(
  input: { packages: string[]; ecosystem?: 'npm' | 'pypi'; minAgeDays?: number; minWeeklyDownloads?: number; freshHours?: number },
  workspace = getWorkspaceRoot(),
  client: RegistryClient = new RegistryClient(),
  pypiClient: PypiClient = new PypiClient(),
  openSsf: OpenSsfClient | null = openSsfFromEnv(),
): Promise<CheckPackageResult> {
  const results: CheckedPackage[] = [];
  const requests: Array<{ input: string; request: PackageRequest }> = [];
  const pypi = input.ecosystem === 'pypi';
  for (const raw of input.packages.slice(0, MAX_PACKAGES)) {
    const request = pypi ? parsePythonToolArg(raw) : parsePackageArg(raw);
    if (request) requests.push({ input: raw, request });
    else results.push({ input: raw, name: raw, spec: null, verdict: 'skipped', reason: `not a${pypi ? ' PyPI' : 'n npm registry'} package (git, URL, path or invalid name)`, findings: [] });
  }

  const registryAssessments = pypi ? await assessPypiPackages(requests.map((r) => r.request), {
    client: pypiClient,
    index: readPypiIndexConfig(workspace),
    minAgeDays: input.minAgeDays,
    freshHours: input.freshHours,
  }) : await assessPackages(requests.map((r) => r.request), {
    client,
    registryConfig: readRegistryConfig(workspace),
    cwd: workspace,
    minAgeDays: input.minAgeDays,
    minWeeklyDownloads: input.minWeeklyDownloads,
    freshHours: input.freshHours,
    cooldown: ((pm) => (pm ? readReleaseCooldown(workspace, pm) : null))(detectPackageManager(workspace)),
  });
  const osvErrors: string[] = [];
  const assessments = await addOpenSsfFindings(registryAssessments, openSsf, { onError: (m) => osvErrors.push(m) });
  results.push(...assessments.map((a, i) => toResult(requests[i].input, a)));

  const unchecked = results.filter((r) => r.verdict === 'unchecked');
  const blocked = results.filter((r) => r.verdict === 'block');
  const fresh = results.filter((r) => r.findings.some((f) => f.check === 'fresh-release'));
  return {
    success: true,
    status: unchecked.length > 0 ? 'partial' : 'complete',
    // Only a complete check can say "safe": a package that could not be looked up is not known to be safe,
    // and neither is a release published in the last day (ask the user, or use the previous version).
    safeToInstall: blocked.length === 0 && unchecked.length === 0 && fresh.length === 0,
    packages: results,
    errors: [
      ...unchecked.map((r) => ({ code: 'REGISTRY_UNAVAILABLE', message: `${r.name}: ${r.reason ?? 'could not be checked'}` })),
      ...osvErrors.map((message) => ({ code: 'OSV_UNAVAILABLE', message })),
    ],
  };
}
