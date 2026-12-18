// Package-check measurements (verify-deps) against public data.
//
//   node benchmarks/package-checks.mjs campaign     2017 crossenv typosquatting names
//   node benchmarks/package-checks.mjs real-deps    every root dependency of public npm projects and apps, and Python apps
//   node benchmarks/package-checks.mjs malicious    recent OpenSSF Malicious Packages entries (npm and PyPI)
//   node benchmarks/package-checks.mjs fresh        age of the latest release of the 5,000 most-downloaded npm packages
import fs from 'node:fs';
import path from 'node:path';
import { CORPUS, WORK, aiGuardJson, cliVersion, cloneSparse, countBy, pool, run, today, writeResult } from './lib.mjs';

const version = cliVersion();
const what = process.argv[2];

function summarize(packages) {
  const findings = packages.flatMap((p) => p.findings.map((f) => ({ ...f, name: p.name, ecosystem: p.ecosystem })));
  return {
    packages: packages.length,
    verdicts: countBy(packages, 'verdict'),
    blocked: packages.filter((p) => p.verdict === 'block').map((p) => ({ name: p.name, ecosystem: p.ecosystem, checks: p.findings.filter((f) => f.severity === 'error').map((f) => f.check) })),
    warningsByCheck: countBy(findings.filter((f) => f.severity !== 'error'), 'check'),
    errorsByCheck: countBy(findings.filter((f) => f.severity === 'error'), 'check'),
  };
}

if (what === 'campaign') {
  const { names, excluded, source } = CORPUS.crossenvCampaign;
  const { json, ms } = aiGuardJson(['verify-deps', ...names, '--fail-on', 'none'], WORK);
  const rows = json.packages.map((p) => ({ name: p.name, verdict: p.verdict, checks: p.findings.map((f) => f.check), similarTo: p.similarTo ?? null, version: p.facts?.version ?? null }));
  const file = writeResult('campaign', { aiGuardVersion: version, date: today(), source, excluded, durationMs: ms, total: rows.length, verdicts: countBy(rows, 'verdict'), rows });
  console.log(file, countBy(rows, 'verdict'));
}

if (what === 'real-deps') {
  const groups = { npmProjects: CORPUS.npmProjects, npmApps: CORPUS.npmApps, pypiApps: CORPUS.pypiApps };
  const out = { aiGuardVersion: version, date: today(), method: 'Root manifest of each repository (package.json, or requirements*.txt, pyproject.toml and Pipfile at the root and under backend/), checked with verify-deps --all at the versions a fresh install would pick that day.', groups: {} };
  for (const [group, repos] of Object.entries(groups)) {
    const perRepo = [];
    const all = [];
    for (const repo of repos) {
      const patterns = group === 'pypiApps'
        ? ['/requirements*.txt', '/pyproject.toml', '/Pipfile', '/backend/requirements*.txt', '/backend/pyproject.toml', '/requirements/*.txt']
        : ['/package.json', '/.npmrc', '/pnpm-workspace.yaml', '/.yarnrc.yml', '/bunfig.toml'];
      let dir, commit;
      try {
        ({ dir, commit } = cloneSparse(repo, patterns, 'manifests'));
      } catch (e) {
        perRepo.push({ repo, error: String(e.message).slice(0, 300) });
        continue;
      }
      // Only the root manifests (and cooldown settings), copied to a folder outside Git, so
      // nested example and fixture manifests are not counted.
      const only = path.join(WORK, 'manifest-only', repo.replace('/', '__'));
      fs.rmSync(only, { recursive: true, force: true });
      fs.mkdirSync(only, { recursive: true });
      for (const rel of run('git', ['-C', dir, 'ls-files'], {}).stdout.split('\n').filter(Boolean)) {
        const src = path.join(dir, rel);
        if (!fs.existsSync(src)) continue; // not checked out by the sparse pattern
        fs.mkdirSync(path.dirname(path.join(only, rel)), { recursive: true });
        fs.copyFileSync(src, path.join(only, rel));
      }
      const { json, ms, status } = aiGuardJson(['verify-deps', '--all', '--fail-on', 'none'], only);
      const pk = json.packages;
      all.push(...pk);
      perRepo.push({
        repo, commit, exit: status, durationMs: ms, checked: pk.length,
        blocked: pk.filter((p) => p.verdict === 'block').length,
        warned: pk.filter((p) => p.verdict === 'warning').length,
        skipped: pk.filter((p) => p.verdict === 'skipped').length,
        errors: json.errors ?? [],
        packages: pk.map((p) => ({ name: p.name, ecosystem: p.ecosystem, manifest: p.manifest, spec: p.spec, version: p.facts?.version ?? null, verdict: p.verdict, findings: p.findings.map((f) => ({ check: f.check, severity: f.severity, message: f.message })), ...(p.reason ? { reason: p.reason } : {}) })),
      });
      console.log(group, repo, pk.length, 'checked', ms, 'ms');
    }
    out.groups[group] = { repos: perRepo, ...summarize(all) };
  }
  console.log(writeResult('real-deps', out));
}

async function fetchJson(url, tries = 4) {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url);
      if (res.ok) return await res.json();
      if (res.status === 404) return null;
    } catch {
      // retried below
    }
    await new Promise((r) => setTimeout(r, 1000 * (i + 1)));
  }
  return null;
}

