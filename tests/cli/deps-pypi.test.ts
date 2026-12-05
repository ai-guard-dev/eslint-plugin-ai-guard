/**
 * PyPI checks: requirement and install-command parsing, the release-feed
 * client, the assessment, index detection, and the install hook, MCP tool and
 * verify-deps wiring (fake PyPI over fetch).
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.setConfig({ testTimeout: 60000, hookTimeout: 60000 });
import { parseInstallCommands, parsePythonInstallCommands } from '../../cli/utils/deps/install-command';
import {
  assessPypiPackage, assessPypiPackages, isExactPythonVersion, normalizePypiName, parsePythonRequirement, parsePythonToolArg,
  parseReleaseFeed, PypiClient, readPypiIndexConfig, type PypiIndexConfig,
} from '../../cli/utils/deps/pypi';
import { isPythonManifest, readPythonManifest } from '../../cli/utils/deps/python-dependencies';
import { guardInstallCommand } from '../../cli/utils/deps/install-guard';
import { verifyDeps } from '../../cli/utils/deps/verify-deps';
import { checkPackageTool } from '../../src/mcp/tools/check-package';
import { createTempRepo, type TempRepo } from '../helpers/git-repo';

const NOW = Date.parse('2026-12-05T12:00:00Z');
const hoursAgo = (h: number): string => new Date(NOW - h * 3_600_000).toISOString();
const daysAgo = (d: number): string => hoursAgo(d * 24);

interface FakeProject {
  /** [version, published] newest first or any order. */
  releases: Array<[string, string]>;
  /** Versions that exist but are older than the feed shows. */
  older?: Array<[string, string]>;
  yanked?: Record<string, string>;
}

