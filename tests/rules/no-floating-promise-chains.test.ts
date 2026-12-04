/**
 * no-floating-promise: forms that left a rejection unhandled but passed.
 *
 * - `.then(onFulfilled)` and `.finally(fn)` do not handle a rejection
 * - `this.save()` calling an async method of the same class
 * - optional calls (`save?.()`, `repo?.save()`)
 * - calls in `a && b()`, `c ? b() : d()` and `a(), b()` statements
 *
 * A single-argument `.then` is only reported when the chain starts at a known
 * promise: Cypress-style `cy.get(…).then(fn)` chains are not promises.
 */
import { ruleTester } from '../helpers/rule-tester';
import { noFloatingPromise } from '../../src/rules/async/no-floating-promise';

const S = 'async function save() { await db.write(); }\n';

ruleTester.run('no-floating-promise (chains and expressions)', noFloatingPromise, {
  valid: [
    // Promise.allSettled never rejects
    { code: `Promise.allSettled([fetch(a), fetch(b)]);` },
    { code: `Promise.allSettled([fetch(a)]).finally(done);` },
    { code: `${S}save().catch(report);` },
    { code: `${S}save().then(done, report);` },
    { code: `${S}save().then(done).catch(report);` },
    { code: `${S}save().finally(cleanup).catch(report);` },
    { code: `${S}void save();` },
    { code: `${S}export function f(c) { void (c && save()); }` },
    { code: `${S}export async function f(c) { await (c ? save() : null); }` },
    // Not a known promise source: no report for a one-argument .then
    { code: `cy.get('button').then(($el) => $el.click());` },
    { code: `cy.get('button').should('be.visible').then(fn);` },
    { code: `$('#x').animate({}).then(next);` },
    // Synchronous method of the same class
    { code: `class A { save() { return 1; } run() { this.save(); } }` },
    // An async method that handles its own errors (same policy as local async functions)
    { code: `class A { async save() { try { await db.write(); } catch (e) { log(e); } } run() { this.save(); } }` },
    { code: `function sync() {}\nexport function f(c) { c && sync(); }` },
  ],
  invalid: [
    // allSettled never rejects, but a .then callback can throw
    {
      code: `Promise.allSettled([save()]).then(show);`,
      errors: [{ messageId: 'floatingPromise', suggestions: [{ messageId: 'markVoid', output: `void Promise.allSettled([save()]).then(show);` }] }],
    },
    {
      code: `${S}save().then(done);`,
      errors: [{ messageId: 'floatingPromise', suggestions: [{ messageId: 'markVoid', output: `${S}void save().then(done);` }] }],
    },
    {
      code: `${S}save().finally(cleanup);`,
      errors: [{ messageId: 'floatingPromise', suggestions: [{ messageId: 'markVoid', output: `${S}void save().finally(cleanup);` }] }],
    },
    {
      code: `${S}save().catch(report).then(done);`,
      errors: [{ messageId: 'floatingPromise', suggestions: [{ messageId: 'markVoid', output: `${S}void save().catch(report).then(done);` }] }],
    },
    {
      code: `fetch('/x').then((r) => r.json());`,
      errors: [{ messageId: 'floatingPromise', suggestions: [{ messageId: 'markVoid', output: `void fetch('/x').then((r) => r.json());` }] }],
    },
    {
      code: `${S}save().catch();`,
      errors: [{ messageId: 'floatingPromise', suggestions: [{ messageId: 'markVoid', output: `${S}void save().catch();` }] }],
    },
    {
      code: 'class Repo {\n  async save() { await db.write(); }\n  update() { this.save(); }\n}',
      errors: [{ messageId: 'floatingPromise', suggestions: [{ messageId: 'markVoid', output: 'class Repo {\n  async save() { await db.write(); }\n  update() { void this.save(); }\n}' }] }],
    },
    {
      code: 'class Repo {\n  save = async () => { await db.write(); };\n  async update() { this.save(); }\n}',
      errors: [{
        messageId: 'floatingPromise',
        suggestions: [
          { messageId: 'addAwait', output: 'class Repo {\n  save = async () => { await db.write(); };\n  async update() { await this.save(); }\n}' },
          { messageId: 'markVoid', output: 'class Repo {\n  save = async () => { await db.write(); };\n  async update() { void this.save(); }\n}' },
        ],
      }],
    },
    {
      code: 'class Repo {\n  async #persist() { await db.write(); }\n  update() { this.#persist(); }\n}',
      errors: [{ messageId: 'floatingPromise', suggestions: [{ messageId: 'markVoid', output: 'class Repo {\n  async #persist() { await db.write(); }\n  update() { void this.#persist(); }\n}' }] }],
    },
    {
      code: 'const save = async () => { await db.write(); };\nsave?.();',
      errors: [{ messageId: 'floatingPromise', suggestions: [{ messageId: 'markVoid', output: 'const save = async () => { await db.write(); };\nvoid save?.();' }] }],
    },
    {
      code: `${S}export function f(c) { c && save(); }`,
      errors: [{ messageId: 'floatingPromise', suggestions: [{ messageId: 'markVoid', output: `${S}export function f(c) { void (c && save()); }` }] }],
    },
    {
      code: `${S}export async function f(c) { c ? save() : null; }`,
      errors: [{
        messageId: 'floatingPromise',
        suggestions: [
          { messageId: 'addAwait', output: `${S}export async function f(c) { await (c ? save() : null); }` },
          { messageId: 'markVoid', output: `${S}export async function f(c) { void (c ? save() : null); }` },
        ],
      }],
    },
    {
      code: `${S}export function f() { log('start'), save(); }`,
      errors: [{ messageId: 'floatingPromise', suggestions: [{ messageId: 'markVoid', output: `${S}export function f() { void (log('start'), save()); }` }] }],
    },
  ],
});

ruleTester.run('no-floating-promise (.finally after a handler)', noFloatingPromise, {
  valid: [
    // .finally passes the receiver's outcome through
    { code: `async function main() { await run(); }\nmain().catch(report).finally(() => process.exit(0));` },
  ],
  invalid: [],
});

ruleTester.run('no-floating-promise (parameters are not async functions)', noFloatingPromise, {
  // A parameter's scope definition node is the enclosing function, which made
  // every callback called inside an async function look like an async call.
  valid: [
    { code: `export async function run(onProgress) { await step(); onProgress(); }` },
    { code: `export const run = async (log) => { log('x'); await step(); };` },
    { code: `export async function run({ notify }) { notify(); await step(); }` },
    { code: `export async function run(cb) { await step(); cb && cb(); }` },
  ],
  invalid: [
    {
      code: `async function poll() { await wait(); poll(); }`,
      errors: [{
        messageId: 'floatingPromise',
        suggestions: [
          { messageId: 'addAwait', output: `async function poll() { await wait(); await poll(); }` },
          { messageId: 'markVoid', output: `async function poll() { await wait(); void poll(); }` },
        ],
      }],
    },
  ],
});
