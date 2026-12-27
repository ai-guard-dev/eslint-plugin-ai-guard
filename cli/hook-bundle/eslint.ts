/**
 * Stands in for the `eslint` package inside dist/cli/hook-engine.js.
 *
 * Agents run the edit hook after every edit, in a new process each time.
 * Loading ESLint and the TypeScript parser from node_modules opens about 500
 * files, which was most of the hook's running time. The hook bundle carries
 * ESLint's `Linter` instead (the same engine, without the file globbing,
 * config-file lookup and core rules that AI Guard never uses).
 *
 * Only what the hook calls is implemented: explicit absolute files and text.
 */

import fs from 'fs';
import path from 'path';
// The build resolves this to the installed ESLint and bundles it.
import { Linter } from 'eslint/universal';
import { isDefaultIgnored } from '../utils/default-ignore.js';

export { Linter };

/** @typescript-eslint/utils subclasses these when it loads; nothing in the hook creates one. */
export class RuleTester {}
export class SourceCode {}

interface Options {
  cwd: string;
  overrideConfig: Linter.Config[];
}

interface LintResult {
  filePath: string;
  messages: Linter.LintMessage[];
  errorCount: number;
  warningCount: number;
}

const IGNORED = 'File ignored because of a matching ignore pattern.';

function toResult(filePath: string, messages: Linter.LintMessage[]): LintResult {
  return {
    filePath,
    messages,
    errorCount: messages.filter((m) => m.severity === 2).length,
    warningCount: messages.filter((m) => m.severity === 1).length,
  };
}

const ignored = (filePath: string): LintResult =>
  toResult(filePath, [{ ruleId: null, severity: 1, message: IGNORED, line: 0, column: 0 }]);

export class ESLint {
  private readonly linter: Linter;

  constructor(private readonly options: Options) {
    this.linter = new Linter({ configType: 'flat', cwd: options.cwd });
  }

  private lint(code: string, filePath: string): LintResult {
    const relative = path.relative(this.options.cwd, filePath);
    if (relative.startsWith('..') || path.isAbsolute(relative) || isDefaultIgnored(relative)) return ignored(filePath);
    const messages = this.linter.verify(code, this.options.overrideConfig, { filename: filePath, allowInlineConfig: false });
    // The Linter's way of saying that no `files` pattern covers this file.
    if (messages.some((m) => m.ruleId === null && !m.fatal && m.message.startsWith('No matching configuration'))) return ignored(filePath);
    return toResult(filePath, messages);
  }

  lintFiles(files: string[]): Promise<LintResult[]> {
    return Promise.resolve().then(() => files.map((file) => {
      if (!path.isAbsolute(file)) throw new Error(`The hook lints explicit files only, not patterns: ${file}`);
      return this.lint(fs.readFileSync(file, 'utf8'), file);
    }));
  }

  lintText(code: string, options: { filePath: string; warnIgnored?: boolean }): Promise<LintResult[]> {
    return Promise.resolve().then(() => {
      const result = this.lint(code, options.filePath);
      return options.warnIgnored === false && result.messages[0]?.message === IGNORED ? [] : [result];
    });
  }
}
