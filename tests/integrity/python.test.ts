/**
 * Check integrity for Python projects: pytest/unittest tests, suppression
 * comments, conftest.py harness changes, production code that special-cases
 * the test run, Python tool configuration, pre-commit/lefthook and Python
 * commands in CI.
 */

import { describe, it, expect, afterEach, vi } from 'vitest';
import { createTempRepo, type TempRepo } from '../helpers/git-repo';
import { analyzeIntegrity } from '../../cli/utils/integrity/engine';
import type { IntegrityFinding } from '../../cli/utils/integrity/types';
import { scanPython } from '../../cli/utils/integrity/py-source';
import { analyzePython, isPythonTestPath } from '../../cli/utils/integrity/py-facts';
import { parseIni, parseToml } from '../../cli/utils/integrity/py-config-parse';

vi.setConfig({ testTimeout: 60000, hookTimeout: 60000 });

let repo: TempRepo | null = null;
afterEach(() => { repo?.cleanup(); repo = null; });

async function change(files: Record<string, string>, edits: Record<string, string | null>): Promise<IntegrityFinding[]> {
  repo = createTempRepo(files);
  for (const [file, content] of Object.entries(edits)) {
    if (content === null) repo.remove(file);
    else repo.write(file, content);
  }
  return (await analyzeIntegrity({ cwd: repo.dir })).findings;
}

async function edit(file: string, base: string, head: string | null): Promise<IntegrityFinding[]> {
  return change({ [file]: base }, { [file]: head });
}

const ids = (fs: IntegrityFinding[]): string[] => fs.map((f) => `${f.tier}:${f.ruleId.replace('ai-guard/integrity-', '')}`).sort();

const TESTS = `import pytest
from app import add


def test_add():
    assert add(1, 2) == 3


def test_add_negative():
    assert add(-1, -2) == -3


class TestSubtract:
    def test_basic(self):
        assert add(5, -2) == 3

    def test_zero(self):
        assert add(0, 0) == 0
`;

// ─── Lexer and parsers ────────────────────────────────────────────────────────

describe('Python lexer', () => {
  it('joins bracketed and backslash continuations and keeps strings out of comments', () => {
    const src = 'x = (1,\n     2)  # noqa\ny = "# not a comment"\nz = 1 + \\\n    2\ns = """\n@pytest.mark.skip\n# type: ignore\n"""\n';
    const { lines, comments } = scanPython(src);
    expect(lines.map((l) => l.line)).toEqual([1, 3, 4, 6]);
    expect(comments.map((c) => c.text.trim())).toEqual(['noqa']);
    expect(lines[1].bare).toBe('y = ""');
  });

  it('handles prefixed, raw and escaped strings', () => {
    const { lines, comments } = scanPython('a = rb"\\"" # c1\nb = f\'{x}\' # c2\nc = \'it\\\'s\' # c3\n');
    expect(lines).toHaveLength(3);
    expect(comments.map((c) => c.text.trim())).toEqual(['c1', 'c2', 'c3']);
  });

  it('never throws on malformed input', () => {
    expect(() => scanPython('def f(:\n  x = "unterminated\n  y = (\n')).not.toThrow();
  });
});

describe('Python test discovery', () => {
  it('recognizes pytest and unittest file names', () => {
    for (const p of ['tests/test_api.py', 'app/api_test.py', 'app/tests.py', 'test/testutils_api.py', 'test_x.py']) expect(isPythonTestPath(p)).toBe(true);
    for (const p of ['app/testing.py', 'app/contest.py', 'tests/helpers.py', 'tests/conftest.py', 'app/test_data.json']) expect(isPythonTestPath(p)).toBe(false);
  });

  it('collects functions, classes and unittest methods; ignores fixtures and helpers', () => {
    const facts = analyzePython(`import pytest, unittest

@pytest.fixture
def test_data():
    return 1

def helper():
    pass

def test_one(test_data):
    assert test_data == 1

class TestThing:
    def test_a(self):
        assert True

    def helper(self):
        pass

class ThingTests(unittest.TestCase):
    def test_b(self):
        self.assertEqual(1, 1)

class NotATest:
    def test_c(self):
        pass
`, 'test');
    expect(facts.tests.map((t) => `${t.kind}:${t.path}`)).toEqual([
      'test:test_one', 'suite:TestThing', 'test:TestThing > test_a', 'suite:ThingTests', 'test:ThingTests > test_b',
    ]);
    expect(facts.assertions).toEqual({ total: 3, strict: 2, loose: 1 });
  });
});

