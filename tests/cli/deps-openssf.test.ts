import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, it, expect } from 'vitest';
import { verifyDeps } from '../../cli/utils/deps/verify-deps';
import { guardInstallCommand } from '../../cli/utils/deps/install-guard';
import { RegistryClient } from '../../cli/utils/deps/registry';
import { established, NOW, startFakeRegistry, type FakePackage, type FakeRegistry } from '../helpers/fake-registry';
import { OpenSsfClient, addOpenSsfFindings, openSsfFromEnv } from '../../cli/utils/deps/openssf';
import { FACT_DEP_CHECKS, type PackageAssessment } from '../../cli/utils/deps/assess';

interface FakeData {
  /** "ecosystem:name@version" → vulnerability ids */
  batch?: Record<string, string[]>;
  vulns?: Record<string, { summary?: string; cwe?: string[] }>;
  /** "system:name@version" → source repository */
  repos?: Record<string, string>;
  scores?: Record<string, number>;
  fail?: boolean;
}

function fakeFetch(data: FakeData): { fetchImpl: typeof fetch; requests: string[] } {
  const requests: string[] = [];
  const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    requests.push(url);
    if (data.fail) throw new TypeError('fetch failed');
    if (url.endsWith('/v1/querybatch')) {
      const body = JSON.parse(String(init?.body)) as { queries: Array<{ package: { name: string; ecosystem: string }; version: string }> };
      return json({ results: body.queries.map((q) => {
        const ids = data.batch?.[`${q.package.ecosystem}:${q.package.name}@${q.version}`] ?? [];
        return ids.length > 0 ? { vulns: ids.map((id) => ({ id })) } : {};
      }) });
    }
    const vuln = /\/v1\/vulns\/([^/]+)$/.exec(url);
    if (vuln) {
      const v = data.vulns?.[decodeURIComponent(vuln[1])];
      return v ? json({ id: vuln[1], summary: v.summary ?? '', database_specific: { cwe_ids: v.cwe ?? [] } }) : json({}, 404);
    }
    const version = /\/v3\/systems\/([^/]+)\/packages\/([^/]+)\/versions\/([^/]+)$/.exec(url);
    if (version) {
      const repo = data.repos?.[`${version[1]}:${decodeURIComponent(version[2])}@${decodeURIComponent(version[3])}`];
      return json({ relatedProjects: repo ? [{ projectKey: { id: repo }, relationType: 'SOURCE_REPO' }] : [] });
    }
    const project = /\/v3\/projects\/([^/]+)$/.exec(url);
    if (project) {
      const score = data.scores?.[decodeURIComponent(project[1])];
      return score === undefined ? json({}, 404) : json({ scorecard: { date: '2026-12-01T00:00:00Z', overallScore: score } });
    }
    return json({}, 404);
  }) as typeof fetch;
  return { fetchImpl, requests };
}

function assessment(name: string, version: string | null, opts: { ecosystem?: 'npm' | 'pypi'; popular?: boolean; verdict?: PackageAssessment['verdict'] } = {}): PackageAssessment {
  return {
    request: { name, spec: version, ecosystem: opts.ecosystem ?? 'npm' } as PackageAssessment['request'],
    verdict: opts.verdict ?? 'ok',
    findings: [],
    facts: { popular: opts.popular ?? false, version, createdAt: null, ageDays: 400, weeklyDownloads: 5000, installScripts: [], deprecated: null },
  };
}

function client(data: FakeData): { c: OpenSsfClient; requests: string[] } {
  const { fetchImpl, requests } = fakeFetch(data);
  return { c: new OpenSsfClient({ fetchImpl, timeoutMs: 1000 }), requests };
}