async function maliciousSample(ecosystem, limit) {
  // Newest entries added to github.com/ossf/malicious-packages for this ecosystem.
  const dirName = ecosystem === 'npm' ? 'npm' : 'pypi';
  const ids = new Map();
  for (let page = 1; page <= 10 && ids.size < limit; page++) {
    const r = run('gh', ['api', `repos/ossf/malicious-packages/commits?path=osv/malicious/${dirName}&per_page=50&page=${page}`, '-q', '.[].sha']);
    const shas = r.stdout.trim().split('\n').filter(Boolean);
    if (shas.length === 0) break;
    for (const sha of shas) {
      const f = run('gh', ['api', `repos/ossf/malicious-packages/commits/${sha}`, '-q', '.files[] | select(.status == "added") | .filename']);
      for (const file of f.stdout.trim().split('\n').filter(Boolean)) {
        const m = file.match(new RegExp(`^osv/malicious/${dirName}/(.+)/(MAL-[0-9-]+)\\.json$`));
        if (m && !ids.has(m[2])) ids.set(m[2], m[1]);
        if (ids.size >= limit) break;
      }
      if (ids.size >= limit) break;
    }
  }
  const entries = await pool([...ids], 8, async ([id, name]) => {
    const v = await fetchJson(`https://api.osv.dev/v1/vulns/${id}`);
    const affected = v?.affected?.find((a) => a.package?.ecosystem?.toLowerCase() === (ecosystem === 'npm' ? 'npm' : 'pypi'));
    const versions = affected?.versions ?? [];
    return { id, name: affected?.package?.name ?? name, versions, published: v?.published ?? null };
  });
  return entries;
}

if (what === 'malicious') {
  const limit = Number(process.argv[3] ?? 150);
  const out = { aiGuardVersion: version, date: today(), source: 'https://github.com/ossf/malicious-packages (newest added entries)', ecosystems: {} };
  for (const eco of ['npm', 'pypi']) {
    const sample = await maliciousSample(eco, limit);
    // Check the exact malicious version when the entry names one, else the package name.
    const specs = sample.map((s) => {
      const v = s.versions.at(-1);
      if (!v) return s.name;
      return eco === 'npm' ? `${s.name}@${v}` : `${s.name}==${v}`;
    });
    const rows = [];
    for (let i = 0; i < specs.length; i += 40) {
      const chunk = specs.slice(i, i + 40);
      const args = ['verify-deps', ...(eco === 'pypi' ? ['--pypi'] : []), ...chunk, '--fail-on', 'none'];
      const { json } = aiGuardJson(args, WORK);
      json.packages.forEach((p, j) => rows.push({ id: sample[i + j]?.id, spec: chunk[j], verdict: p.verdict, checks: p.findings.map((f) => f.check) }));
    }
    const reason = (r) => {
      if (r.verdict === 'unchecked' || r.verdict === 'skipped') return r.verdict;
      if (r.checks.includes('package-not-found')) return 'removed from the registry (package-not-found)';
      if (r.checks.includes('version-not-found')) return 'version removed (version-not-found)';
      if (r.checks.includes('security-holding')) return 'npm security placeholder (security-holding)';
      if (r.checks.includes('known-malicious')) return 'still published, blocked by OpenSSF data (known-malicious)';
      if (r.verdict === 'block') return 'still published, blocked by other checks';
      return `not blocked (${r.verdict})`;
    };
    out.ecosystems[eco] = { sampled: rows.length, byOutcome: countBy(rows, reason), blocked: rows.filter((r) => r.verdict === 'block').length, rows: rows.map((r) => ({ ...r, outcome: reason(r) })) };
    console.log(eco, out.ecosystems[eco].byOutcome);
  }
  console.log(writeResult('malicious', out));
}

if (what === 'fresh') {
  const src = fs.readFileSync(path.join(import.meta.dirname, '..', 'cli', 'data', 'popular-packages.ts'), 'utf8');
  const list = /POPULAR_PACKAGES[^=]*=\s*"([^"]+)"/.exec(src);
  if (!list) throw new Error('Could not read cli/data/popular-packages.ts');
  const names = list[1].split('\\n').filter(Boolean).slice(0, 5000);
  const now = Date.now();
  const attempt = async (fn) => {
    for (let i = 0; i < 5; i++) {
      try {
        const r = await fn();
        if (r !== undefined) return r;
      } catch {
        // retried below
      }
      await new Promise((res) => setTimeout(res, 1500 * (i + 1)));
    }
    return null;
  };
  const ages = await pool(names, 8, async (name) => {
    const enc = name.startsWith('@') ? `@${encodeURIComponent(name.slice(1))}` : encodeURIComponent(name);
    const doc = await attempt(async () => {
      const res = await fetch(`https://registry.npmjs.org/${enc}/latest`, { headers: { accept: 'application/json' } });
      if (res.status === 404) return null;
      return res.ok ? res.json() : undefined;
    });
    const tarball = doc?.dist?.tarball;
    if (!tarball) return null;
    const lm = await attempt(async () => {
      const head = await fetch(tarball, { method: 'HEAD' });
      return head.ok ? head.headers.get('last-modified') : undefined;
    });
    return lm ? (now - Date.parse(lm)) / 3_600_000 : null;
  });
  const ok = ages.filter((a) => typeof a === 'number');
  const windows = [6, 24, 48, 72, 168].map((h) => ({ hours: h, packages: ok.filter((a) => a < h).length, share: +(100 * ok.filter((a) => a < h).length / ok.length).toFixed(2) }));
  const file = writeResult('fresh-release', { aiGuardVersion: version, date: today(), measuredAt: new Date(now).toISOString(), listed: names.length, answered: ok.length, windows });
  console.log(file, windows);
}