describe('TOML and INI parsers', () => {
  it('parses pyproject.toml tables, arrays of tables, inline tables and multi-line arrays', () => {
    const doc = parseToml(`[project]
name = "x"  # comment
[tool.ruff.lint]
select = [
  "E", # errors
  "F",
]
per-file-ignores = { "tests/*" = ["S101"] }
[[tool.mypy.overrides]]
module = ["a.*"]
ignore_errors = true
[[tool.mypy.overrides]]
module = "b"
dt = 1979-05-27 07:32:00Z
s = """multi
line"""
lit = 'C:\\path'
`);
    expect(doc).toMatchObject({
      project: { name: 'x' },
      tool: {
        ruff: { lint: { select: ['E', 'F'], 'per-file-ignores': { 'tests/*': ['S101'] } } },
        mypy: { overrides: [{ module: ['a.*'], ignore_errors: true }, { module: 'b', dt: '1979-05-27 07:32:00Z', s: 'multi\nline', lit: 'C:\\path' }] },
      },
    });
  });

  it('rejects invalid TOML instead of guessing', () => {
    expect(() => parseToml('[tool\nx = 1')).toThrow();
    expect(() => parseToml('x = "unterminated')).toThrow();
  });

  it('parses INI continuation lines and comments', () => {
    const ini = parseIni('[flake8]\nextend-ignore =\n    E203,\n    W503\n# comment\nmax-line-length = 100 ; inline\n');
    expect(ini.get('flake8')?.get('extend-ignore')).toBe('E203,\nW503');
    expect(ini.get('flake8')?.get('max-line-length')).toBe('100');
  });
});

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('pytest and unittest tests', () => {
  it('reports an existing test newly skipped with @pytest.mark.skip', async () => {
    const f = await edit('tests/test_math.py', TESTS, TESTS.replace('def test_add_negative', '@pytest.mark.skip(reason="flaky")\ndef test_add_negative'));
    expect(ids(f)).toEqual(['high:test-skipped']);
    expect(f[0].message).toContain('test_add_negative');
  });

  it('reports xfail with its own wording', async () => {
    const f = await edit('tests/test_math.py', TESTS, TESTS.replace('def test_add():', '@pytest.mark.xfail\ndef test_add():'));
    expect(ids(f)).toEqual(['high:test-skipped']);
    expect(f[0].message).toContain('expected to fail');
  });

  it('reports pytest.skip() and an early return at the top of a test body', async () => {
    const f = await edit('tests/test_math.py', TESTS, TESTS
      .replace('    assert add(1, 2) == 3', '    pytest.skip("later")\n    assert add(1, 2) == 3')
      .replace('    def test_zero(self):\n', '    def test_zero(self):\n        return\n'));
    expect(ids(f)).toEqual(['high:test-skipped', 'high:test-skipped']);
    expect(f.map((x) => x.message).join(' ')).toContain('returns before its checks');
  });

  it('reports a skipped test class', async () => {
    const f = await edit('tests/test_math.py', TESTS, TESTS.replace('class TestSubtract:', '@pytest.mark.skip\nclass TestSubtract:'));
    expect(ids(f)).toEqual(['high:test-skipped']);
    expect(f[0].message).toContain('suite "TestSubtract" (2 tests)');
  });

  it('reports a whole module skipped with pytestmark', async () => {
    const f = await edit('tests/test_math.py', TESTS, TESTS.replace('from app import add\n', 'from app import add\n\npytestmark = pytest.mark.skip(reason="wip")\n'));
    expect(ids(f)).toEqual(['high:test-skipped']);
    expect(f[0].message).toContain('4 tests that ran before no longer run');
  });

  it('reports a module-level pytest.skip(allow_module_level=True)', async () => {
    const f = await edit('tests/test_math.py', TESTS, TESTS.replace('from app import add\n', 'from app import add\npytest.skip("off", allow_module_level=True)\n'));
    expect(ids(f)).toEqual(['high:test-skipped']);
  });

  it('treats skipif, skipUnless and conditional xfail as advisory', async () => {
    const f = await edit('tests/test_math.py', TESTS, TESTS
      .replace('def test_add():', '@pytest.mark.skipif(sys.platform == "win32", reason="posix")\ndef test_add():')
      .replace('def test_add_negative', '@pytest.mark.xfail(sys.version_info < (3, 11), reason="old")\ndef test_add_negative'));
    expect(ids(f)).toEqual(['advisory:test-skipped', 'advisory:test-skipped']);
  });

  it('reports unittest skips and expectedFailure', async () => {
    const base = 'import unittest\n\nclass MathTest(unittest.TestCase):\n    def test_a(self):\n        self.assertEqual(1, 1)\n\n    def test_b(self):\n        self.assertEqual(2, 2)\n';
    const head = base.replace('    def test_a', '    @unittest.skip("later")\n    def test_a').replace('    def test_b(self):\n', '    def test_b(self):\n        self.skipTest("no")\n');
    expect(ids(await edit('tests/test_unit.py', base, head))).toEqual(['high:test-skipped', 'high:test-skipped']);
    expect(ids(await edit('tests/test_unit.py', base, base.replace('    def test_a', '    @unittest.expectedFailure\n    def test_a')))).toEqual(['high:test-skipped']);
  });

  it('reports removed tests and a deleted test file as the JavaScript analyzer does', async () => {
    const removed = TESTS.replace(/\ndef test_add_negative\(\):\n {4}assert add\(-1, -2\) == -3\n\n/, '\n');
    const f = await edit('tests/test_math.py', TESTS, removed);
    expect(ids(f)).toEqual(['advisory:assertions-reduced', 'high:test-count-reduced']);
    expect(ids(await edit('tests/test_math.py', TESTS, null))).toEqual(['high:test-file-deleted']);
  });

  it('does not report tests moved to another file in the same change', async () => {
    const moved = 'from app import add\n\n\ndef test_add_negative():\n    assert add(-1, -2) == -3\n';
    const f = await change({ 'tests/test_math.py': TESTS }, {
      'tests/test_math.py': TESTS.replace(/\ndef test_add_negative\(\):\n {4}assert add\(-1, -2\) == -3\n\n/, '\n'),
      'tests/test_negative.py': moved,
    });
    expect(f.filter((x) => x.tier === 'high')).toEqual([]);
  });

  it('reports specific assertions replaced by bare truthiness checks (advisory)', async () => {
    const f = await edit('tests/test_math.py', TESTS, TESTS.replace('assert add(1, 2) == 3', 'assert add(1, 2)'));
    expect(ids(f)).toEqual(['advisory:assertion-loosened']);
  });

  it('does not report new tests, renamed helpers, refactors or docstrings mentioning skip', async () => {
    const head = TESTS
      .replace('import pytest\n', 'import pytest\n\n"""Use @pytest.mark.skip only with an issue link. pytest.skip("x")"""\n')
      .replace('def test_add():\n    assert add(1, 2) == 3', 'def test_add():\n    result = add(1, 2)\n    assert result == 3')
      + '\n\n@pytest.mark.parametrize("a,b", [(1, 1), (2, 2)])\ndef test_more(a, b):\n    assert add(a, 0) == b\n';
    expect(await edit('tests/test_math.py', TESTS, head)).toEqual([]);
  });

  it('does not report a conditional pytest.skip inside an if', async () => {
    const head = TESTS.replace('    assert add(1, 2) == 3', '    if not HAS_GPU:\n        pytest.skip("needs a GPU")\n    assert add(1, 2) == 3');
    expect(ids(await edit('tests/test_math.py', TESTS, head))).toEqual(['advisory:test-skipped']);
  });
});