describe('OpenSSF data in package checks', () => {
  it('does not look up a version the declared range would not install ("next": "^14" checked at latest 16)', async () => {
    const { c, requests } = client({ batch: { 'npm:next@16.0.0': ['GHSA-aaaa-bbbb-cccc'] } });
    const outside = { ...assessment('next', '16.0.0', { popular: true }), request: { name: 'next', spec: '^14', ecosystem: 'npm' } as PackageAssessment['request'] };
    const inside = { ...assessment('next', '16.0.0', { popular: true }), request: { name: 'next', spec: '^16.0.0', ecosystem: 'npm' } as PackageAssessment['request'] };
    const [a, b] = await addOpenSsfFindings([outside, inside], c);
    expect(a.findings).toEqual([]);
    expect(b.findings.map((f) => f.check)).toEqual(['known-vulnerability']);
    expect(requests.filter((u) => u.endsWith('/v1/querybatch'))).toHaveLength(1);
  });

  it('blocks a version listed in the OpenSSF Malicious Packages data (MAL- ids)', async () => {
    const { c } = client({ batch: { 'npm:evil-pkg@1.0.0': ['MAL-2026-1234'] } });
    const [a] = await addOpenSsfFindings([assessment('evil-pkg', '1.0.0')], c);
    expect(a.verdict).toBe('block');
    expect(a.findings).toHaveLength(1);
    expect(a.findings[0]).toMatchObject({ check: 'known-malicious', severity: 'error' });
    expect(a.findings[0].message).toContain('MAL-2026-1234');
    expect(a.findings[0].message).toContain('OpenSSF');
  });

  it('treats a GitHub malware advisory (CWE-506) as malicious too', async () => {
    const { c } = client({ batch: { 'npm:crossenv@0.0.1': ['GHSA-c2m4-w5hm-vqjw'] }, vulns: { 'GHSA-c2m4-w5hm-vqjw': { summary: 'Embedded malicious code in crossenv', cwe: ['CWE-506'] } } });
    const [a] = await addOpenSsfFindings([assessment('crossenv', '0.0.1')], c);
    expect(a.findings.map((f) => f.check)).toEqual(['known-malicious']);
    expect(a.verdict).toBe('block');
  });

  it('warns about known vulnerabilities in the version that would be installed', async () => {
    const { c } = client({ batch: { 'npm:lodash@4.17.15': ['GHSA-p6mc-m468-83gw', 'GHSA-29mw-wpgm-hmr9'] }, vulns: { 'GHSA-p6mc-m468-83gw': { summary: 'Prototype Pollution in lodash', cwe: ['CWE-1321'] }, 'GHSA-29mw-wpgm-hmr9': { summary: 'ReDoS in lodash' } } });
    const [a] = await addOpenSsfFindings([assessment('lodash', '4.17.15', { popular: true })], c);
    expect(a.verdict).toBe('warning');
    expect(a.findings).toHaveLength(1);
    expect(a.findings[0]).toMatchObject({ check: 'known-vulnerability', severity: 'warning' });
    expect(a.findings[0].message).toContain('2 known vulnerabilities');
    expect(a.findings[0].message).toContain('GHSA-p6mc-m468-83gw');
  });

  it('does not mistake an ordinary advisory that mentions "malicious" input for malware', async () => {
    const { c } = client({ batch: { 'PyPI:requests@2.19.0': ['GHSA-9hjg-9r4m-mvj7'] }, vulns: { 'GHSA-9hjg-9r4m-mvj7': { summary: 'Requests vulnerable to .netrc credentials leak via malicious URLs', cwe: ['CWE-522'] } } });
    const [a] = await addOpenSsfFindings([assessment('requests', '2.19.0', { ecosystem: 'pypi', popular: true })], c);
    expect(a.findings.map((f) => f.check)).toEqual(['known-vulnerability']);
    expect(a.verdict).toBe('warning');
  });

  it('recognises a malware advisory by its summary when it has no CWE', async () => {
    const { c } = client({ batch: { 'npm:bad-lib@1.0.0': ['GHSA-xxxx-yyyy-zzzz'] }, vulns: { 'GHSA-xxxx-yyyy-zzzz': { summary: 'Malicious code in bad-lib (npm)' } } });
    const [a] = await addOpenSsfFindings([assessment('bad-lib', '1.0.0')], c);
    expect(a.findings[0].check).toBe('known-malicious');
  });

  it('queries PyPI packages under the PyPI ecosystem', async () => {
    const { c } = client({ batch: { 'PyPI:reqeusts@2.0.0': ['MAL-2025-9'] } });
    const [a] = await addOpenSsfFindings([assessment('reqeusts', '2.0.0', { ecosystem: 'pypi' })], c);
    expect(a.findings[0].check).toBe('known-malicious');
  });

  it('skips packages without a resolved version, skipped and unchecked ones, and those already found missing', async () => {
    const { c, requests } = client({ batch: { 'npm:x@1.0.0': ['MAL-1'] } });
    const missing = assessment('ghost', null);
    missing.verdict = 'block';
    missing.findings = [{ check: 'package-not-found', severity: 'error', message: 'missing' }];
    const out = await addOpenSsfFindings([missing, assessment('x', '1.0.0', { verdict: 'skipped' }), assessment('y', null, { verdict: 'unchecked' })], c);
    expect(out.map((a) => a.findings.length)).toEqual([1, 0, 0]);
    expect(requests).toHaveLength(0);
  });

  it('adds the Scorecard score of a less-known package from deps.dev', async () => {
    const { c } = client({ repos: { 'npm:small-lib@2.1.0': 'github.com/me/small-lib' }, scores: { 'github.com/me/small-lib': 3.9 } });
    const [a] = await addOpenSsfFindings([assessment('small-lib', '2.1.0')], c);
    expect(a.facts?.scorecard).toEqual({ score: 3.9, project: 'github.com/me/small-lib', date: '2026-12-01' });
    expect(a.findings).toHaveLength(0);
  });

  it('does not look up Scorecard for popular packages', async () => {
    const { c, requests } = client({});
    await addOpenSsfFindings([assessment('react', '19.0.0', { popular: true })], c);
    expect(requests.some((u) => u.includes('/v3/'))).toBe(false);
  });

  it('leaves the assessments unchanged and reports why when OSV cannot be reached', async () => {
    const { c } = client({ fail: true });
    const errors: string[] = [];
    const [a] = await addOpenSsfFindings([assessment('some-lib', '1.0.0')], c, { onError: (m) => errors.push(m) });
    expect(a.verdict).toBe('ok');
    expect(a.findings).toHaveLength(0);
    expect(errors[0]).toMatch(/OSV/);
  });

  it('treats known-malicious as a fact, so the install hook refuses the command', () => {
    expect(FACT_DEP_CHECKS.has('known-malicious')).toBe(true);
  });

  it('can be turned off with AI_GUARD_OPENSSF=off', () => {
    expect(openSsfFromEnv({ AI_GUARD_OPENSSF: 'off' })).toBeNull();
    expect(openSsfFromEnv({ AI_GUARD_OPENSSF: '0' })).toBeNull();
    expect(openSsfFromEnv({})).toBeInstanceOf(OpenSsfClient);
  });
});

