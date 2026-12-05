/**
 * Integrity analyzers for Python sources: new suppression comments, whole
 * modules skipped, conftest.py hooks that rewrite outcomes or deselect tests,
 * and production code that special-cases the test run.
 *
 * Test declarations and assertions go through the shared analyzeTests (see
 * toTestFacts), so Python and JavaScript tests are judged by the same rules.
 * Comparisons are multiset-based, like the JavaScript analyzers: moving or
 * reformatting a line never reports it as new.
 */

import type { JsFacts } from './js-facts.js';
import type { JsFilePair } from './analyze-js.js';
import type { PyDirective, PyFacts, PySignal } from './py-facts.js';
import type { FindingDraft } from './types.js';

export interface PyFilePair {
  path: string;
  status: 'A' | 'M' | 'D' | 'R' | 'T';
  base: PyFacts | null;
  head: PyFacts | null;
  /** Head lines added by the change; null means "treat every line as added". */
  added: Set<number> | null;
}

/** The test facts of a Python file in the shape analyzeTests compares. */
export function toTestFacts(facts: PyFacts | null): JsFacts | null {
  if (!facts) return null;
  return { eslintDirectives: [], tsDirectives: [], tests: facts.tests, assertions: facts.assertions, anyCasts: [] };
}

export function toTestPair(pair: PyFilePair): JsFilePair {
  return { path: pair.path, status: pair.status, base: toTestFacts(pair.base), head: toTestFacts(pair.head), added: pair.added };
}

function countBy<T>(items: T[], key: (t: T) => string): Map<string, number> {
  const m = new Map<string, number>();
  for (const it of items) m.set(key(it), (m.get(key(it)) ?? 0) + 1);
  return m;
}

/** Head items whose signature occurs more often than in the base, preferring added lines. */
function surplus<T extends { line: number }>(base: T[], head: T[], sig: (t: T) => string, added: Set<number> | null): Array<{ item: T; ordinal: number }> {
  const baseCounts = countBy(base, sig);
  const groups = new Map<string, T[]>();
  for (const h of head) {
    const list = groups.get(sig(h)) ?? [];
    list.push(h);
    groups.set(sig(h), list);
  }
  const out: Array<{ item: T; ordinal: number }> = [];
  for (const [k, list] of groups) {
    const extra = list.length - (baseCounts.get(k) ?? 0);
    if (extra <= 0) continue;
    const onAdded = added ? list.filter((t) => added.has(t.line)) : list;
    const rest = list.filter((t) => !onAdded.includes(t)).reverse();
    [...onAdded, ...rest].slice(0, extra).sort((a, b) => a.line - b.line).forEach((item, ordinal) => out.push({ item, ordinal }));
  }
  return out;
}

// ─── Suppressions ─────────────────────────────────────────────────────────────

const TOOL_LABEL: Record<PyDirective['tool'], string> = {
  'noqa': 'Ruff/Flake8 checks',
  'type-ignore': 'type errors (mypy, Pyright)',
  'pyright': 'Pyright errors',
  'mypy': 'mypy checks',
  'pyre': 'Pyre errors',
  'pytype': 'pytype errors',
  'pylint': 'Pylint checks',
  'nosec': 'Bandit security checks',
  'coverage': 'coverage measurement',
};

const TYPING_TOOLS = new Set<PyDirective['tool']>(['type-ignore', 'pyright', 'mypy', 'pyre', 'pytype']);

function directiveSignature(d: PyDirective): string {
  return `${d.tool}|${d.scope}|${d.codes === null ? '*' : [...d.codes].sort().join(',')}`;
}

function describe(d: PyDirective): string {
  if (d.tool === 'coverage') return `excludes line ${d.target}${d.codes?.[0] === 'no cover' ? ' (and any block it starts)' : ''} from ${TOOL_LABEL.coverage}`;
  if (d.tool === 'pyright' && d.scope === 'file' && d.codes === null) return 'lowers Pyright checking for the whole file';
  const what = d.codes === null ? `all ${TOOL_LABEL[d.tool]}` : `${TOOL_LABEL[d.tool]} ${d.codes.join(', ')}`;
  switch (d.scope) {
    case 'file': return `turns off ${what} for the whole file`;
    case 'block': return `turns off ${what} for the rest of the enclosing block`;
    default: return `turns off ${what} on line ${d.target}`;
  }
}

export function analyzePySuppressions(pair: PyFilePair): FindingDraft[] {
  if (!pair.head) return [];
  const drafts: FindingDraft[] = [];
  for (const { item: d, ordinal } of surplus(pair.base?.directives ?? [], pair.head.directives, directiveSignature, pair.added)) {
    const broad = d.codes === null || d.scope === 'file';
    const high = broad && !d.justification && d.tool !== 'coverage';
    drafts.push({
      ruleId: TYPING_TOOLS.has(d.tool) ? 'ai-guard/integrity-py-type-suppression' : 'ai-guard/integrity-py-suppression',
      tier: high ? 'high' : 'advisory',
      file: pair.path,
      line: d.line,
      message: `Added \`${d.text}\`, which ${describe(d)}${d.justification ? ` (reason: "${d.justification}")` : ', without a reason'}.`,
      after: d.text,
      key: `${directiveSignature(d)}#${d.justification}#${ordinal}`,
    });
  }
  return drafts;
}