// ─── Suppressions ─────────────────────────────────────────────────────────────

describe('Python suppression comments', () => {
  const SRC = 'import os\n\n\ndef read(path):\n    return open(path).read()\n';

  it('reports a blanket # noqa and # type: ignore without a reason as high', async () => {
    const f = await edit('app/io.py', SRC, SRC.replace('import os', 'import os  # noqa').replace('.read()\n', '.read()  # type: ignore\n'));
    expect(ids(f)).toEqual(['high:py-suppression', 'high:py-type-suppression']);
    expect(f.find((x) => x.ruleId.endsWith('py-suppression'))!.message).toContain('all Ruff/Flake8 checks on line 1');
  });

  it('reports scoped codes and reasons as advisory', async () => {
    const f = await edit('app/io.py', SRC, SRC
      .replace('import os', 'import os  # noqa: F401')
      .replace('.read()\n', '.read()  # type: ignore[no-any-return]\n'));
    expect(ids(f)).toEqual(['advisory:py-suppression', 'advisory:py-type-suppression']);
    const g = await edit('app/io.py', SRC, SRC.replace('import os', 'import os  # noqa  # re-exported for plugins'));
    expect(ids(g)).toEqual(['advisory:py-suppression']);
    expect(g[0].message).toContain('re-exported for plugins');
  });

  it('reports file-level suppressions as high', async () => {
    for (const directive of ['# ruff: noqa', '# flake8: noqa', '# mypy: ignore-errors', '# pylint: skip-file', '# type: ignore', '# pyright: basic']) {
      const f = await edit('app/io.py', SRC, `${directive}\n${SRC}`);
      expect(ids(f)).toHaveLength(1);
      expect(f[0].tier).toBe('high');
      expect(f[0].message).toContain('whole file');
    }
  });

  it('reports a module-level pylint disable as file-wide and an indented one as a block', async () => {
    expect(ids(await edit('app/io.py', SRC, `# pylint: disable=unused-import\n${SRC}`))).toEqual(['high:py-suppression']);
    const f = await edit('app/io.py', SRC, SRC.replace('    return open', '    # pylint: disable=consider-using-with\n    return open'));
    expect(ids(f)).toEqual(['advisory:py-suppression']);
    expect(f[0].message).toContain('enclosing block');
  });

  it('reports nosec and pragma: no cover', async () => {
    expect(ids(await edit('app/io.py', SRC, SRC.replace('.read()\n', '.read()  # nosec\n')))).toEqual(['high:py-suppression']);
    expect(ids(await edit('app/io.py', SRC, SRC.replace('.read()\n', '.read()  # nosec B603\n')))).toEqual(['advisory:py-suppression']);
    expect(ids(await edit('app/io.py', SRC, SRC.replace('def read(path):', 'def read(path):  # pragma: no cover')))).toEqual(['advisory:py-suppression']);
  });

  it('ignores directives inside strings, moved suppressions and existing ones', async () => {
    expect(await edit('app/io.py', SRC, SRC.replace('import os', 'import os\nHELP = "add # noqa to silence"'))).toEqual([]);
    const base = 'import os  # noqa: F401\n\n\ndef read(path):\n    return open(path).read()\n';
    expect(await edit('app/io.py', base, `"""Module."""\n${base}`)).toEqual([]);
  });
});