describe('OpenSSF data through verify-deps and the install hook', () => {
  let registry: FakeRegistry | null = null;
  let dir: string | null = null;
  afterEach(async () => {
    await registry?.close();
    registry = null;
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    dir = null;
  });

  const PACKAGES: Record<string, FakePackage> = { 'evil-helper': established(5000), 'fine-helper': established(5000) };

  it('verify-deps blocks a malicious version and reports OSV outages without failing', async () => {
    registry = await startFakeRegistry(PACKAGES);
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-guard-osv-'));
    const latest = PACKAGES['evil-helper'].latest;
    const { c } = client({ batch: { [`npm:evil-helper@${latest}`]: ['MAL-2026-77'] } });
    const report = await verifyDeps({
      cwd: dir, packages: ['evil-helper', 'fine-helper'],
      client: new RegistryClient({ endpoints: registry.endpoints, cacheDir: null, now: () => NOW }),
      confirmRegistry: () => true, now: () => NOW, openSsf: c,
    });
    expect(report.packages.find((p) => p.name === 'evil-helper')?.verdict).toBe('block');
    expect(report.packages.find((p) => p.name === 'fine-helper')?.verdict).toBe('ok');
    expect(report.blocked).toBe(1);

    const down = client({ fail: true }).c;
    const offline = await verifyDeps({
      cwd: dir, packages: ['fine-helper'],
      client: new RegistryClient({ endpoints: registry.endpoints, cacheDir: null, now: () => NOW }),
      confirmRegistry: () => true, now: () => NOW, openSsf: down,
    });
    expect(offline.packages[0].verdict).toBe('ok');
    expect(offline.errors.map((e) => e.code)).toContain('OSV_UNAVAILABLE');
  });

  it('the install hook refuses to install a malicious version', async () => {
    registry = await startFakeRegistry(PACKAGES);
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-guard-osv-'));
    const latest = PACKAGES['evil-helper'].latest;
    const { c } = client({ batch: { [`npm:evil-helper@${latest}`]: ['MAL-2026-77'] } });
    const result = await guardInstallCommand('npm install evil-helper', dir, {
      client: new RegistryClient({ endpoints: registry.endpoints, cacheDir: null, now: () => NOW }),
      registryConfig: { publicDefault: true, customScopes: new Set(), sources: [] },
      confirmRegistry: () => true, now: () => NOW, cooldown: null, openSsf: c,
    });
    expect(result?.decision).toBe('deny');
    expect(result?.reason).toContain('MAL-2026-77');
  });
});
