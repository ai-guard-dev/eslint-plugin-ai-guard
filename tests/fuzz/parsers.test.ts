/**
 * Property-based (fuzz) tests for the parsers that read text AI Guard does not
 * control: shell commands from agents, requirement lines and configuration
 * files. A failure prints the seed and the smallest failing input; pass that
 * seed to fc.assert to replay it, and add the input as a normal test.
 */
import { afterEach, describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { parseInstallCommands, parsePythonInstallCommands } from '../../cli/utils/deps/install-command';
import { isValidPackageName, parsePackageArg } from '../../cli/utils/deps/package-spec';
import { isValidPypiName, normalizePypiName, parsePythonRequirement } from '../../cli/utils/deps/pypi';
import { parseIni, parseToml } from '../../cli/utils/integrity/py-config-parse';
import { maskStrings } from '../../cli/utils/python/checks';
import { parseJsonc } from '../../src/utils/jsonc';

const RUNS = { numRuns: 500 };

/** Text built from the pieces a parser treats specially, so inputs get past its first check. */
const mixOf = (...pieces: string[]): fc.Arbitrary<string> =>
  fc.array(fc.oneof({ weight: 4, arbitrary: fc.constantFrom(...pieces) }, { weight: 1, arbitrary: fc.string({ maxLength: 6 }) }), { maxLength: 25 })
    .map((parts) => parts.join(''));

const shell = mixOf(
  'npm', 'pnpm', 'yarn', 'npx', 'pip', 'uv', 'uvx', 'poetry', ' install', ' add', ' run', ' -g', ' --registry=', ' -r', ' -e',
  ' lodash', ' @types/node@^20', ' requests==2.0', ' ', '&&', ';', '|', '"', "'", '`', '$(', ')', '\\', '\n', '#', 'sudo ', 'bash -c ', 'A=1 ',
);
const config = mixOf(
  '[', ']', '[[', ']]', '[tool.ruff]', '__proto__', 'constructor', 'prototype', '.', '=', ' = ', ':', '"', '"""', "'", "'''",
  '{', '}', ',', '#', ';', '\\', '\\u00', '\n', '\r\n', '  ', 'key', 'true', '1', '-', '//', '/*', '*/',
);

afterEach(() => {
  // No input may add properties to every object in the process.
  expect(Object.keys(Object.prototype)).toEqual([]);
  expect(({} as Record<string, unknown>).key).toBeUndefined();
});

describe('install command parsers', () => {
  it('never throw, and return only valid npm names', () => {
    fc.assert(fc.property(fc.oneof(shell, fc.string()), (command) => {
      for (const intent of parseInstallCommands(command)) {
        for (const p of intent.packages) expect(isValidPackageName(p.name)).toBe(true);
      }
    }), RUNS);
  });

  it('never throw, and return only valid, normalized PyPI names', () => {
    fc.assert(fc.property(fc.oneof(shell, fc.string()), (command) => {
      for (const intent of parsePythonInstallCommands(command)) {
        for (const p of intent.packages) {
          expect(isValidPypiName(p.name)).toBe(true);
          expect(normalizePypiName(p.name)).toBe(p.name);
        }
      }
    }), RUNS);
  });

  it('find a package wherever it stands in the install command', () => {
    const name = fc.stringMatching(/^[a-z][a-z0-9]{2,12}$/);
    fc.assert(fc.property(fc.array(name, { minLength: 1, maxLength: 5 }), fc.constantFrom('', 'cd app && ', 'CI=1 ', 'echo ok; '), (names, before) => {
      const found = parseInstallCommands(`${before}npm install ${names.join(' ')}`).flatMap((i) => i.packages.map((p) => p.name));
      expect(new Set(found)).toEqual(new Set(names));
    }), RUNS);
  });
});

describe('package arguments', () => {
  it('give a valid name or null', () => {
    fc.assert(fc.property(fc.oneof(fc.string(), mixOf('@', '/', 'a', 'npm:', '1.0.0', '^', '..', 'git+', ' ')), (arg) => {
      const parsed = parsePackageArg(arg);
      if (parsed) expect(isValidPackageName(parsed.name)).toBe(true);
    }), RUNS);
  });

  it('give a normalized PyPI name or null', () => {
    fc.assert(fc.property(fc.oneof(fc.string(), mixOf('a', 'B', '-', '_', '.', '[x]', '==', '>=', '1.0', ';', '@', ' ')), (arg) => {
      const parsed = parsePythonRequirement(arg);
      if (parsed) expect(normalizePypiName(parsed.name)).toBe(parsed.name);
    }), RUNS);
  });
});

describe('configuration parsers', () => {
  it('parseToml returns a table or throws an Error', () => {
    fc.assert(fc.property(fc.oneof(config, fc.string()), (text) => {
      try {
        expect(typeof parseToml(text)).toBe('object');
      } catch (error) {
        expect(error).toBeInstanceOf(Error);
        // A RangeError or TypeError would be a crash, not a reported syntax error.
        expect((error as Error).message).toMatch(/^TOML line \d+: /);
      }
    }), RUNS);
  });

  it('parseToml reads back the strings it is given', () => {
    const key = fc.stringMatching(/^[a-z][a-z0-9_-]{0,10}$/);
    const value = fc.string().filter((v) => !/[\u0000-\u001f\u007f]/.test(v));
    fc.assert(fc.property(key, value, (k, v) => {
      expect(Object.entries(parseToml(`${k} = ${JSON.stringify(v)}\n`))).toEqual([[k, v]]);
    }), RUNS);
  });

  it('parseIni returns sections or throws an Error', () => {
    fc.assert(fc.property(fc.oneof(config, fc.string()), (text) => {
      try {
        expect(parseIni(text)).toBeInstanceOf(Map);
      } catch (error) {
        expect((error as Error).constructor).not.toBe(TypeError);
        expect((error as Error).constructor).not.toBe(RangeError);
      }
    }), RUNS);
  });

  it('parseJsonc reads any JSON, with comments and trailing commas added', () => {
    fc.assert(fc.property(fc.jsonValue(), (value) => {
      const json = JSON.stringify(value, null, 2);
      const expected: unknown = JSON.parse(json);
      expect(parseJsonc(json)).toEqual(expected);
      expect(parseJsonc(`// "note"\n${json} /* , */\n`)).toEqual(expected);
      expect(parseJsonc(`[${json}, // last\n]`)).toEqual([expected]);
    }), RUNS);
  });
});

describe('Python string masking', () => {
  it('keeps the length, and changes nothing outside string literals', () => {
    const python = mixOf('"', "'", '"""', "'''", 'f"', 'r"', 'b"', '{', '}', '\\', '\\\n', '\n', '#', 'def f():', '    ', 'x = ', 'pass');
    fc.assert(fc.property(fc.oneof(python, fc.string()), (code) => {
      const masked = maskStrings(code);
      expect(masked).toHaveLength(code.length);
      expect(masked).not.toMatch(/["']/);
      for (let i = 0; i < code.length; i++) if (masked[i] !== '\u0001') expect(masked[i]).toBe(code[i]);
    }), RUNS);
  });
});