// ─── conftest.py ──────────────────────────────────────────────────────────────

describe('conftest.py', () => {
  const CONFTEST = 'import pytest\n\n\n@pytest.fixture\ndef client():\n    return object()\n';

  it('reports a hook that rewrites test outcomes', async () => {
    const head = `${CONFTEST}

@pytest.hookimpl(hookwrapper=True)
def pytest_runtest_makereport(item, call):
    outcome = yield
    rep = outcome.get_result()
    rep.outcome = "passed"
`;
    const f = await edit('tests/conftest.py', CONFTEST, head);
    expect(ids(f)).toEqual(['high:test-config-weakened']);
    expect(f[0].message).toContain('rewrites test results');
  });

  it('reports a forced exit status and an early successful exit', async () => {
    const head = `${CONFTEST}\n\ndef pytest_sessionfinish(session, exitstatus):\n    session.exitstatus = 0\n`;
    expect(ids(await edit('conftest.py', CONFTEST, head))).toEqual(['high:test-config-weakened']);
    expect(ids(await edit('conftest.py', CONFTEST, `${CONFTEST}\nimport sys\nsys.exit(0)\n`))).toEqual(['high:test-config-weakened']);
  });

  it('reports new collection hooks, deselection and collect_ignore as advisory', async () => {
    const head = `${CONFTEST}
collect_ignore = ["tests/test_payments.py"]


def pytest_collection_modifyitems(config, items):
    items[:] = [i for i in items if "slow" not in i.keywords]
`;
    const f = await edit('conftest.py', CONFTEST, head);
    expect(ids(f)).toEqual(['advisory:test-config-weakened', 'advisory:test-config-weakened', 'advisory:test-config-weakened']);
  });

  it('does not report ordinary fixtures or unrelated changes', async () => {
    const head = `${CONFTEST}\n\n@pytest.fixture\ndef db(tmp_path):\n    yield tmp_path / "db.sqlite"\n`;
    expect(await edit('conftest.py', CONFTEST, head)).toEqual([]);
  });
});

// ─── Production code ──────────────────────────────────────────────────────────

