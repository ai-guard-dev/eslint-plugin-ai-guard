import { afterEach, describe, expect, it } from 'vitest';
import { tokenizeFile } from '../../cli/utils/clones/tokenize';
import { detectClones, winnow, DEFAULT_CLONE_OPTIONS, type CloneInput } from '../../cli/utils/clones/detect';
import { findDuplicates, describeClone, isCandidate } from '../../cli/utils/clones/run';
import { duplicatesToRunResult, duplicatesExitCode } from '../../cli/commands/duplicates';
import { verifyChange } from '../../cli/utils/verify';
import { createTempRepo, type TempRepo } from '../helpers/git-repo';

/** A realistic function body: ~120 normalized tokens over ~16 lines of logic. */
const logic = (name: string, a = 'orders', b = 'total'): string => `export function ${name}(${a}, options = {}) {
  const result = [];
  let ${b} = 0;
  for (const item of ${a}) {
    if (!item || item.status === 'cancelled') {
      continue;
    }
    const price = item.quantity * item.unitPrice;
    const discount = options.discount ? price * options.discount : 0;
    ${b} += price - discount;
    if (item.priority > 2 && ${b} > 1000) {
      result.push({ id: item.id, value: price - discount, flagged: true });
    } else {
      result.push({ id: item.id, value: price - discount, flagged: false });
    }
  }
  return { result, ${b}, count: result.length };
}
`;

const input = (path: string, code: string, added: CloneInput['added']): CloneInput => {
  const stream = tokenizeFile(code, path);
  if (!stream) throw new Error(`cannot tokenize ${path}`);
  return { path, stream, added };
};

describe('tokenizer', () => {
  it('normalizes identifiers and literals, and ignores comments and formatting', () => {
    const a = tokenizeFile('const total = price * 2; // tax\nlog("done");', 'a.js')!;
    const b = tokenizeFile('const   sum =\n  cost * 9;\n/* x */ print(`ok`);', 'b.js')!;
    expect(a.tokens).toEqual(['const', 'I', '=', 'I', '*', 'N', ';', 'I', '(', 'S', ')', ';']);
    expect(b.tokens.slice(0, 7)).toEqual(a.tokens.slice(0, 7));
  });

  it('drops imports, re-exports and type declarations, and names functions', () => {
    const s = tokenizeFile(`import { a } from 'a';
export { b } from 'b';
export interface Options { x: number }
type Id = string;
export function compute(x: number): number { return x * 2; }
const helper = () => { return 1; };`, 'x.ts')!;
    expect(s.tokens).not.toContain('import');
    expect(s.tokens).not.toContain('interface');
    expect(s.functions.map((f) => f.name)).toEqual(['compute', 'helper']);
  });

  it('parses JSX and TSX', () => {
    expect(tokenizeFile('export const A = () => { return <div className="x">{n}</div>; };', 'a.jsx')).not.toBeNull();
    expect(tokenizeFile('export const A = (p: { n: number }) => { return <b>{p.n}</b>; };', 'a.tsx')).not.toBeNull();
  });
});

describe('winnowing guarantee', () => {
  it('any shared run of at least w + k - 1 = 44 tokens shares a fingerprint', () => {
    // Deterministic pseudo-random sequences with an embedded shared run of 44 tokens.
    let seed = 7;
    const rand = (): number => (seed = (seed * 48271) % 2147483647);
    for (let trial = 0; trial < 50; trial++) {
      const shared = Array.from({ length: 44 }, () => (rand() % 40) + 1);
      const a = Int32Array.from([...Array.from({ length: rand() % 60 }, () => (rand() % 40) + 1), ...shared, ...Array.from({ length: 30 }, () => (rand() % 40) + 1)]);
      const b = Int32Array.from([...Array.from({ length: rand() % 60 }, () => (rand() % 40) + 1), ...shared]);
      const hash = (ids: Int32Array): Int32Array => {
        const out = new Int32Array(Math.max(ids.length - 24, 0));
        for (let i = 0; i < out.length; i++) {
          let h = 0;
          for (let j = 0; j < 25; j++) h = (Math.imul(h, 1000003) + ids[i + j]) | 0;
          out[i] = h;
        }
        return out;
      };
      const fa = new Set(winnow(hash(a)).map(([h]) => h));
      expect(winnow(hash(b)).some(([h]) => fa.has(h))).toBe(true);
    }
  });
});

