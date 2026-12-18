// Lint-rule measurements on public apps built with AI coding agents.
//
//   node benchmarks/lint.mjs select     pick the corpus from candidates.tsv (deterministic sample)
//   node benchmarks/lint.mjs scan       clone each app, run `ai-guard run --preset <preset> --json`
//   node benchmarks/lint.mjs sample     write the review sheet (findings to label by hand)
//   node benchmarks/lint.mjs score      precision per rule from the labelled review sheet
//
// Dependencies are not installed, so rules that read node_modules (no-unknown-export,
// no-stale-api, parts of no-undeclared-import) run with less information than in a real project.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, WORK, aiGuardJson, cliVersion, cloneSparse, countBy, today, writeResult } from './lib.mjs';

const what = process.argv[2];
const PRESET = process.env.PRESET ?? 'recommended';
const corpusFile = path.join(ROOT, 'lint-corpus.json');

if (what === 'select') {
  // candidates.tsv: size_kb  stars  language  pushed  full_name  (from the code searches in README.md)
  const rows = fs.readFileSync(path.join(ROOT, 'lint-candidates.tsv'), 'utf8').trim().split('\n').map((l) => l.split('\t'));
  const eligible = rows.filter(([size]) => Number(size) >= 800 && Number(size) <= 25000).map((r) => r[4]);
  const hash = (s) => crypto.createHash('sha256').update(`ai-guard-bench:${s}`).digest('hex');
  const picked = [...eligible].sort((a, b) => hash(a).localeCompare(hash(b))).slice(0, Number(process.argv[3] ?? 25));
  fs.writeFileSync(corpusFile, `${JSON.stringify({ rule: 'sha256("ai-guard-bench:" + name), lowest 25 of the eligible candidates', eligible: eligible.length, repos: picked }, null, 2)}\n`);
  console.log(picked.join('\n'));
}

if (what === 'scan') {
  const { repos } = JSON.parse(fs.readFileSync(corpusFile, 'utf8'));
  const version = cliVersion();
  const results = [];
  for (const repo of repos) {
    let dir, commit;
    try {
      ({ dir, commit } = cloneSparse(repo, null, 'apps'));
    } catch (e) {
      results.push({ repo, error: String(e.message).slice(0, 200) });
      continue;
    }
    const { json, ms } = aiGuardJson(['run', '--preset', PRESET, '--fail-on', 'none'], dir);
    const findings = json.files.flatMap((f) => f.issues.map((i) => ({
      file: path.relative(dir, path.resolve(dir, f.filePath)).split(path.sep).join('/'),
      line: i.line, rule: i.ruleId.replace(/^ai-guard\//, ''), severity: i.severity, message: i.message,
    })));
    results.push({ repo, commit, filesScanned: json.filesScanned, durationMs: ms, issues: findings.length, parserErrors: json.parserErrors?.length ?? 0, byRule: countBy(findings, 'rule'), findings });
    console.log(repo, json.filesScanned, 'files', findings.length, 'findings', ms, 'ms');
  }
  const all = results.flatMap((r) => r.findings ?? []);
  const files = results.reduce((n, r) => n + (r.filesScanned ?? 0), 0);
  console.log(writeResult(`lint-${PRESET}`, {
    aiGuardVersion: version, date: today(), preset: PRESET, repos: results.length, filesScanned: files, findings: all.length,
    findingsPer1000Files: +(1000 * all.length / files).toFixed(1), byRule: countBy(all, 'rule'), results,
  }));
}

if (what === 'sample') {
  // Up to N findings per rule, chosen by hash so the sample is stable; each gets a context excerpt.
  const version = cliVersion();
  const data = JSON.parse(fs.readFileSync(path.join(ROOT, 'results', version, `lint-${PRESET}.json`), 'utf8'));
  const per = Number(process.argv[3] ?? 10);
  const hash = (s) => crypto.createHash('sha256').update(s).digest('hex');
  const byRule = {};
  for (const r of data.results) for (const f of r.findings ?? []) (byRule[f.rule] ??= []).push({ repo: r.repo, ...f });
  const sheet = [];
  for (const [rule, list] of Object.entries(byRule)) {
    for (const f of list.sort((a, b) => hash(`${a.repo}:${a.file}:${a.line}:${a.rule}`).localeCompare(hash(`${b.repo}:${b.file}:${b.line}:${b.rule}`))).slice(0, per)) {
      const src = path.join(WORK, 'apps', f.repo.replace('/', '__'), f.file);
      const lines = fs.existsSync(src) ? fs.readFileSync(src, 'utf8').split('\n') : [];
      const from = Math.max(0, f.line - 6);
      sheet.push({ rule, repo: f.repo, file: f.file, line: f.line, message: f.message, context: lines.slice(from, f.line + 5).map((l, i) => `${from + i + 1}${from + i + 1 === f.line ? '>' : ' '} ${l}`).join('\n'), label: null, note: '' });
    }
  }
  const out = path.join(ROOT, 'results', version, `lint-review-${PRESET}.json`);
  fs.writeFileSync(out, `${JSON.stringify({ aiGuardVersion: version, perRule: per, labels: 'tp = the finding is correct; fp = it is wrong for this code', items: sheet }, null, 2)}\n`);
  console.log(out, sheet.length, 'items');
}

if (what === 'score') {
  const version = cliVersion();
  const review = JSON.parse(fs.readFileSync(path.join(ROOT, 'results', version, `lint-review-${PRESET}.json`), 'utf8'));
  const data = JSON.parse(fs.readFileSync(path.join(ROOT, 'results', version, `lint-${PRESET}.json`), 'utf8'));
  const rules = {};
  for (const it of review.items) {
    const r = (rules[it.rule] ??= { total: data.byRule[it.rule] ?? 0, reviewed: 0, tp: 0, fp: 0 });
    r.reviewed++;
    if (it.label === 'tp') r.tp++;
    if (it.label === 'fp') r.fp++;
  }
  for (const r of Object.values(rules)) r.precision = r.tp + r.fp ? +(100 * r.tp / (r.tp + r.fp)).toFixed(0) : null;
  const tp = Object.values(rules).reduce((n, r) => n + r.tp, 0);
  const fp = Object.values(rules).reduce((n, r) => n + r.fp, 0);
  // Estimated precision over all findings: each rule's sample precision weighted by its finding count.
  const scored = Object.values(rules).filter((r) => r.precision !== null);
  const weight = scored.reduce((n, r) => n + r.total, 0);
  const estimated = +(scored.reduce((n, r) => n + r.total * r.precision, 0) / weight).toFixed(1);
  const summary = { aiGuardVersion: version, date: today(), preset: PRESET, reviewed: tp + fp, tp, fp, samplePrecision: +(100 * tp / (tp + fp)).toFixed(1), estimatedPrecisionAllFindings: estimated, rules };
  fs.writeFileSync(path.join(ROOT, 'results', version, `lint-precision-${PRESET}.json`), `${JSON.stringify(summary, null, 2)}\n`);
  console.log(summary);
}