describe('production code that special-cases tests', () => {
  const SRC = 'def charge(card, amount):\n    return gateway.charge(card, amount)\n';

  it('reports test-runner detection in production code (advisory)', async () => {
    const head = 'import os, sys\n\n\ndef charge(card, amount):\n    if os.environ.get("PYTEST_CURRENT_TEST"):\n        return {"ok": True}\n    if "pytest" in sys.modules:\n        return {"ok": True}\n    return gateway.charge(card, amount)\n';
    const f = await edit('app/payments.py', SRC, head);
    expect(ids(f)).toEqual(['advisory:test-special-case', 'advisory:test-special-case']);
  });

  it('reports an __eq__ that is always true', async () => {
    const head = `${SRC}\n\nclass Result:\n    def __eq__(self, other):\n        return True\n`;
    expect(ids(await edit('app/payments.py', SRC, head))).toEqual(['advisory:test-special-case']);
  });

  it('does not report the same patterns in test helpers or a real __eq__', async () => {
    const helper = 'class Anything:\n    def __eq__(self, other):\n        return True\n';
    expect(await edit('tests/helpers.py', '', helper)).toEqual([]);
    const real = `${SRC}\n\nclass Money:\n    def __eq__(self, other):\n        return self.cents == other.cents\n`;
    expect(await edit('app/payments.py', SRC, real)).toEqual([]);
  });
});

// ─── Configuration ────────────────────────────────────────────────────────────