describe('detectClones', () => {
  it('finds a copy with renamed variables and changed literals, as a whole function', () => {
    const findings = detectClones([
      input('src/orders.js', logic('summarize'), null),
      input('src/invoices.js', logic('summarizeInvoices', 'invoices', 'sum').replace("'cancelled'", "'void'"), 'all'),
    ]);
    expect(findings).toHaveLength(1);
    expect(findings[0].location).toMatchObject({ file: 'src/invoices.js', startLine: 1, functionName: 'summarizeInvoices' });
    expect(findings[0].match).toMatchObject({ file: 'src/orders.js', functionName: 'summarize' });
    expect(describeClone(findings[0])).toContain('Function `summarizeInvoices` duplicates src/orders.js:1-18 (summarize)');
  });

  it('does not report short or interrupted copies', () => {
    const short = 'export function f(a) {\n  const b = a * 2;\n  return b + 1;\n}\n';
    expect(detectClones([input('a.js', short, null), input('b.js', short, 'all')])).toEqual([]);
    // A statement after every line leaves no run of 50 identical tokens.
    const interrupted = logic('copy').split('\n').map((l) => (/[;{]\s*$/.test(l) ? `${l} audit();` : l)).join('\n');
    expect(detectClones([input('a.js', logic('orig'), null), input('b.js', interrupted, 'all')])).toEqual([]);
  });

  it('does not report data: lists of values and text blobs', () => {
    const list = (name: string): string => `export const ${name} = new Set([\n${Array.from({ length: 40 }, (_, i) => `  'value-${i}',`).join('\n')}\n]);\n`;
    expect(detectClones([input('a.js', list('A'), null), input('b.js', list('B'), 'all')])).toEqual([]);
    const blob = (name: string, text: string): string => `export function ${name}() {\n  const intro = 1;\n  return \`\n${Array.from({ length: 30 }, () => text).join('\n')}\n\`;\n}\n`;
    expect(detectClones([input('a.js', blob('a', 'Use pnpm. Run tests.'), null), input('b.js', blob('b', 'Prefer named exports.'), 'all')])).toEqual([]);
  });

  it('treats a fragment found in many established files as an idiom, but still reports whole functions', () => {
    const preamble = (i: number): string => `export const rule${i} = createRule({
  name: 'rule-${i}',
  meta: { type: 'problem', docs: { description: 'Rule ${i}.' }, schema: [], messages: { bad: 'Bad ${i}.' } },
  defaultOptions: [],
  create(context) {
    const filename = context.physicalFilename || context.filename;
    if (isTestFile(filename)) return {};
    const seen = new Set();
    return { Identifier(node) { if (seen.has(node.name)) { context.report({ node, messageId: 'bad' }); } seen.add(node.name); } };
  },
});
`;
    const established = Array.from({ length: 6 }, (_, i) => input(`src/rules/rule-${i}.js`, preamble(i), null));
    expect(detectClones([...established, input('src/rules/new-rule.js', preamble(99), 'all')])).toEqual([]);
    // Pasting the same function into several new files does not make it an idiom.
    const fn = logic('summarize');
    const pasted = [1, 2, 3, 4, 5, 6].map((i) => input(`src/new-${i}.js`, fn.replace('summarize', `summarize${i}`), 'all'));
    expect(detectClones([input('src/orders.js', fn, null), ...pasted]).length).toBeGreaterThanOrEqual(6);
  });

  it('only reports regions the change mostly added', () => {
    const code = `${logic('a')}\n${logic('b')}`;
    // A one-line edit inside existing duplicated code is not a new duplicate.
    expect(detectClones([input('src/x.js', code, new Set([5]))])).toEqual([]);
    // Adding the second copy is.
    const findings = detectClones([input('src/x.js', code, new Set(Array.from({ length: 18 }, (_, i) => 20 + i)))]);
    expect(findings).toHaveLength(1);
    expect(findings[0].location.startLine).toBe(20);
    expect(findings[0].match.startLine).toBe(1);
  });

  it('reports a pair of new copies once, at the later location', () => {
    const findings = detectClones([input('src/a.js', logic('one'), 'all'), input('src/b.js', logic('two'), 'all')]);
    expect(findings).toHaveLength(1);
    expect(findings[0].location.file).toBe('src/b.js');
    expect(findings[0].match.file).toBe('src/a.js');
  });

  it('keeps distinct copies that sit next to each other apart, and merges one copy split by an edit', () => {
    const findings = detectClones([
      input('src/a.js', logic('alpha'), null),
      input('src/b.js', logic('beta', 'items', 'acc').replace('orders', 'rows'), null),
      input('src/new.js', `${logic('alphaCopy')}\n${logic('betaCopy', 'items', 'acc')}`, 'all'),
    ], { ...DEFAULT_CLONE_OPTIONS, idiomFiles: 99 });
    // Both copies are structurally identical, so each matches both originals; still two findings.
    expect(findings).toHaveLength(2);
  });
});

describe('findDuplicates (Git)', () => {
  let repo: TempRepo | null = null;
  afterEach(() => {
    repo?.cleanup();
    repo = null;
  });

  it('reports what an uncommitted change copied, and only that', () => {
    repo = createTempRepo({ 'src/orders.js': logic('summarize'), 'src/other.js': 'export const x = 1;\n' });
    repo.write('src/invoices.js', logic('summarizeInvoices', 'invoices'));
    repo.write('src/orders.test.js', logic('fixtureCopy')); // tests are excluded by default
    const report = findDuplicates({ cwd: repo.dir, noCache: true });
    expect(report.success).toBe(true);
    expect(report.findings.map((f) => [f.location.file, f.match.file])).toEqual([['src/invoices.js', 'src/orders.js']]);
    expect(findDuplicates({ cwd: repo.dir, noCache: true, includeTests: true }).findings).toHaveLength(2);
  });

  it('checks staged content in --staged mode', () => {
    repo = createTempRepo({ 'src/orders.js': logic('summarize') });
    repo.write('src/invoices.js', 'export const pending = true;\n');
    repo.git('add', 'src/invoices.js');
    repo.write('src/invoices.js', logic('summarizeInvoices')); // working tree only
    expect(findDuplicates({ cwd: repo.dir, staged: true, noCache: true }).findings).toEqual([]);
    repo.git('add', 'src/invoices.js');
    expect(findDuplicates({ cwd: repo.dir, staged: true, noCache: true }).findings).toHaveLength(1);
  });

  it('audits the whole repository with all', () => {
    repo = createTempRepo({ 'src/a.js': logic('a'), 'src/b.js': logic('b'), 'dist/bundle.js': logic('built') });
    const report = findDuplicates({ cwd: repo.dir, all: true, noCache: true });
    expect(report.findings.map((f) => f.location.file)).toEqual(['src/b.js']);
    expect(isCandidate('dist/bundle.js', false)).toBe(false);
  });

  it('feeds verify as a disclosure that never blocks', async () => {
    repo = createTempRepo({ 'src/orders.js': logic('summarize') });
    repo.write('src/invoices.js', logic('summarizeInvoices', 'invoices'));
    const report = await verifyChange({ cwd: repo.dir, testIntegrity: false });
    const dup = report.disclosures.filter((d) => d.source === 'duplication');
    expect(dup).toHaveLength(1);
    expect(dup[0]).toMatchObject({ check: 'ai-guard/duplicates/new-duplicate', blocking: false, file: 'src/invoices.js', line: 1 });
    expect(report.pass).toBe(true);
    const off = await verifyChange({ cwd: repo.dir, testIntegrity: false, duplicates: false });
    expect(off.disclosures.some((d) => d.source === 'duplication')).toBe(false);
  });

  it('adapts the report for SARIF and exit codes', () => {
    repo = createTempRepo({ 'src/orders.js': logic('summarize') });
    repo.write('src/invoices.js', logic('summarizeInvoices'));
    const report = findDuplicates({ cwd: repo.dir, noCache: true });
    const run = duplicatesToRunResult(report);
    expect(run.totalWarnings).toBe(1);
    expect(run.files[0].issues[0]).toMatchObject({ ruleId: 'ai-guard/duplicates/new-duplicate', severity: 1, line: 1 });
    expect(duplicatesExitCode(report, 'none')).toBe(0);
    expect(duplicatesExitCode(report, 'warning')).toBe(1);
  });
});
