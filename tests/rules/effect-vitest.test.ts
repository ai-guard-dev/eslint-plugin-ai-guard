/**
 * @effect/vitest support in the test rules: `it.effect`, `it.scoped`,
 * `it.live`, `it.scopedLive` and `it.prop` declare tests; `assert` from
 * @effect/vitest and the functions of @effect/vitest/utils are assertions; a
 * property test asserts through the value its predicate returns.
 */
import { tsRuleTester } from '../helpers/rule-tester';
import { noAssertionlessTest } from '../../src/rules/ai-patterns/no-assertionless-test';
import { noTautologicalAssertion } from '../../src/rules/ai-patterns/no-tautological-assertion';

const filename = 'src/user.test.ts';
const header = 'import { it, expect, layer } from "@effect/vitest";\nimport { Effect } from "effect";\n';

tsRuleTester.run('no-assertionless-test-effect-vitest', noAssertionlessTest, {
  valid: [
    { code: `${header}it.effect("loads", () => Effect.gen(function* () { const u = yield* load(); expect(u.id).toBe(1); }));`, filename },
    { code: `${header}it.scoped("opens", () => Effect.gen(function* () { expect(yield* open()).toBe(true); }));`, filename },
    { code: `${header}it.live("waits", () => Effect.sync(() => { expect(now()).toBeGreaterThan(0); }));`, filename },
    // assert from @effect/vitest, under any local name
    { code: 'import { it, assert as A } from "@effect/vitest";\nit.effect("x", () => Effect.sync(() => A.strictEqual(a(), 1)));', filename },
    // functions of @effect/vitest/utils
    { code: 'import { it } from "@effect/vitest";\nimport { strictEqual, deepStrictEqual } from "@effect/vitest/utils";\nit("x", () => { strictEqual(a(), 1); deepStrictEqual(b(), []); });', filename },
    // a property test asserts through what its predicate returns
    { code: `${header}it.prop("commutes", [fc.integer(), fc.integer()], ([a, b]) => add(a, b) === add(b, a));`, filename },
    { code: `${header}it.effect.prop("round-trips", [arb], ([x]) => Effect.gen(function* () { return (yield* decode(yield* encode(x))) === x; }));`, filename },
    // skipped and pending
    { code: `${header}it.effect.skip("later", () => Effect.void);`, filename },
    { code: `${header}it.effect.todo("later");`, filename },
    // it.flakyTest wraps an Effect inside a test; it declares nothing itself
    { code: `${header}it.effect("retries", () => it.flakyTest(Effect.gen(function* () { expect(yield* run()).toBe(1); })));`, filename },
    // tests inside a layer block
    { code: `${header}layer(Db.Live)("db", (it) => { it.effect("reads", () => Effect.gen(function* () { expect(yield* read()).toEqual([]); })); });`, filename },
  ],
  invalid: [
    { code: `${header}it.effect("loads", () => Effect.gen(function* () {\n  yield* load();\n}));`, filename, errors: [{ messageId: 'noAssertions' }] },
    { code: `${header}it.scoped("opens", () => Effect.gen(function* () { yield* open(); }));`, filename, errors: [{ messageId: 'noAssertions' }] },
    { code: `${header}it.live("waits", () => Effect.sleep("1 second"));`, filename, errors: [{ messageId: 'noAssertions' }] },
    { code: `${header}it.scopedLive("runs", () => Effect.gen(function* () { yield* run(); }));`, filename, errors: [{ messageId: 'noAssertions' }] },
    { code: `${header}it.effect.each([1, 2])("runs %s", (n) => Effect.sync(() => run(n)));`, filename, errors: [{ messageId: 'noAssertions' }] },
    { code: `${header}it.prop("runs", [fc.integer()], ([n]) => { run(n); });`, filename, errors: [{ messageId: 'noAssertions' }] },
    { code: `${header}layer(Db.Live)("db", (it) => { it.effect("reads", () => Effect.gen(function* () { yield* read(); })); });`, filename, errors: [{ messageId: 'noAssertions' }] },
  ],
});

tsRuleTester.run('no-tautological-assertion-effect-vitest', noTautologicalAssertion, {
  valid: [
    { code: `${header}it.effect("x", () => Effect.gen(function* () { expect(yield* run()).toBe(1); }));`, filename },
  ],
  invalid: [
    { code: `${header}it.effect("x", () => Effect.gen(function* () { expect(true).toBe(true); }));`, filename, errors: 1 },
  ],
});