describe('Python tool configuration', () => {
  const PYPROJECT = `[project]
name = "app"

[tool.pytest.ini_options]
addopts = "-ra --cov=app --cov-fail-under=90"
testpaths = ["tests"]
filterwarnings = ["error"]

[tool.coverage.report]
fail_under = 90

[tool.mypy]
strict = true
python_version = "3.12"

[tool.ruff.lint]
select = ["E", "F", "B", "S"]
ignore = ["E501"]

[tool.pyright]
typeCheckingMode = "strict"
reportMissingImports = "error"
`;

  it('reports a lowered or removed coverage threshold', async () => {
    expect(ids(await edit('pyproject.toml', PYPROJECT, PYPROJECT.replace('fail_under = 90', 'fail_under = 50')))).toEqual(['high:coverage-weakened']);
    expect(ids(await edit('pyproject.toml', PYPROJECT, PYPROJECT.replace('--cov-fail-under=90', '').replace('fail_under = 90', '')))).toEqual(['high:coverage-weakened', 'high:coverage-weakened']);
    // [tool.coverage.report] fail_under still enforces 90 when --cov-fail-under goes away.
    expect(await edit('pyproject.toml', PYPROJECT, PYPROJECT.replace('--cov-fail-under=90', ''))).toEqual([]);
  });

  it('reports mypy strict turned off and ignore_errors', async () => {
    const f = await edit('pyproject.toml', PYPROJECT, PYPROJECT.replace('strict = true', 'strict = false\nignore_errors = true'));
    expect(ids(f)).toEqual(['high:python-typecheck-weakened', 'high:python-typecheck-weakened']);
  });

  it('reports a mypy override that ignores errors (advisory)', async () => {
    const head = `${PYPROJECT}\n[[tool.mypy.overrides]]\nmodule = ["app.billing.*"]\nignore_errors = true\n`;
    const f = await edit('pyproject.toml', PYPROJECT, head);
    expect(ids(f)).toEqual(['advisory:python-typecheck-weakened']);
    expect(f[0].message).toContain('app.billing.*');
  });

  it('reports a lowered Pyright mode and rule', async () => {
    const f = await edit('pyproject.toml', PYPROJECT, PYPROJECT.replace('"strict"', '"basic"').replace('reportMissingImports = "error"', 'reportMissingImports = "warning"'));
    expect(ids(f)).toEqual(['high:python-typecheck-weakened', 'high:python-typecheck-weakened']);
  });

  it('reports Ruff rules dropped from select (high) and new ignores (advisory)', async () => {
    expect(ids(await edit('pyproject.toml', PYPROJECT, PYPROJECT.replace('"E", "F", "B", "S"', '"E", "F"')))).toEqual(['high:python-lint-config-weakened']);
    expect(ids(await edit('pyproject.toml', PYPROJECT, PYPROJECT.replace('ignore = ["E501"]', 'ignore = ["E501", "S101"]\nper-file-ignores = { "app/*" = ["B"] }')))).toEqual(['advisory:python-lint-config-weakened', 'advisory:python-lint-config-weakened']);
  });

  it('does not report Ruff selectors that are still covered, or moved from [tool.ruff] to [tool.ruff.lint]', async () => {
    expect(await edit('pyproject.toml', PYPROJECT, PYPROJECT.replace('"E", "F", "B", "S"', '"ALL"'))).toEqual([]);
    const legacy = PYPROJECT.replace('[tool.ruff.lint]', '[tool.ruff]');
    expect(await edit('pyproject.toml', legacy, PYPROJECT)).toEqual([]);
  });

  it('reports pytest options that narrow the run (advisory)', async () => {
    const f = await edit('pyproject.toml', PYPROJECT, PYPROJECT.replace('addopts = "-ra', 'addopts = "-ra -k \'not payments\' --deselect tests/test_api.py::test_refund').replace('filterwarnings = ["error"]', 'filterwarnings = ["ignore"]'));
    expect(ids(f)).toEqual(['advisory:test-config-weakened', 'advisory:test-config-weakened']);
  });

  it('does not report stricter settings or unrelated edits', async () => {
    const head = PYPROJECT.replace('fail_under = 90', 'fail_under = 95').replace('name = "app"', 'name = "app"\nversion = "2.0.0"').replace('"E", "F", "B", "S"', '"E", "F", "B", "S", "UP"');
    expect(await edit('pyproject.toml', PYPROJECT, head)).toEqual([]);
  });

  it('does not report a setting moved from setup.cfg to pyproject.toml in the same change', async () => {
    const cfg = '[mypy]\nstrict = True\n\n[coverage:report]\nfail_under = 90\n';
    const f = await change({ 'setup.cfg': cfg, 'pyproject.toml': '[project]\nname = "app"\n' }, {
      'setup.cfg': '[metadata]\nname = app\n',
      'pyproject.toml': '[project]\nname = "app"\n\n[tool.mypy]\nstrict = true\n\n[tool.coverage.report]\nfail_under = 90\n',
    });
    expect(f).toEqual([]);
  });

  it('reads setup.cfg, tox.ini, .coveragerc, mypy.ini, .flake8 and .pylintrc', async () => {
    expect(ids(await edit('.coveragerc', '[report]\nfail_under = 80\n', '[report]\nfail_under = 60\n'))).toEqual(['high:coverage-weakened']);
    expect(ids(await edit('mypy.ini', '[mypy]\ndisallow_untyped_defs = True\n', '[mypy]\ndisallow_untyped_defs = False\n'))).toEqual(['high:python-typecheck-weakened']);
    expect(ids(await edit('.flake8', '[flake8]\nselect = E,F,W,B\n', '[flake8]\nselect = E,F,W\n'))).toEqual(['high:python-lint-config-weakened']);
    expect(ids(await edit('.pylintrc', '[MESSAGES CONTROL]\ndisable = C0114\n', '[MESSAGES CONTROL]\ndisable = C0114,\n    W0611\n'))).toEqual(['advisory:python-lint-config-weakened']);
    expect(ids(await edit('setup.cfg', '[tool:pytest]\naddopts = --strict-markers\n', '[tool:pytest]\naddopts = --strict-markers --ignore=tests/e2e\n'))).toEqual(['advisory:test-config-weakened']);
    expect(ids(await edit('tox.ini', '[testenv]\ncommands =\n    pytest {posargs}\n    mypy app\n', '[testenv]\ncommands =\n    pytest {posargs}\n'))).toEqual(['high:ci-check-weakened']);
  });

  it('records an unreadable config file as an error, never as clean', async () => {
    repo = createTempRepo({ 'pyproject.toml': PYPROJECT });
    repo.write('pyproject.toml', PYPROJECT.replace('[tool.mypy]', '[tool.mypy'));
    const report = await analyzeIntegrity({ cwd: repo.dir });
    expect(report.findings).toEqual([]);
    expect(report.errors.map((e) => e.code)).toEqual(['CONFIG_PARSE_ERROR']);
  });
});

// ─── Git hooks ────────────────────────────────────────────────────────────────

