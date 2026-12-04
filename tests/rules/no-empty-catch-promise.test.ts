/**
 * no-empty-catch: `.catch(() => {})` and `.then(f, () => {})` swallow a
 * rejection exactly like `catch {}` does, and no rule reported them. They
 * also made a floating promise look handled to no-floating-promise.
 */
import { ruleTester } from '../helpers/rule-tester';
import { noEmptyCatch } from '../../src/rules/reliability/no-empty-catch';

ruleTester.run('no-empty-catch (promise handlers)', noEmptyCatch, {
  valid: [
    { code: `save().catch((err) => log(err));` },
    { code: `save().catch(() => { /* the cache is optional: a miss is fine */ });` },
    { code: `save().catch(() => null);` },
    { code: `save().catch(report);` },
    { code: `save().then(() => {}, (err) => log(err));` },
    // A one-argument .then is not a rejection handler
    { code: `save().then(() => {});` },
    // Not a promise method call
    { code: `catchers.catch;` },
    { code: `obj['catch'](() => {}, extra);` },
  ],
  invalid: [
    {
      code: `save().catch(() => {});`,
      errors: [{ messageId: 'emptyCatch', suggestions: [{ messageId: 'rethrow', output: `save().catch((error) => { throw error; });` }] }],
    },
    {
      code: `save().catch((e) => {});`,
      errors: [{ messageId: 'emptyCatch', suggestions: [{ messageId: 'rethrow', output: `save().catch((e) => { throw e; });` }] }],
    },
    {
      code: `save().catch(function () {});`,
      errors: [{ messageId: 'emptyCatch', suggestions: [{ messageId: 'rethrow', output: `save().catch(function (error) { throw error; });` }] }],
    },
    {
      code: `save().catch(async () => {});`,
      errors: [{ messageId: 'emptyCatch', suggestions: [{ messageId: 'rethrow', output: `save().catch(async (error) => { throw error; });` }] }],
    },
    {
      code: `save().then(done, () => {});`,
      errors: [{ messageId: 'emptyCatch', suggestions: [{ messageId: 'rethrow', output: `save().then(done, (error) => { throw error; });` }] }],
    },
    {
      code: `save()?.catch(() => {});`,
      errors: [{ messageId: 'emptyCatch', suggestions: [{ messageId: 'rethrow', output: `save()?.catch((error) => { throw error; });` }] }],
    },
    {
      code: `save().catch(() => { /* TODO: handle */ });`,
      errors: [{ messageId: 'placeholderCatch', suggestions: [{ messageId: 'rethrow', output: `save().catch((error) => { throw error; });` }] }],
    },
    {
      code: `save().catch(({ code }) => {});`,
      errors: [{ messageId: 'emptyCatch', suggestions: [] }],
    },
  ],
});
