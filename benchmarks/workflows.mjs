// AI-agent workflow checks (scan-agent-config) on public GitHub Actions workflows.
//
//   node benchmarks/workflows.mjs collect   download workflows found by GitHub code search
//   node benchmarks/workflows.mjs scan      run scan-agent-config on each repository's workflows
//
// Each repository's workflows are copied into its own folder, so the scan sees them exactly
// as committed. Findings at error level are reviewed by hand (verdict field).
import fs from 'node:fs';
import path from 'node:path';
import { WORK, aiGuardJson, cliVersion, countBy, run, today, writeResult } from './lib.mjs';

const what = process.argv[2];
const DIR = path.join(WORK, 'workflows');
const QUERIES = [
  '"anthropics/claude-code-action" path:.github/workflows',
  '"openai/codex-action" path:.github/workflows',
  '"google-github-actions/run-gemini-cli" path:.github/workflows',
  '"dangerously-skip-permissions" path:.github/workflows',
];

if (what === 'collect') {
  const seen = new Map();
  for (const q of QUERIES) {
    for (let page = 1; page <= 3; page++) {
      const r = run('gh', ['api', '-X', 'GET', 'search/code', '-f', `q=${q}`, '-f', 'per_page=100', '-f', `page=${page}`, '-q', '.items[] | [.repository.full_name, .path, .sha] | @tsv']);
      const rows = r.stdout.trim().split('\n').filter(Boolean);
      for (const row of rows) {
        const [repo, file, sha] = row.split('\t');
        if (!seen.has(`${repo}:${file}`)) seen.set(`${repo}:${file}`, { repo, file, sha, query: q });
      }
      run('node', ['-e', 'setTimeout(()=>{}, 7000)']); // code search allows ~10 requests a minute
      if (rows.length < 100) break;
    }
  }
  let n = 0;
  for (const { repo, file, sha } of seen.values()) {
    const target = path.join(DIR, repo.replace('/', '__'), file);
    if (fs.existsSync(target)) continue;
    const blob = run('gh', ['api', `repos/${repo}/git/blobs/${sha}`, '-q', '.content']);
    if (blob.status !== 0) continue;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, Buffer.from(blob.stdout.replace(/\s/g, ''), 'base64'));
    n++;
  }
  fs.writeFileSync(path.join(DIR, 'index.json'), JSON.stringify([...seen.values()], null, 2));
  console.log(seen.size, 'workflow files found,', n, 'downloaded');
}

if (what === 'scan') {
  const version = cliVersion();
  const repos = fs.readdirSync(DIR).filter((d) => fs.statSync(path.join(DIR, d)).isDirectory());
  const results = [];
  for (const d of repos) {
    const { json } = aiGuardJson(['scan-agent-config'], path.join(DIR, d));
    const findings = (json.findings ?? json.issues ?? []).filter((f) => String(f.check ?? f.ruleId ?? '').startsWith('agent-') || String(f.file ?? '').startsWith('.github/'));
    results.push({ repo: d.replace('__', '/'), workflows: fs.readdirSync(path.join(DIR, d, '.github', 'workflows')).length, findings: findings.map((f) => ({ check: f.check ?? f.ruleId, severity: f.severity, file: f.file, line: f.line ?? null, message: f.message, verdict: null })) });
  }
  const all = results.flatMap((r) => r.findings.map((f) => ({ ...f, repo: r.repo })));
  const workflows = results.reduce((n, r) => n + r.workflows, 0);
  console.log(writeResult('agent-workflows', {
    aiGuardVersion: version, date: today(), queries: QUERIES, repos: results.length, workflows,
    reposWithError: results.filter((r) => r.findings.some((f) => f.severity === 'error')).length,
    reposWithWarning: results.filter((r) => r.findings.some((f) => f.severity === 'warning')).length,
    byCheck: countBy(all, (f) => `${f.check} (${f.severity})`), results,
  }));
}