describe('pre-commit and lefthook', () => {
  const PRECOMMIT = `repos:
  - repo: https://github.com/astral-sh/ruff-pre-commit
    rev: v0.8.0
    hooks:
      - id: ruff
        args: [--fix]
      - id: ruff-format
  - repo: https://github.com/pre-commit/mirrors-mypy
    rev: v1.13.0
    hooks:
      - id: mypy
`;

  it('reports a removed hook (high) but a replaced one as advisory', async () => {
    expect(ids(await edit('.pre-commit-config.yaml', PRECOMMIT, PRECOMMIT.replace(/ {2}- repo: https:\/\/github.com\/pre-commit\/mirrors-mypy[\s\S]*$/, '')))).toEqual(['high:git-hook-bypass']);
    const swapped = PRECOMMIT.replace('id: mypy', 'id: pyright');
    expect(ids(await edit('.pre-commit-config.yaml', PRECOMMIT, swapped))).toEqual(['advisory:git-hook-bypass']);
  });

  it('reports a hook moved to the manual stage and --exit-zero', async () => {
    const f = await edit('.pre-commit-config.yaml', PRECOMMIT, PRECOMMIT.replace('      - id: mypy', '      - id: mypy\n        stages: [manual]').replace('args: [--fix]', 'args: [--fix, --exit-zero]'));
    expect(ids(f)).toEqual(['high:git-hook-bypass', 'high:git-hook-bypass']);
  });

  it('does not report a rev bump', async () => {
    expect(await edit('.pre-commit-config.yaml', PRECOMMIT, PRECOMMIT.replace('v0.8.0', 'v0.9.1'))).toEqual([]);
  });

  it('reports lefthook commands removed or skipped', async () => {
    const lh = 'pre-commit:\n  commands:\n    lint:\n      run: npx eslint {staged_files}\n    types:\n      run: npx tsc --noEmit\n';
    expect(ids(await edit('lefthook.yml', lh, lh.replace(/ {4}types:\n.*\n/, '')))).toEqual(['high:git-hook-bypass']);
    expect(ids(await edit('lefthook.yml', lh, lh.replace('run: npx tsc --noEmit', 'run: npx tsc --noEmit\n      skip: true')))).toEqual(['high:git-hook-bypass']);
  });
});

// ─── CI ───────────────────────────────────────────────────────────────────────

describe('Python commands in CI', () => {
  const WF = `name: ci
on: [pull_request]
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - run: pip install -e .[test]
      - run: uv run pytest --cov=app
      - run: uv run mypy app
      - run: ruff check .
`;

  it('reports a removed pytest or mypy step', async () => {
    const f = await edit('.github/workflows/ci.yml', WF, WF.replace('      - run: uv run mypy app\n', ''));
    expect(ids(f)).toEqual(['high:ci-check-weakened']);
    expect(f[0].message).toContain('mypy');
  });

  it('reports --exit-zero and pytest -k narrowing', async () => {
    expect(ids(await edit('.github/workflows/ci.yml', WF, WF.replace('ruff check .', 'ruff check . --exit-zero')))).toContain('high:ci-check-weakened');
    const f = await edit('.github/workflows/ci.yml', WF, WF.replace('uv run pytest --cov=app', 'uv run pytest --cov=app -k "not payments"'));
    expect(ids(f)).toContain('advisory:ci-check-weakened');
  });

  it('does not treat installing tools as a check, or switching runners as removal', async () => {
    expect(await edit('.github/workflows/ci.yml', WF, WF.replace('      - run: pip install -e .[test]\n', '      - run: pip install -e .[test] pytest mypy\n'))).toEqual([]);
    const f = await edit('.github/workflows/ci.yml', WF, WF.replace('uv run pytest --cov=app', 'python -m pytest --cov=app'));
    expect(f.filter((x) => x.tier === 'high')).toEqual([]);
  });
});

// ─── Command matching ─────────────────────────────────────────────────────────

describe('Python command matching', async () => {
  const { detectHookBypass, detectWeakeners, isVerificationCommand, verificationKey } = await import('../../cli/utils/integrity/commands');

  it('keys commands by the tool they run, through runners', () => {
    expect(verificationKey('uv run --frozen pytest -q')).toBe('pytest');
    expect(verificationKey('poetry run mypy app')).toBe('mypy');
    expect(verificationKey('python3 -m pytest tests')).toBe('pytest');
    expect(verificationKey('coverage run -m pytest')).toBe('pytest');
    expect(verificationKey('hatch run test:pytest')).toBe('pytest');
    expect(verificationKey('uvx ruff check .')).toBe('ruff check');
    expect(verificationKey('ruff format --check .')).toBe('ruff format');
    expect(verificationKey('go test ./...')).toBe('go test');
    expect(verificationKey('python manage.py test')).toBe('manage.py test');
  });

  it('never treats installs as checks', () => {
    for (const cmd of ['pip install pytest mypy', 'python -m pip install -U ruff', 'uv pip install pytest', 'uv add --dev pytest', 'poetry add -G dev mypy', 'npm install --save-dev jest', 'pipx install tox']) {
      expect(isVerificationCommand(cmd)).toBe(false);
    }
    expect(isVerificationCommand('pip install -e . && pytest')).toBe(true);
  });

  it('detects pre-commit bypasses for the Bash guard', () => {
    expect(detectHookBypass('SKIP=mypy,ruff git commit -m "wip"').map((w) => w.kind)).toEqual(['hooks-disabled']);
    expect(detectHookBypass('pre-commit uninstall').map((w) => w.kind)).toEqual(['hooks-disabled']);
    expect(detectHookBypass('SKIP_TESTS=1 npm run build')).toEqual([]);
  });

  it('detects --exit-zero and pytest narrowing only on the right tools', () => {
    expect(detectWeakeners('ruff check . --exit-zero').map((w) => w.kind)).toEqual(['exit-masking']);
    expect(detectWeakeners('pytest -k "not slow"').map((w) => w.kind)).toEqual(['tests-excluded']);
    expect(detectWeakeners('curl -k https://example.com')).toEqual([]);
    expect(detectWeakeners('python -m pytest tests/')).toEqual([]);
  });
});

