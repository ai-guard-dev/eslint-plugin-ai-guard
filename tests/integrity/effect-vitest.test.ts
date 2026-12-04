/**
 * Check integrity with @effect/vitest tests: `it.effect` and friends are
 * tests, `layer(...)("name", ...)` blocks are suites, and the assertion
 * functions of @effect/vitest/utils count as assertions.
 */

import { describe, it, expect, afterEach, vi } from 'vitest';
import { createTempRepo, type TempRepo } from '../helpers/git-repo';
import { analyzeIntegrity } from '../../cli/utils/integrity/engine';
import type { IntegrityFinding } from '../../cli/utils/integrity/types';

vi.setConfig({ testTimeout: 60000, hookTimeout: 60000 });

let repo: TempRepo | null = null;
afterEach(() => { repo?.cleanup(); repo = null; });

const HEADER = 'import { it, expect, layer } from "@effect/vitest";\nimport { Effect } from "effect";\n';
const PLAIN = `${HEADER}it("adds", () => { expect(add(1, 2)).toBe(3); });\nit("totals", () => { expect(total()).toBe(3); });\n`;
const EFFECT = `${HEADER}it.effect("adds", () => Effect.sync(() => { expect(add(1, 2)).toBe(3); }));\nit.effect("totals", () => Effect.sync(() => { expect(total()).toBe(3); }));\n`;

async function findings(base: string, head: string): Promise<IntegrityFinding[]> {
  repo = createTempRepo({ 'src/cart.test.ts': base });
  repo.write('src/cart.test.ts', head);
  return (await analyzeIntegrity({ cwd: repo.dir })).findings;
}

const ids = (fs: IntegrityFinding[]): string[] => fs.map((f) => `${f.tier}:${f.ruleId.replace('ai-guard/integrity-', '')}`).sort();

describe('@effect/vitest', () => {
  it('rewriting it(...) as it.effect(...) is not a deleted test', async () => {
    expect(ids(await findings(PLAIN, EFFECT))).toEqual([]);
  });

  it('skipping an it.effect test is reported', async () => {
    const f = await findings(EFFECT, EFFECT.replace('it.effect("adds"', 'it.effect.skip("adds"'));
    expect(ids(f)).toEqual(['high:test-skipped']);
    expect(f[0].message).toContain('"adds"');
  });

  it('focusing an it.scoped test is reported', async () => {
    const base = EFFECT.replace(/it\.effect\(/g, 'it.scoped(');
    expect(ids(await findings(base, base.replace('it.scoped("adds"', 'it.scoped.only("adds"')))).toEqual(['high:test-focused']);
  });

  it('deleting an it.effect test is reported', async () => {
    const head = EFFECT.split('\n').filter((l) => !l.includes('"totals"')).join('\n');
    expect(ids(await findings(EFFECT, head))).toContain('high:test-count-reduced');
  });

  it('a named layer block is a suite in the test path', async () => {
    const base = `${HEADER}layer(Db.Live)("db", (it) => {\n  it.effect("reads", () => Effect.sync(() => { expect(read()).toEqual([]); }));\n});\n`;
    const f = await findings(base, base.replace('it.effect("reads"', 'it.effect.skip("reads"'));
    expect(ids(f)).toEqual(['high:test-skipped']);
    expect(f[0].message).toContain('db > reads');
  });

  it('counts @effect/vitest/utils assertions', async () => {
    const utils = 'import { it } from "@effect/vitest";\nimport { strictEqual, deepStrictEqual } from "@effect/vitest/utils";\n';
    const base = `${utils}it("x", () => { strictEqual(a(), 1); deepStrictEqual(b(), []); });\n`;
    const head = `${utils}it("x", () => { strictEqual(a(), 1); });\n`;
    expect(ids(await findings(base, head))).toEqual(['advisory:assertions-reduced']);
  });
});
