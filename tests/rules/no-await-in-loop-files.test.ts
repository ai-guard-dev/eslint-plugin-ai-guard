import { ruleTester } from '../helpers/rule-tester';
import { noAwaitInLoop } from '../../src/rules/async/no-await-in-loop';

const LOOP = 'async function run(items) { for (const item of items) { await save(item); } }';

// Test, seed and mock files are skipped — including Windows paths, which the
// old '/tests/' substring check never matched.
ruleTester.run('no-await-in-loop (non-production files)', noAwaitInLoop, {
  valid: [
    { code: LOOP, filename: '/repo/tests/setup.js' },
    { code: LOOP, filename: 'C:\\repo\\backend\\tests\\setup.js' },
    { code: LOOP, filename: 'C:\\repo\\src\\__tests__\\db.ts' },
    { code: LOOP, filename: '/repo/backend/src/utils/seeder.js' },
    { code: LOOP, filename: '/repo/backend/sample-seeder.js' },
    { code: LOOP, filename: '/repo/prisma/seed.ts' },
    { code: LOOP, filename: '/repo/src/mocks/handlers.ts' },
    { code: LOOP, filename: 'C:\\repo\\src\\simulation\\run.ts' },
    { code: LOOP, filename: 'C:\\repo\\src\\jobs\\sync.ts', options: [{ allowPatterns: ['**/jobs/**'] }] },
  ],
  invalid: [
    {
      code: LOOP,
      filename: 'C:\\repo\\src\\services\\orders.ts',
      errors: [{ messageId: 'awaitInLoop', suggestions: [{ messageId: 'useParallel', output: 'async function run(items) { await Promise.all(Array.from(items, async (item) => await save(item))); }' }] }],
    },
  ],
});