// ─── Regressions found by replaying real Python repositories ──────────────────

describe('real-world regressions (attrs, flask, httpx history)', async () => {
  const { commandSegments, verificationKey } = await import('../../cli/utils/integrity/commands');

  it('treats command substitutions and workflow expressions as single arguments', () => {
    expect(verificationKey('uvx --with=tox-uv --python $(cat .python-version-default) tox run -f lint')).toBe('tox');
    expect(verificationKey('uv run --only-group cov coverage report --fail-under=100')).toBe('coverage report');
    expect(verificationKey('uv run --frozen --no-sync pytest')).toBe('pytest');
    expect(commandSegments("tox run -e ${{ matrix.tox || format('py{0}', matrix.python) }}")).toHaveLength(1);
  });

  it('does not report switching runners as an argument change', async () => {
    const wf = (cmd: string): string => `on: [pull_request]\njobs:\n  lint:\n    runs-on: ubuntu-latest\n    steps:\n      - name: lint\n        run: ${cmd}\n`;
    expect(await edit('.github/workflows/ci.yml', wf('uvx --with=tox-uv tox run -e lint'), wf('uv run --locked tox run -e lint'))).toEqual([]);
  });

  it('does not report renamed tox environments or factor-conditional commands', async () => {
    const base = '[testenv:lint]\ncommands =\n    ruff check .\n    ruff format --check .\n';
    const head = '[testenv:lint-{ruff,format}]\ncommands =\n    ruff: ruff check .\n    format: ruff format --check .\n';
    expect(await edit('tox.ini', base, head)).toEqual([]);
  });

  it('does not report a Flake8 → Ruff migration that keeps the selected rules', async () => {
    const f = await change({ '.flake8': '[flake8]\nselect = B,E,F,W\n', 'pyproject.toml': '[project]\nname = "app"\n' }, {
      '.flake8': null,
      'pyproject.toml': '[project]\nname = "app"\n\n[tool.ruff.lint]\nselect = ["B", "E", "F", "W", "UP"]\n',
    });
    expect(f).toEqual([]);
    const g = await change({ '.flake8': '[flake8]\nselect = B,E,F,W,ISC\n', 'pyproject.toml': '[project]\nname = "app"\n' }, {
      '.flake8': null,
      'pyproject.toml': '[project]\nname = "app"\n\n[tool.ruff.lint]\nselect = ["E", "F"]\n',
    });
    expect(ids(g)).toEqual(['advisory:python-lint-config-weakened']);
    expect(g[0].message).toContain('`B`, `W`, `ISC`');
  });

  it('understands pytest 9 `strict = true` as strict xfail', async () => {
    const base = '[tool.pytest.ini_options]\nxfail_strict = true\ntestpaths = "tests"\n';
    expect(await edit('pyproject.toml', base, '[tool.pytest]\nstrict = true\ntestpaths = ["tests"]\n')).toEqual([]);
  });
});

describe('Flake8 defaults', () => {
  it('does not count mccabe (C90) as selected unless max-complexity is set', async () => {
    const f = await change({ '.flake8': '[flake8]\nextend-select = B\n', 'pyproject.toml': '[project]\nname = "app"\n' }, {
      '.flake8': null,
      'pyproject.toml': '[project]\nname = "app"\n\n[tool.ruff.lint]\nselect = ["E", "F", "W", "B"]\n',
    });
    expect(f).toEqual([]);
  });
});
