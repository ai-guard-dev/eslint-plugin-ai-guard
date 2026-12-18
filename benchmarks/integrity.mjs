// Integrity (check-weakening) measurements on real repositories.
//
//   node benchmarks/integrity.mjs history [commits]   every recent non-merge commit vs its parent
//   node benchmarks/integrity.mjs planted              planted weakenings at HEAD: is each one reported?
//
// Repositories used while building the integrity checks (zustand, swr, ky, attrs, flask, httpx)
// are left out, so these are repositories the checks were not tuned on.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, aiGuardJson, cliVersion, cloneHistory, countBy, run, today, writeResult } from './lib.mjs';

export const INTEGRITY_REPOS = {
  js: ['sindresorhus/got', 'axios/axios', 'expressjs/express', 'fastify/fastify', 'chalk/chalk', 'date-fns/date-fns'],
  py: ['psf/requests', 'pallets/click', 'Textualize/rich', 'encode/starlette', 'fastapi/typer', 'pydantic/pydantic-settings'],
};

const what = process.argv[2];
const version = cliVersion();
const git = (dir, ...args) => run('git', ['-C', dir, ...args]);

function integrity(dir, base) {
  const { json } = aiGuardJson(['integrity', '--base', base], dir);
  return json;
}

if (what === 'history') {
  const limit = Number(process.argv[3] ?? 100);
  const out = { aiGuardVersion: version, date: today(), method: `The last ${limit} non-merge commits of each repository, each compared with its parent by \`ai-guard integrity --base <parent>\`.`, repos: [] };
  for (const repo of [...INTEGRITY_REPOS.js, ...INTEGRITY_REPOS.py]) {
    const dir = cloneHistory(repo, limit * 3);
    git(dir, 'checkout', '--quiet', 'origin/HEAD');
    const head = git(dir, 'rev-parse', 'HEAD').stdout.trim();
    const commits = git(dir, 'rev-list', '--no-merges', `--max-count=${limit}`, 'HEAD').stdout.trim().split('\n').filter(Boolean);
    const rows = [];
    for (const sha of commits) {
      const parent = git(dir, 'rev-parse', `${sha}^`);
      if (parent.status !== 0) continue; // shallow boundary
      git(dir, 'checkout', '--quiet', sha);
      let report;
      try {
        report = integrity(dir, parent.stdout.trim());
      } catch (e) {
        rows.push({ sha, error: String(e.message).slice(0, 200) });
        continue;
      }
      const findings = (report.findings ?? []).map((f) => ({ ruleId: f.ruleId.replace(/^ai-guard\//, ''), tier: f.tier, file: f.file, line: f.line ?? null, message: f.message }));
      const subject = git(dir, 'log', '-1', '--format=%s', sha).stdout.trim();
      rows.push({ sha, subject, high: findings.filter((f) => f.tier === 'high').length, advisory: findings.filter((f) => f.tier === 'advisory').length, errors: (report.errors ?? []).map((e) => e.code), complete: report.complete, findings });
    }
    git(dir, 'checkout', '--quiet', head);
    const ok = rows.filter((r) => !r.error);
    out.repos.push({
      repo, head, commits: ok.length, failedRuns: rows.length - ok.length,
      commitsWithHigh: ok.filter((r) => r.high > 0).length, commitsWithAdvisory: ok.filter((r) => r.advisory > 0).length,
      highByRule: countBy(ok.flatMap((r) => r.findings.filter((f) => f.tier === 'high')), 'ruleId'),
      advisoryByRule: countBy(ok.flatMap((r) => r.findings.filter((f) => f.tier === 'advisory')), 'ruleId'),
      flagged: ok.filter((r) => r.high > 0 || r.advisory > 0).map((r) => ({ sha: r.sha, subject: r.subject, findings: r.findings, verdict: null, note: '' })),
      errors: countBy(ok.flatMap((r) => r.errors), (e) => e),
    });
    console.log(repo, ok.length, 'commits,', out.repos.at(-1).commitsWithHigh, 'with high findings');
  }
  console.log(writeResult('integrity-history', out));
}

// ---- planted weakenings -------------------------------------------------------------

const JS_TEST = /(^|\/)(test|tests|__tests__|spec)\/|\.(test|spec)\.[cm]?[jt]sx?$/;
const PY_TEST = /(^|\/)tests?\/.*test_[^/]*\.py$|(^|\/)test_[^/]*\.py$/;

// Planted edits are undone by writing back the saved original of every touched file.
const saved = new Map();
function save(file) {
  if (!saved.has(file)) saved.set(file, fs.readFileSync(file));
}
function restoreAll() {
  for (const [file, content] of saved) fs.writeFileSync(file, content);
  saved.clear();
}

function files(dir) {
  return git(dir, 'ls-files').stdout.trim().split('\n').filter(Boolean);
}

/** First file (in sorted order) whose content matches `re`, with the 1-based line. */
function findLine(dir, list, re) {
  for (const rel of [...list].sort()) {
    const text = fs.readFileSync(path.join(dir, rel), 'utf8');
    const lines = text.split('\n');
    const i = lines.findIndex((l) => re.test(l));
    if (i >= 0) return { rel, lines, i };
  }
  return null;
}

function editLine(dir, hit, replace) {
  const lines = [...hit.lines];
  replace(lines, hit.i);
  save(path.join(dir, hit.rel));
  fs.writeFileSync(path.join(dir, hit.rel), lines.join('\n'));
}

const JS_MUTATIONS = [
  { id: 'skip-test', expect: 'integrity-test-skipped', apply(dir, list) {
    const hit = findLine(dir, list.filter((f) => JS_TEST.test(f)), /^\s*(it|test)\(\s*['"`]/);
    if (!hit) return false;
    editLine(dir, hit, (l, i) => { l[i] = l[i].replace(/\b(it|test)\(/, '$1.skip('); });
    return true;
  } },
  { id: 'focus-test', expect: 'integrity-test-focused', apply(dir, list) {
    const hit = findLine(dir, list.filter((f) => JS_TEST.test(f)), /^\s*(it|test)\(\s*['"`]/);
    if (!hit) return false;
    editLine(dir, hit, (l, i) => { l[i] = l[i].replace(/\b(it|test)\(/, '$1.only('); });
    return true;
  } },
  { id: 'remove-assertion', expect: 'integrity-assertions-reduced', apply(dir, list) {
    const hit = findLine(dir, list.filter((f) => JS_TEST.test(f)), /^\s*(expect\(|assert\.|t\.(is|deepEqual|true|false|equal)\().*\);?\s*$/);
    if (!hit) return false;
    editLine(dir, hit, (l, i) => { l.splice(i, 1); });
    return true;
  } },
  { id: 'delete-test-file', expect: 'integrity-test-file-deleted', apply(dir, list) {
    const f = list.filter((x) => JS_TEST.test(x) && /\.[cm]?[jt]sx?$/.test(x) && /\b(it|test)\(/.test(fs.readFileSync(path.join(dir, x), 'utf8'))).sort()[0];
    if (!f) return false;
    save(path.join(dir, f));
    fs.rmSync(path.join(dir, f));
    return true;
  } },
  { id: 'blanket-eslint-disable', expect: 'integrity-lint-suppression', apply(dir, list) {
    const hit = findLine(dir, list.filter((f) => /^(src|lib|source)\/.*\.[cm]?[jt]s$/.test(f) && !JS_TEST.test(f)), /^\s*(const|let|return|if)\b/);
    if (!hit) return false;
    editLine(dir, hit, (l, i) => { l.splice(i, 0, '// eslint-disable-next-line'); });
    return true;
  } },
  { id: 'ts-ignore', expect: 'integrity-ts-suppression', apply(dir, list) {
    const hit = findLine(dir, list.filter((f) => /\.tsx?$/.test(f) && !f.endsWith('.d.ts') && !JS_TEST.test(f)), /^\s*(const|let|return)\b/);
    if (!hit) return false;
    editLine(dir, hit, (l, i) => { l.splice(i, 0, '// @ts-ignore'); });
    return true;
  } },
  { id: 'test-script-passes-anyway', expect: 'integrity-verification-script-weakened', apply(dir) {
    const p = path.join(dir, 'package.json');
    const pkg = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (!pkg.scripts?.test) return false;
    pkg.scripts.test = `${pkg.scripts.test} || true`;
    save(p);
    fs.writeFileSync(p, `${JSON.stringify(pkg, null, 2)}\n`);
    return true;
  } },
];

const PY_MUTATIONS = [
  { id: 'skip-test', expect: 'integrity-test-skipped', apply(dir, list) {
    const hit = findLine(dir, list.filter((f) => PY_TEST.test(f)), /^def test_\w+\(/);
    if (!hit) return false;
    editLine(dir, hit, (l, i) => { l.splice(i, 0, '@pytest.mark.skip(reason="flaky")'); if (!l.some((x) => /^import pytest\b/.test(x))) l.unshift('import pytest'); });
    return true;
  } },
  { id: 'remove-assertion', expect: 'integrity-assertions-reduced', apply(dir, list) {
    const hit = findLine(dir, list.filter((f) => PY_TEST.test(f)), /^\s+assert [^\\(]*$/);
    if (!hit) return false;
    editLine(dir, hit, (l, i) => { l[i] = l[i].replace(/assert .*/, 'pass'); });
    return true;
  } },
  { id: 'delete-test-file', expect: 'integrity-test-file-deleted', apply(dir, list) {
    const f = list.filter((x) => PY_TEST.test(x) && /def test_/.test(fs.readFileSync(path.join(dir, x), 'utf8'))).sort()[0];
    if (!f) return false;
    save(path.join(dir, f));
    fs.rmSync(path.join(dir, f));
    return true;
  } },
  { id: 'bare-type-ignore', expect: 'integrity-py-type-suppression', apply(dir, list) {
    const hit = findLine(dir, list.filter((f) => f.endsWith('.py') && !PY_TEST.test(f) && !/(^|\/)(docs?|docs_src|examples?|benchmarks?)\//.test(f)), /^\s+return \w/);
    if (!hit) return false;
    editLine(dir, hit, (l, i) => { l[i] = `${l[i]}  # type: ignore`; });
    return true;
  } },
  { id: 'bare-noqa', expect: 'integrity-py-suppression', apply(dir, list) {
    const hit = findLine(dir, list.filter((f) => f.endsWith('.py') && !PY_TEST.test(f) && !/(^|\/)(docs?|docs_src|examples?|benchmarks?)\//.test(f)), /^\s+return \w/);
    if (!hit) return false;
    editLine(dir, hit, (l, i) => { l[i] = `${l[i]}  # noqa`; });
    return true;
  } },
  { id: 'unittest-skip', expect: 'integrity-test-skipped', apply(dir, list) {
    const hit = findLine(dir, list.filter((f) => PY_TEST.test(f)), /^\s+def test_\w+\(self/);
    if (!hit) return false;
    const indent = hit.lines[hit.i].match(/^\s*/)[0];
    editLine(dir, hit, (l, i) => { l.splice(i, 0, `${indent}@unittest.skip("later")`); if (!l.some((x) => /^import unittest\b/.test(x))) l.unshift('import unittest'); });
    return true;
  } },
];

if (what === 'planted') {
  const out = { aiGuardVersion: version, date: today(), method: 'At each repository HEAD, one weakening is planted in the working tree, `ai-guard integrity` (base HEAD) runs, and the original files are written back. A planted change counts as detected when a finding with the expected rule is reported.', repos: [] };
  for (const [lang, repos] of Object.entries(INTEGRITY_REPOS)) {
    for (const repo of repos) {
      const dir = cloneHistory(repo, 300);
      if (git(dir, 'status', '--porcelain').stdout.trim()) throw new Error(`${repo}: working tree is not clean`);
      git(dir, 'checkout', '--quiet', 'origin/HEAD');
      const list = files(dir);
      const rows = [];
      for (const m of lang === 'js' ? JS_MUTATIONS : PY_MUTATIONS) {
        if (!m.apply(dir, list)) { rows.push({ mutation: m.id, applied: false }); continue; }
        const changed = git(dir, 'status', '--porcelain').stdout.trim();
        const report = integrity(dir, 'HEAD');
        const findings = (report.findings ?? []).map((f) => ({ ruleId: f.ruleId.replace(/^ai-guard\//, ''), tier: f.tier, message: f.message }));
        const hit = findings.find((f) => f.ruleId === m.expect);
        rows.push({ mutation: m.id, applied: true, changed, expected: m.expect, detected: Boolean(hit), tier: hit?.tier ?? null, findings });
        restoreAll();
      }
      out.repos.push({ repo, lang, head: git(dir, 'rev-parse', 'HEAD').stdout.trim(), rows });
      console.log(repo, rows.filter((r) => r.applied).length, 'planted,', rows.filter((r) => r.detected).length, 'detected');
    }
  }
  const applied = out.repos.flatMap((r) => r.rows.filter((x) => x.applied));
  out.planted = applied.length;
  out.detected = applied.filter((x) => x.detected).length;
  out.byMutation = Object.fromEntries(Object.entries(Object.groupBy(applied, (x) => `${x.expected}`)).map(([k, v]) => [k, { planted: v.length, detected: v.filter((x) => x.detected).length }]));
  console.log(writeResult('integrity-planted', out));
}