function feed(project: FakeProject): string {
  const items = project.releases.slice(0, 40).map(([v, when]) => `<item><title>${v}</title><link>https://pypi.org/project/x/${v}/</link><pubDate>${new Date(when).toUTCString()}</pubDate></item>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>PyPI recent updates</title>${items}</channel></rss>`;
}

function fakePypi(projects: Record<string, FakeProject>): { fetchImpl: typeof fetch; requests: string[] } {
  const requests: string[] = [];
  const fetchImpl = (async (input: string | URL) => {
    const url = String(input);
    requests.push(url);
    const rss = /\/rss\/project\/([^/]+)\/releases\.xml$/.exec(url);
    if (rss) {
      const p = projects[decodeURIComponent(rss[1])];
      return p ? new Response(feed(p), { status: 200 }) : new Response('Not Found', { status: 404 });
    }
    const json = /\/pypi\/([^/]+)\/([^/]+)\/json$/.exec(url);
    if (json) {
      const p = projects[decodeURIComponent(json[1])];
      const version = decodeURIComponent(json[2]);
      const found = p && [...p.releases, ...(p.older ?? [])].find(([v]) => v === version);
      if (!p || !found) return new Response('{"message": "Not Found"}', { status: 404 });
      const reason = p.yanked?.[version];
      return new Response(JSON.stringify({ info: { yanked: reason !== undefined, yanked_reason: reason || null }, urls: [{ upload_time_iso_8601: found[1] }] }), { status: 200 });
    }
    return new Response('nope', { status: 404 });
  }) as typeof fetch;
  return { fetchImpl, requests };
}

const many = (n: number, newest: number): Array<[string, string]> => Array.from({ length: n }, (_, i) => [`1.${n - i}.0`, daysAgo(newest + i * 10)]);

const PROJECTS: Record<string, FakeProject> = {
  requests: { releases: [['2.32.3', daysAgo(100)], ['2.32.2', daysAgo(120)], ['2.31.0', daysAgo(400)]], older: [['2.20.0', daysAgo(2000)]], yanked: { '2.32.2': 'Broken on Python 3.8' } },
  django: { releases: [['6.0.1', hoursAgo(3)], ['6.0', daysAgo(20)], ['6.0rc1', daysAgo(30)], ['5.2.9', daysAgo(40)]] },
  flask: { releases: [['4.0.0', hoursAgo(2)], ['3.1.2', daysAgo(90)]], yanked: { '4.0.0': 'accidental release' } },
  reqeusts: { releases: [['0.0.1', daysAgo(3)]] },
  'requests-py': { releases: [['1.0.0', daysAgo(200)], ['0.9.0', daysAgo(220)]] },
  'brand-new-lib': { releases: [['0.1.0', daysAgo(5)]] },
  jwt: { releases: [['1.3.1', daysAgo(900)], ['1.0.0', daysAgo(1500)]] },
  'old-lib': { releases: many(40, 60) },
  sklearn: { releases: [['0.0.post12', daysAgo(400)]] },
};

const PUBLIC: PypiIndexConfig = { customIndex: null, excludeNewer: false, localNames: new Set() };

function client(projects = PROJECTS): { client: PypiClient; requests: string[] } {
  const fake = fakePypi(projects);
  return { client: new PypiClient({ baseUrl: 'https://pypi.test', cacheDir: null, fetchImpl: fake.fetchImpl, now: () => NOW }), requests: fake.requests };
}

const assess = async (arg: string, extra: Partial<Parameters<typeof assessPypiPackage>[1]> = {}) =>
  assessPypiPackage(parsePythonToolArg(arg)!, { client: client().client, index: PUBLIC, now: () => NOW, ...extra });

describe('PyPI names and requirements', () => {
  it('normalizes names per PEP 503 and reads requirement strings', () => {
    expect(normalizePypiName('Python_Dateutil')).toBe('python-dateutil');
    expect(normalizePypiName('zope.interface')).toBe('zope-interface');
    expect(parsePythonRequirement('requests')).toMatchObject({ name: 'requests', spec: null, ecosystem: 'pypi' });
    expect(parsePythonRequirement('Django==5.1.4')).toMatchObject({ name: 'django', spec: '5.1.4' });
    expect(parsePythonRequirement('uvicorn[standard]>=0.30, <1')).toMatchObject({ name: 'uvicorn', spec: '>=0.30,<1' });
    expect(parsePythonRequirement('tomli; python_version < "3.11"')).toMatchObject({ name: 'tomli', spec: null });
    expect(parsePythonRequirement('numpy==1.26.*')?.spec).toBe('==1.26.*');
    expect(parsePythonRequirement('torch==2.3.0+cpu')?.spec).toBe('==2.3.0+cpu');
    for (const notPypi of ['.', './libs/core', 'dist/pkg-1.0-py3-none-any.whl', 'pkg.tar.gz', 'git+https://github.com/a/b', 'https://x.test/a.zip', 'name @ https://x.test/a.whl', '-e', 'C:\\src\\pkg']) {
      expect(parsePythonRequirement(notPypi)).toBeNull();
    }
    expect(parsePythonToolArg('ruff@0.6.9')).toMatchObject({ name: 'ruff', spec: '0.6.9' });
    expect(parsePythonToolArg('ruff@latest')).toMatchObject({ name: 'ruff', spec: null });
    expect(parsePythonToolArg('requests@^2.31')).toMatchObject({ name: 'requests', spec: '^2.31' });
    expect(isExactPythonVersion('2.0rc1')).toBe(true);
    expect(isExactPythonVersion('>=2')).toBe(false);
  });

  it('reads a release feed newest first', () => {
    const releases = parseReleaseFeed(feed({ releases: [['1.0.0', daysAgo(10)], ['1.1.0', daysAgo(1)]] }));
    expect(releases.map((r) => r.version)).toEqual(['1.1.0', '1.0.0']);
    expect(releases[0].publishedAt).toBe(new Date(Math.floor(Date.parse(daysAgo(1)) / 1000) * 1000).toISOString());
  });
});

describe('Python install commands', () => {
  const names = (command: string) => parsePythonInstallCommands(command).flatMap((i) => i.packages.map((p) => (p.spec ? `${p.name}|${p.spec}` : p.name)));

  it('finds the packages pip, uv, pipx, Poetry, PDM, Pipenv and Rye install', () => {
    expect(names('pip install requests')).toEqual(['requests']);
    expect(names('pip3 install -U --user "django>=5" Flask==3.1.0')).toEqual(['django|>=5', 'flask|3.1.0']);
    expect(names('python3 -m pip install --no-cache-dir -r requirements.txt httpx')).toEqual(['httpx']);
    expect(names('py -3 -m pip install rich')).toEqual(['rich']);
    expect(names('python -m pip install --python-version 3.11 --platform manylinux2014_x86_64 --target out numpy')).toEqual(['numpy']);
    expect(names('pip install -e . pytest -c constraints.txt')).toEqual(['pytest']);
    expect(names('uv add fastapi "uvicorn[standard]" --dev')).toEqual(['fastapi', 'uvicorn']);
    expect(names('uv add --group lint ruff')).toEqual(['ruff']);
    expect(names('uv --directory api add pydantic')).toEqual(['pydantic']);
    expect(names('uv pip install --system pandas')).toEqual(['pandas']);
    expect(names('uvx ruff@0.6.9 check .')).toEqual(['ruff|0.6.9']);
    expect(names('uvx --from httpie http GET example.test')).toEqual(['httpie']);
    expect(names('uvx --with mkdocs-material mkdocs serve')).toEqual(['mkdocs', 'mkdocs-material']);
    expect(names('uv run --with rich,typer python script.py')).toEqual(['rich', 'typer']);
    expect(names('uv run pytest')).toEqual([]);
    expect(names('uv tool install black')).toEqual(['black']);
    expect(names('pipx install poetry')).toEqual(['poetry']);
    expect(names('pipx run cowsay hello')).toEqual(['cowsay']);
    expect(names('pipx inject myenv requests httpx')).toEqual(['requests', 'httpx']);
    expect(names('poetry add requests@^2.31 -G dev pendulum')).toEqual(['requests|^2.31', 'pendulum']);
    expect(names('pdm add -dG test pytest-cov')).toEqual(['pytest-cov']);
    expect(names('pip install -Ur requirements.txt rich')).toEqual(['rich']);
    expect(parsePythonInstallCommands('pip install -qi https://pkgs.corp.test/simple x')[0].customIndex).toBe(true);
    expect(names('pipenv install requests==2.31.0')).toEqual(['requests|2.31.0']);
    expect(names('pipenv install')).toEqual([]);
    expect(names('rye add --git https://github.com/a/b b')).toEqual([]);
    expect(names('cd api && sudo pip install gunicorn; sh -c "uv add celery"')).toEqual(['gunicorn', 'celery']);
    expect(names('pip list && pip show requests && pip download x')).toEqual([]);
    expect(names('pip install $PKG')).toEqual([]);
    expect(names('npm install lodash')).toEqual([]);
    expect(parseInstallCommands('pip install lodash')).toEqual([]);
  });

  it('notices other indexes and uv exclude-newer', () => {
    const intent = (command: string) => parsePythonInstallCommands(command)[0];
    expect(intent('pip install -i https://pkgs.corp.test/simple internal-lib').customIndex).toBe(true);
    expect(intent('pip install --extra-index-url=https://download.pytorch.org/whl/cpu torch').customIndex).toBe(true);
    expect(intent('pip install --no-index --find-links wheels/ mylib').customIndex).toBe(true);
    expect(intent('pip install --index-url https://pypi.org/simple requests').customIndex).toBe(false);
    expect(intent('PIP_INDEX_URL=https://pkgs.corp.test/simple pip install internal-lib').customIndex).toBe(true);
    expect(intent('poetry add --source private internal-lib').customIndex).toBe(true);
    expect(intent('uv add --index corp=https://pkgs.corp.test x').customIndex).toBe(true);
    expect(intent('uv add --exclude-newer 2026-11-01 x').excludeNewer).toBe(true);
    expect(intent('UV_EXCLUDE_NEWER=2026-11-01 uv add x').excludeNewer).toBe(true);
  });
});

describe('PyPI assessment', () => {
  it('blocks names that do not exist, pointing import names at their project', async () => {
    const ghost = await assess('ghost-package-xyz');
    expect(ghost.verdict).toBe('block');
    expect(ghost.findings[0]).toMatchObject({ check: 'package-not-found', severity: 'error' });
    expect(ghost.findings[0].message).toContain('does not exist on PyPI');

    const cv2 = await assess('cv2');
    expect(cv2).toMatchObject({ verdict: 'block', similarTo: 'opencv-python' });
    expect(cv2.findings[0].message).toContain('Install "opencv-python" instead');

    const typo = await assess('reqests');
    expect(typo).toMatchObject({ verdict: 'block', similarTo: 'requests' });
    expect(typo.findings[0].message).toContain('Did you mean "requests"?');
  });

  it('blocks a pinned version that does not exist, accepting PEP 440 spellings of real ones', async () => {
    const missing = await assess('requests==9.9.9');
    expect(missing.findings.map((f) => f.check)).toEqual(['version-not-found']);
    expect(missing.findings[0].message).toContain('The latest version is 2.32.3');

    expect((await assess('requests==2.31')).verdict).toBe('ok'); // 2.31 == 2.31.0
    expect((await assess('requests==2.20')).verdict).toBe('ok'); // older than the feed: looked up directly
    expect((await assess('requests>=2')).verdict).toBe('ok');
  });

  it('warns about a pinned release that was yanked', async () => {
    const yanked = await assess('requests==2.32.2');
    expect(yanked.verdict).toBe('warning');
    expect(yanked.findings[0]).toMatchObject({ check: 'yanked-release' });
    expect(yanked.findings[0].message).toContain('Broken on Python 3.8');
  });

  it('combines look-alike names with age before blocking', async () => {
    const squat = await assess('reqeusts');
    expect(squat).toMatchObject({ verdict: 'block', similarTo: 'requests' });
    expect(squat.findings.map((f) => f.check)).toEqual(['typosquat-suspect']);

    const older = await assess('requests-py');
    expect(older.verdict).toBe('warning');
    expect(older.findings.map((f) => f.check)).toEqual(['lookalike-name']);

    expect((await assess('brand-new-lib')).findings.map((f) => f.check)).toEqual(['new-package']);
    // 40 releases fill the feed: the first release is older than the feed shows, so the age is unknown.
    const full = await assess('old-lib');
    expect(full).toMatchObject({ verdict: 'ok' });
    expect(full.facts?.ageDays).toBeNull();
  });

  it('warns when the name is a module name of another project', async () => {
    const jwt = await assess('jwt');
    expect(jwt.verdict).toBe('warning');
    expect(jwt.findings[0]).toMatchObject({ check: 'import-name' });
    expect(jwt.findings[0].message).toContain('"pyjwt"');
    expect((await assess('sklearn')).findings[0].message).toContain('"scikit-learn"');
  });

  it('flags a release published in the last day and names the one before it', async () => {
    const fresh = await assess('django');
    expect(fresh.findings.map((f) => f.check)).toEqual(['fresh-release']);
    expect(fresh.findings[0].message).toContain('django==6.0.1 was published 3 hours ago');
    expect(fresh.findings[0].message).toContain('django==6.0.');
    expect((await assess('django==6.0')).verdict).toBe('ok');
    expect((await assess('django', { index: { ...PUBLIC, excludeNewer: true } })).verdict).toBe('ok');
    expect((await assess('django', { freshHours: 0 })).verdict).toBe('ok');
    // pip skips a yanked newest release when nothing is pinned.
    expect((await assess('flask')).verdict).toBe('ok');
  });

  it('skips other indexes and local sources without contacting PyPI, and reports network failures as unchecked', async () => {
    const c = client();
    const [corp, local] = await assessPypiPackages([parsePythonRequirement('internal-lib')!], { client: c.client, index: { ...PUBLIC, customIndex: 'PIP_INDEX_URL' } })
      .then(async (a) => [a[0], (await assessPypiPackages([parsePythonRequirement('mylib')!], { client: c.client, index: { ...PUBLIC, localNames: new Set(['mylib']) } }))[0]]);
    expect(corp).toMatchObject({ verdict: 'skipped' });
    expect(corp.reason).toContain('PIP_INDEX_URL');
    expect(local).toMatchObject({ verdict: 'skipped' });
    expect(c.requests).toEqual([]);

    const down = new PypiClient({ baseUrl: 'https://pypi.test', cacheDir: null, fetchImpl: (async () => { throw new TypeError('fetch failed'); }) as typeof fetch });
    expect((await assessPypiPackage(parsePythonRequirement('requests')!, { client: down, index: PUBLIC })).verdict).toBe('unchecked');
  });
});

describe('Python index configuration', () => {
  let dir: string;
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
  const make = (files: Record<string, string>): string => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-guard-pypi-'));
    for (const [name, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      fs.writeFileSync(path.join(dir, name), text);
    }
    return dir;
  };
  const read = (cwd: string, env: NodeJS.ProcessEnv = {}) => readPypiIndexConfig(cwd, env, path.join(cwd, 'home'));

  it('finds indexes in uv, Poetry, PDM, Pipfile, pip.conf and the environment', () => {
    expect(read(make({ 'pyproject.toml': '[project]\nname = "app"\n' })).customIndex).toBeNull();
    expect(read(make({ 'pyproject.toml': '[[tool.uv.index]]\nname = "corp"\nurl = "https://pkgs.corp.test/simple"\n' })).customIndex).toContain('index');
    expect(read(make({ 'pyproject.toml': '[[tool.poetry.source]]\nname = "corp"\nurl = "https://pkgs.corp.test/simple"\n' })).customIndex).toContain('tool.poetry.source');
    expect(read(make({ 'Pipfile': '[[source]]\nurl = "https://pkgs.corp.test/simple"\nname = "corp"\n' })).customIndex).toContain('Pipfile');
    expect(read(make({ 'Pipfile': '[[source]]\nurl = "https://pypi.org/simple"\nname = "pypi"\n' })).customIndex).toBeNull();
    expect(read(make({ 'home/.config/pip/pip.conf': '[global]\nindex-url = https://pkgs.corp.test/simple\n' })).customIndex).toContain('pip.conf');
    expect(read(make({}), { PIP_INDEX_URL: 'https://pkgs.corp.test/simple' }).customIndex).toBe('PIP_INDEX_URL');
    expect(read(make({}), { PIP_INDEX_URL: 'https://pypi.org/simple' }).customIndex).toBeNull();
    expect(read(make({ 'sub/x.txt': '' }), {}).customIndex).toBeNull();
  });

  it('reads uv exclude-newer and local sources', () => {
    const cfg = read(make({ 'pyproject.toml': '[project]\nname = "My_App"\n[tool.uv]\nexclude-newer = "2026-11-01T00:00:00Z"\n[tool.uv.sources]\ncore = { workspace = true }\n' }));
    expect(cfg.excludeNewer).toBe(true);
    expect([...cfg.localNames].sort()).toEqual(['core', 'my-app']);
  });
});

describe('Python manifests', () => {
  it('reads requirements files, pyproject.toml and Pipfile', () => {
    expect(['requirements.txt', 'requirements-dev.txt', 'requirements/base.txt', 'api/dev-requirements.in', 'pyproject.toml', 'Pipfile'].every(isPythonManifest)).toBe(true);
    expect(['notes.txt', '.venv/lib/requirements.txt', 'package.json'].some(isPythonManifest)).toBe(false);

    const req = readPythonManifest('requirements.txt', '# deps\n-r base.txt\nrequests==2.32.3 \\\n    --hash=sha256:abc\nflask>=3  # web\n-e ./libs/core\n');
    expect(req.entries.map((e) => [e.request.name, e.request.spec, e.line])).toEqual([['requests', '2.32.3', 3], ['flask', '>=3', 5]]);
    expect(readPythonManifest('requirements.txt', '--index-url https://pkgs.corp.test/simple\nx\n').entries[0].customIndex).toContain('--index-url');

    const py = readPythonManifest('pyproject.toml', [
      '[project]', 'name = "app"', 'dependencies = [', '  "httpx>=0.27",', '  "core",', ']',
      '[project.optional-dependencies]', 'dev = ["pytest==8.3.3"]',
      '[dependency-groups]', 'lint = ["ruff"]',
      '[tool.uv.sources]', 'core = { workspace = true }',
      '[tool.poetry.group.docs.dependencies]', 'mkdocs = "^1.6"', 'mylib = { path = "../mylib" }', 'python = "^3.12"',
    ].join('\n'));
    expect(py.entries.map((e) => [e.request.name, e.field, e.line])).toEqual([
      ['httpx', 'dependencies', 4], ['pytest', 'optional-dependencies.dev', 8], ['ruff', 'dependency-groups.lint', 10], ['mkdocs', 'tool.poetry.group.docs.dependencies', 14],
    ]);

    const pip = readPythonManifest('Pipfile', '[packages]\nrequests = "*"\ndjango = "==5.1.4"\nlocal = { path = ".", editable = true }\n[dev-packages]\npytest = { version = ">=8" }\n');
    expect(pip.entries.map((e) => [e.request.name, e.request.spec])).toEqual([['requests', null], ['django', '5.1.4'], ['pytest', '>=8']]);
    expect(readPythonManifest('pyproject.toml', '[project\n').error).toContain('Could not parse');
  });
});

describe('PyPI in the install hook, MCP tool and verify-deps', () => {
  let dir: string;
  let repo: TempRepo | null = null;
  afterEach(() => {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    repo?.cleanup();
    repo = null;
  });
  const guard = (command: string, index: PypiIndexConfig = PUBLIC) => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-guard-pyguard-'));
    return guardInstallCommand(command, dir, { pypiClient: client().client, pypiIndex: index, now: () => NOW });
  };

  it('denies missing packages, asks about typosquats and fresh releases, and passes warnings as context', async () => {
    const deny = await guard('pip install ghost-package-xyz');
    expect(deny?.decision).toBe('deny');
    expect(deny?.reason).toContain('ghost-package-xyz: "ghost-package-xyz" does not exist on PyPI');

    const version = await guard('pip install requests==9.9.9');
    expect(version?.decision).toBe('deny');
    expect(version?.reason).toContain('requests==9.9.9 does not exist');

    const squat = await guard('uv add reqeusts');
    expect(squat?.decision).toBe('ask');
    expect(squat?.reason).toContain('looks risky');

    const fresh = await guard('pip install django');
    expect(fresh?.decision).toBe('ask');
    expect(fresh?.context).toContain('install the previous version (name==version)');
    expect(fresh?.reason).not.toContain('package manager wait');

    const warn = await guard('pip install jwt');
    expect(warn?.decision).toBeNull();
    expect(warn?.context).toContain('module name of "pyjwt"');

    expect(await guard('pip install requests flask==3.1.2')).toBeNull();
    expect(await guard('pip install -i https://pkgs.corp.test/simple ghost-package-xyz')).toBeNull();
    expect(await guard('pip install ghost-package-xyz', { ...PUBLIC, customIndex: 'PIP_INDEX_URL' })).toBeNull();
  });

  it('checks PyPI packages from the MCP tool', async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-guard-pymcp-'));
    const result = await checkPackageTool({ packages: ['cv2', 'requests==2.32.3', 'git+https://x.test/a'], ecosystem: 'pypi' }, dir, undefined, client().client);
    expect(result.safeToInstall).toBe(false);
    expect(result.packages.map((p) => [p.name, p.verdict])).toEqual([['git+https://x.test/a', 'skipped'], ['cv2', 'block'], ['requests', 'ok']]);
    expect(result.packages[1].similarTo).toBe('opencv-python');
  });

  it('verify-deps checks Python dependencies a change added, and named PyPI packages', async () => {
    repo = createTempRepo({ 'requirements.txt': 'requests==2.32.3\n', 'pyproject.toml': '[project]\nname = "app"\ndependencies = ["jwt"]\n' });
    repo.commit('initial');
    repo.write('requirements.txt', 'requests==2.32.3\nreqeusts\nflask>=3\n');
    repo.write('pyproject.toml', '[project]\nname = "app"\ndependencies = ["jwt", "brand-new-lib"]\n');
    const c = client();
    const report = await verifyDeps({ cwd: repo.dir, pypiClient: c.client, pypiIndex: PUBLIC, now: () => NOW });
    expect(report.packages.map((p) => [p.manifest, p.name, p.line, p.verdict, p.ecosystem])).toEqual([
      ['pyproject.toml', 'brand-new-lib', 3, 'warning', 'pypi'],
      ['requirements.txt', 'reqeusts', 2, 'block', 'pypi'],
      ['requirements.txt', 'flask', 3, 'ok', 'pypi'],
    ]);
    expect(report).toMatchObject({ blocked: 1, warnings: 1 });
    expect(c.requests.some((r) => r.includes('/requests/'))).toBe(false);

    const named = await verifyDeps({ cwd: repo.dir, packages: ['pypi:cv2', 'requests==2.32.3'], pypi: false, pypiClient: client().client, pypiIndex: PUBLIC, now: () => NOW });
    // Without --pypi, an unprefixed argument is an npm name ("requests==2.32.3" is not a valid one).
    expect(named.packages.map((p) => [p.name, p.verdict, p.ecosystem])).toEqual([['cv2', 'block', 'pypi']]);
    expect(named.errors.map((e) => e.code)).toEqual(['NOT_A_REGISTRY_PACKAGE']);
    const flagged = await verifyDeps({ cwd: repo.dir, packages: ['requests==2.32.3', 'jwt'], pypi: true, pypiClient: client().client, pypiIndex: PUBLIC, now: () => NOW });
    expect(flagged.packages.map((p) => [p.name, p.verdict])).toEqual([['requests', 'ok'], ['jwt', 'warning']]);

    const all = await verifyDeps({ cwd: repo.dir, all: true, pypiClient: client().client, pypiIndex: PUBLIC, now: () => NOW });
    expect(all.packages.map((p) => p.name).sort()).toEqual(['brand-new-lib', 'flask', 'jwt', 'reqeusts', 'requests']);
  });
});