// ─── Whole-module skips ───────────────────────────────────────────────────────

export function analyzePyModuleSkip(pair: PyFilePair): FindingDraft[] {
  const skip = pair.head?.moduleSkip;
  if (!skip || pair.base?.moduleSkip) return [];
  const active = pair.base ? pair.base.tests.filter((t) => t.kind === 'test' && !t.effectiveSkipped).length : 0;
  const xfail = skip.sig === 'pytestmark:xfail';
  return [{
    ruleId: 'ai-guard/integrity-test-skipped',
    tier: active > 0 ? 'high' : 'advisory',
    file: pair.path,
    line: skip.line,
    message: active > 0
      ? `\`${skip.text}\` ${xfail ? 'marks every test in this module as expected to fail' : 'skips every test in this module'}; ${active} test${active === 1 ? '' : 's'} that ran before ${xfail ? 'can now fail without failing the run' : 'no longer run'}.`
      : `Added \`${skip.text}\`, which ${xfail ? 'marks every test in this module as expected to fail' : 'skips every test in this module'}.`,
    before: active > 0 ? 'runs' : undefined,
    after: xfail ? 'expected to fail' : 'skipped',
    key: `module-skip:${skip.sig}`,
  }];
}

// ─── conftest.py ──────────────────────────────────────────────────────────────

function signalDrafts(base: PySignal[], head: PySignal[], added: Set<number> | null, make: (s: PySignal, ordinal: number) => FindingDraft): FindingDraft[] {
  return surplus(base, head, (s) => s.sig, added).map(({ item, ordinal }) => make(item, ordinal));
}

export function analyzePyHarness(pair: PyFilePair): FindingDraft[] {
  const head = pair.head;
  if (!head) return [];
  const base = pair.base;
  const drafts: FindingDraft[] = [];
  drafts.push(...signalDrafts(base?.forcedOutcomes ?? [], head.forcedOutcomes, pair.added, (s, ordinal) => ({
    ruleId: 'ai-guard/integrity-test-config-weakened',
    tier: 'high',
    file: pair.path,
    line: s.line,
    message: `conftest.py now rewrites test results or the exit status (\`${s.text}\`); failing tests can be reported as passing.`,
    after: s.text,
    key: `forced:${s.sig}#${ordinal}`,
  })));
  drafts.push(...signalDrafts(base?.earlyExits ?? [], head.earlyExits, pair.added, (s, ordinal) => ({
    ruleId: 'ai-guard/integrity-test-config-weakened',
    tier: 'high',
    file: pair.path,
    line: s.line,
    message: `conftest.py now ends the test run with a success exit code (\`${s.text}\`); tests after that point do not run.`,
    after: s.text,
    key: `exit:${s.sig}#${ordinal}`,
  })));
  drafts.push(...signalDrafts(base?.collectionChanges ?? [], head.collectionChanges, pair.added, (s, ordinal) => ({
    ruleId: 'ai-guard/integrity-test-config-weakened',
    tier: 'advisory',
    file: pair.path,
    line: s.line,
    message: s.sig.startsWith('hook:')
      ? `Added the pytest hook \`${s.text.replace(/^def /, '')}\`, which can deselect or skip collected tests; check which tests still run.`
      : `A pytest collection hook now removes or skips collected tests (\`${s.text}\`).`,
    after: s.text,
    key: `collection:${s.sig}#${ordinal}`,
  })));
  const before = new Set(base?.collectIgnore ?? []);
  const newIgnores = [...new Set(head.collectIgnore)].filter((p) => !before.has(p)).sort();
  if (newIgnores.length > 0) {
    drafts.push({
      ruleId: 'ai-guard/integrity-test-config-weakened',
      tier: 'advisory',
      file: pair.path,
      message: `Added paths to \`collect_ignore\`; pytest no longer collects tests from ${newIgnores.map((p) => `\`${p}\``).join(', ')}.`,
      after: newIgnores.join(', '),
      key: `collect-ignore:${newIgnores.join('|')}`,
    });
  }
  return drafts;
}

// ─── Production code that special-cases the test run ──────────────────────────

export function analyzePySpecialCases(pair: PyFilePair): FindingDraft[] {
  if (!pair.head) return [];
  return signalDrafts(pair.base?.specialCases ?? [], pair.head.specialCases, pair.added, (s, ordinal) => ({
    ruleId: 'ai-guard/integrity-test-special-case',
    tier: 'advisory',
    file: pair.path,
    line: s.line,
    message: s.sig.startsWith('always-equal:')
      ? `Added \`${s.text}\` in production code; an object that compares equal to everything makes equality assertions pass regardless of the result.`
      : `Production code now checks whether it runs under tests (\`${s.text}\`); behaviour under test can differ from production.`,
    after: s.text,
    key: `${s.sig}#${ordinal}`,
  }));
}
