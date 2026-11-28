/**
 * `npx <package>` runs the bin whose name matches the package name. Without a
 * bin called `eslint-plugin-ai-guard`, `npx eslint-plugin-ai-guard protect`
 * fails, and `npx ai-guard …` in a project without AI Guard installed resolves
 * the unrelated npm package named `ai-guard`.
 */
import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(__dirname, '..', '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as {
  name: string;
  bin: Record<string, string>;
};

describe('package bins', () => {
  it('has a bin named after the package, so `npx eslint-plugin-ai-guard <command>` works', () => {
    expect(pkg.bin[pkg.name]).toBe('dist/cli/index.js');
  });

  it('keeps the `ai-guard` bin pointing at the same CLI', () => {
    expect(pkg.bin['ai-guard']).toBe(pkg.bin[pkg.name]);
  });
});
