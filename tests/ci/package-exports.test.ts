/**
 * `import` and `require` each resolve to their own type declarations, so a
 * default ESM import is typed as the plugin object, not as a CommonJS module
 * namespace.
 */
import fs from 'fs';
import path from 'path';
import { describe, it, expect } from 'vitest';

const pkg = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8')) as {
  exports: Record<string, Record<string, Record<string, string>>>;
  files?: string[];
};

describe('package exports', () => {
  const root = pkg.exports['.'];

  it('ESM resolves to .d.mts, CommonJS to .d.ts', () => {
    expect(root.import).toEqual({ types: './dist/index.d.mts', default: './dist/index.mjs' });
    expect(root.require).toEqual({ types: './dist/index.d.ts', default: './dist/index.js' });
  });

  it('lists "types" first in each condition, as TypeScript requires', () => {
    expect(Object.keys(root.import)[0]).toBe('types');
    expect(Object.keys(root.require)[0]).toBe('types');
  });

  it('the ESM declarations have a default export (after a build)', () => {
    const dmts = path.join(process.cwd(), 'dist', 'index.d.mts');
    if (!fs.existsSync(dmts)) return;
    expect(fs.readFileSync(dmts, 'utf8')).toMatch(/export \{[^}]*\bdefault\b|export default /);
  });
});
