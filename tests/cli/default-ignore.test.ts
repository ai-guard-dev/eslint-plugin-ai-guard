import { describe, expect, it } from 'vitest';
import { isDefaultIgnored } from '../../cli/utils/eslint-runner';

describe('isDefaultIgnored', () => {
  it('skips build output, dependencies and vendored code', () => {
    expect(isDefaultIgnored('node_modules/x/index.js')).toBe(true);
    expect(isDefaultIgnored('apps/web/.next/server/app.js')).toBe(true);
    expect(isDefaultIgnored('src/vendor/lib.js')).toBe(true);
  });

  it('skips minified bundles (found by verify on djangoproject.com: static/js/lib/jquery.min.js)', () => {
    expect(isDefaultIgnored('djangoproject/static/js/lib/jquery.min.js')).toBe(true);
    expect(isDefaultIgnored('public/app.min.mjs')).toBe(true);
    expect(isDefaultIgnored('lib\\chart.min.cjs')).toBe(true);
  });

  it('keeps source files, including names that only contain "min"', () => {
    expect(isDefaultIgnored('src/admin.js')).toBe(false);
    expect(isDefaultIgnored('src/minify.js')).toBe(false);
    expect(isDefaultIgnored('src/admin.min.ts.bak/index.ts')).toBe(false);
    expect(isDefaultIgnored('src/terminal.js')).toBe(false);
  });
});
