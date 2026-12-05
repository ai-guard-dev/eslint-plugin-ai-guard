/**
 * pypi.ts — check Python packages against PyPI before they are installed.
 *
 * The same verdicts as the npm checks (assess.ts), from what PyPI publishes
 * cheaply:
 *
 *   - The project's release feed (/rss/project/<name>/releases.xml, about
 *     10 KB) answers whether the project exists, its newest releases and when
 *     each was published. The full JSON document can be several megabytes.
 *   - One release's JSON (/pypi/<name>/<version>/json) answers whether a
 *     pinned version exists and whether it was yanked.
 *
 * PyPI has no download counts and no install-script flag, so the checks are:
 *
 *   package-not-found    the project does not exist (block). Assistants often
 *                        use the import name (`cv2`, `sklearn`, `PIL`) or invent
 *                        a name; anyone can register it later.
 *   version-not-found    a pinned version (`==1.2.3`) does not exist (block).
 *   typosquat-suspect    look-alike of a popular project and new (block).
 *   import-name          the name is a module name whose usual project has a
 *                        different name (`jwt` vs `pyjwt`) (warning).
 *   lookalike-name       look-alike of a popular project, under a year old (warning).
 *   new-package          first release under 30 days ago (warning).
 *   yanked-release       the pinned version was yanked (warning).
 *   fresh-release        the version being installed was published in the
 *                        last day (asked in the install hook).
 *
 * Projects installed from another index (pip.conf, uv, Poetry or PDM sources,
 * PIP_INDEX_URL...) are not looked up: their names are never sent to PyPI.
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import { POPULAR_PYPI_PACKAGES } from '../../data/popular-pypi-packages.js';
import { buildPopularIndex, findLookalike, PYPI_AFFIXES, type PopularIndex } from './lookalike.js';
import { RegistryClient, RegistryError, type RegistryClientOptions } from './registry.js';
import type { PackageRequest } from './package-spec.js';
import { describeAge, describeHours, DEFAULT_FRESH_HOURS, DEFAULT_MIN_AGE_DAYS, type DepCheck, type DepFinding, type PackageAssessment, type PackageFacts, type Verdict } from './assess.js';
import { DEPENDENCY_CHECKS } from '../check-catalog.js';
import { parseToml, type TomlTable } from '../integrity/py-config-parse.js';

// ── Names and requirements ──────────────────────────────────────────────────

/** PEP 503 normalized project name: lowercase, runs of - _ . become one -. */
export function normalizePypiName(name: string): string {
  return name.toLowerCase().replace(/[-_.]+/g, '-');
}

const PROJECT_NAME = /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/i;

export function isValidPypiName(name: string): boolean {
  return name.length <= 200 && PROJECT_NAME.test(name);
}

const PY_EXACT = /^v?\d+(?:\.\d+)*(?:[-_.]?(?:a|b|c|rc|alpha|beta|pre|preview)[-_.]?\d*)?(?:[-_.]?(?:post|rev|r)[-_.]?\d*)?(?:[-_.]?dev[-_.]?\d*)?$/i;

/** A single released version (`1.2.3`, `2.0rc1`), not a range or wildcard. Local versions (`+cpu`) are left out. */
export function isExactPythonVersion(spec: string | null): spec is string {
  return spec !== null && PY_EXACT.test(spec);
}

function isPreRelease(version: string): boolean {
  return /(?:a|b|c|rc|alpha|beta|pre|preview|dev)\d*/i.test(version.replace(/^v/i, '').replace(/^[\d.]+/, ''));
}

/** Versions PEP 440 treats as equal for `==`: trailing zeros do not matter (2.31 == 2.31.0). */
function versionKey(version: string): string {
  const v = version.toLowerCase().replace(/^v/, '');
  const m = /^(\d+(?:\.\d+)*)(.*)$/.exec(v);
  if (!m) return v;
  const release = m[1].split('.').map((n) => String(Number(n)));
  while (release.length > 1 && release[release.length - 1] === '0') release.pop();
  return release.join('.') + m[2].replace(/[-_.]/g, '');
}

const ARCHIVE = /\.(?:whl|tar\.gz|tgz|tar\.bz2|tar\.xz|zip|egg)$/i;

/**
 * One requirement as written on a command line or in requirements.txt:
 * `requests`, `requests==2.32.3`, `django>=5,<6`, `uvicorn[standard]`,
 * `name; python_version < "3.11"`. Null for paths, archives, URLs, VCS
 * references and direct references (`name @ https://...`).
 */
export function parsePythonRequirement(arg: string): PackageRequest | null {
  const raw = arg.trim();
  if (raw === '' || raw.startsWith('-') || raw.includes('://') || /^(?:git|hg|svn|bzr)\+/i.test(raw)) return null;
  if (/[\\/]/.test(raw.split(/[;<>=!~@ ]/)[0]) || raw === '.' || raw === '..' || ARCHIVE.test(raw.split(';')[0].trim())) return null;
  const withoutMarker = raw.split(';')[0].trim();
  const m = /^([A-Za-z0-9][A-Za-z0-9._-]*)\s*(?:\[[^\]]*\])?\s*(.*)$/.exec(withoutMarker);
  if (!m || !isValidPypiName(m[1])) return null;
  const rest = m[2].trim();
  if (rest.startsWith('@')) return null; // direct reference
  let spec: string | null = null;
  if (rest !== '') {
    if (!/^(?:===|==|~=|!=|<=|>=|<|>)/.test(rest)) return null;
    const exact = /^===?\s*([^\s,]+)$/.exec(rest);
    spec = exact && !exact[1].includes('*') && !exact[1].includes('+') ? exact[1] : rest.replace(/\s+/g, '');
  }
  return { name: normalizePypiName(m[1]), spec, raw, ecosystem: 'pypi' };
}

/** `tool@1.2.3` / `tool@latest` as uvx and Poetry write it, or a plain requirement. */
export function parsePythonToolArg(arg: string): PackageRequest | null {
  const at = /^([A-Za-z0-9][A-Za-z0-9._-]*)(\[[^\]]*\])?@([^@\s/:]+)$/.exec(arg.trim());
  if (at) {
    if (!isValidPypiName(at[1])) return null;
    const version = at[3].replace(/^[\^~=]+/, '');
    const exact = at[3] === version || at[3].startsWith('==');
    return { name: normalizePypiName(at[1]), spec: version === 'latest' ? null : exact && isExactPythonVersion(version) ? version : at[3], raw: arg.trim(), ecosystem: 'pypi' };
  }
  return parsePythonRequirement(arg);
}

/**
 * Module names whose usual project is published under another name. Installing
 * the module name either fails or installs a different project.
 */
export const PYTHON_IMPORT_NAMES: Readonly<Record<string, string>> = {
  'cv2': 'opencv-python',
  'sklearn': 'scikit-learn',
  'skimage': 'scikit-image',
  'pil': 'pillow',
  'yaml': 'pyyaml',
  'dateutil': 'python-dateutil',
  'dotenv': 'python-dotenv',
  'jwt': 'pyjwt',
  'attr': 'attrs',
  'crypto': 'pycryptodome',
  'cryptodome': 'pycryptodomex',
  'openssl': 'pyopenssl',
  'serial': 'pyserial',
  'usb': 'pyusb',
  'zmq': 'pyzmq',
  'nacl': 'pynacl',
  'magic': 'python-magic',
  'docx': 'python-docx',
  'pptx': 'python-pptx',
  'telegram': 'python-telegram-bot',
  'discord': 'discord-py',
  'socketio': 'python-socketio',
  'engineio': 'python-engineio',
  'jose': 'python-jose',
  'multipart': 'python-multipart',
  'slugify': 'python-slugify',
  'git': 'gitpython',
  'mysqldb': 'mysqlclient',
  'win32api': 'pywin32',
  'win32com': 'pywin32',
  'fitz': 'pymupdf',
  'gi': 'pygobject',
  'wx': 'wxpython',
  'kafka': 'kafka-python',
  'ldap': 'python-ldap',
  'faiss': 'faiss-cpu',
  'google-protobuf': 'protobuf',
  'umap': 'umap-learn',
  'sentence-transformer': 'sentence-transformers',
  'tensorflow-gpu': 'tensorflow',
  'pyqt': 'pyqt6',
  'websocket': 'websocket-client',
  'snowflake': 'snowflake-connector-python',
  'dns': 'dnspython',
  'speech-recognition': 'speechrecognition',
};

// ── Client ──────────────────────────────────────────────────────────────────

export const PUBLIC_PYPI = 'https://pypi.org';

export interface PypiRelease {
  version: string;
  /** ISO time the release was published. */
  publishedAt: string | null;
}

export interface PypiReleaseInfo {
  yanked: boolean;
  yankedReason: string | null;
  /** Earliest upload time of the release's files. */
  uploadedAt: string | null;
}

/** AI_GUARD_PYPI_URL points the client elsewhere (tests, mirrors). */
export function pypiUrlFromEnv(env: NodeJS.ProcessEnv = process.env): string {
  return (env.AI_GUARD_PYPI_URL || PUBLIC_PYPI).replace(/\/+$/, '');
}

const DAY = 24 * 60 * 60 * 1000;
const SHORT_TTL = 10 * 60 * 1000;
/** The feed lists this many releases at most. */
export const FEED_SIZE = 40;

function decodeXml(text: string): string {
  return text.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&')
    .trim();
}

/** Releases in a PyPI release feed, newest first. */
export function parseReleaseFeed(xml: string): PypiRelease[] {
  const releases: PypiRelease[] = [];
  for (const item of xml.match(/<item>[\s\S]*?<\/item>/g) ?? []) {
    const title = /<title>([\s\S]*?)<\/title>/.exec(item);
    if (!title) continue;
    const date = /<pubDate>([\s\S]*?)<\/pubDate>/.exec(item);
    const when = date ? Date.parse(decodeXml(date[1])) : Number.NaN;
    releases.push({ version: decodeXml(title[1]), publishedAt: Number.isNaN(when) ? null : new Date(when).toISOString() });
  }
  return releases.sort((a, b) => Date.parse(b.publishedAt ?? '') - Date.parse(a.publishedAt ?? '') || 0);
}

export class PypiClient extends RegistryClient {
  private readonly base: string;

  constructor(options: Omit<RegistryClientOptions, 'endpoints'> & { baseUrl?: string } = {}) {
    const base = (options.baseUrl ?? pypiUrlFromEnv()).replace(/\/+$/, '');
    super({ ...options, endpoints: { registry: base, downloads: base } });
    this.base = base;
  }

  /** Newest releases (at most FEED_SIZE), or null when the project does not exist. */
  getReleases(name: string): Promise<PypiRelease[] | null> {
    const project = normalizePypiName(name);
    return this.cached(`pypi-feed:${project}`, async () => {
      const res = await this.request(`${this.base}/rss/project/${encodeURIComponent(project)}/releases.xml`);
      if (res.status === 404) {
        await res.body?.cancel();
        return { value: null, ttl: SHORT_TTL };
      }
      let text: string;
      try {
        text = await res.text();
      } catch {
        throw new RegistryError('BAD_RESPONSE', 'PyPI returned an unreadable release feed');
      }
      if (!/<rss[\s>]/.test(text)) throw new RegistryError('BAD_RESPONSE', 'PyPI returned something other than a release feed');
      return { value: parseReleaseFeed(text), ttl: SHORT_TTL };
    });
  }

  /** One release, or null when that version does not exist. */
  getRelease(name: string, version: string): Promise<PypiReleaseInfo | null> {
    const project = normalizePypiName(name);
    return this.cached(`pypi-release:${project}@${version}`, async () => {
      const res = await this.request(`${this.base}/pypi/${encodeURIComponent(project)}/${encodeURIComponent(version)}/json`);
      if (res.status === 404) {
        await res.body?.cancel();
        return { value: null, ttl: SHORT_TTL };
      }
      const raw = await this.json<{ info?: { yanked?: unknown; yanked_reason?: unknown }; urls?: Array<{ upload_time_iso_8601?: unknown }> }>(res);
      const times = (raw.urls ?? []).map((u) => (typeof u.upload_time_iso_8601 === 'string' ? Date.parse(u.upload_time_iso_8601) : Number.NaN)).filter((t) => !Number.isNaN(t));
      const info: PypiReleaseInfo = {
        yanked: raw.info?.yanked === true,
        yankedReason: typeof raw.info?.yanked_reason === 'string' && raw.info.yanked_reason.trim() !== '' ? raw.info.yanked_reason.trim() : null,
        uploadedAt: times.length > 0 ? new Date(Math.min(...times)).toISOString() : null,
      };
      // Yanking changes a release; its files do not.
      return { value: info, ttl: info.yanked ? DAY : SHORT_TTL };
    });
  }
}

// ── Other indexes ───────────────────────────────────────────────────────────

export interface PypiIndexConfig {
  /** Where packages come from another index, the setting that says so; null for PyPI. */
  customIndex: string | null;
  /** uv's exclude-newer is set: releases newer than a cutoff are not installed. */
  excludeNewer: boolean;
  /** Names that uv installs from somewhere else ([tool.uv.sources]) or the project's own name. */
  localNames: Set<string>;
}

const INDEX_ENV = ['PIP_INDEX_URL', 'PIP_EXTRA_INDEX_URL', 'PIP_FIND_LINKS', 'PIP_NO_INDEX', 'UV_INDEX_URL', 'UV_EXTRA_INDEX_URL', 'UV_INDEX', 'UV_DEFAULT_INDEX', 'UV_FIND_LINKS', 'UV_NO_INDEX', 'PIPENV_PYPI_MIRROR', 'PDM_PYPI_URL'];
const isPypiUrl = (url: string): boolean => /^https?:\/\/(?:pypi\.org|pypi\.python\.org|files\.pythonhosted\.org)(?:\/|$)/i.test(url.trim());

function readText(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

/** pip.conf / pip.ini: an index other than PyPI, extra links, or no index. */
function pipConfIndex(text: string): string | null {
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(index-url|extra-index-url|find-links|no-index|index)\s*[=:]\s*(.*)$/i.exec(line);
    if (!m) continue;
    const value = m[2].trim();
    if (m[1].toLowerCase() === 'no-index' ? !/^(?:false|0|no|off)$/i.test(value) : value !== '' && !isPypiUrl(value)) return m[1].toLowerCase();
  }
  return null;
}

function table(value: unknown): TomlTable | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as TomlTable : null;
}

/** uv settings (uv.toml top level or [tool.uv]). */
function uvIndex(uv: TomlTable): string | null {
  const urls = (v: unknown): string[] => (Array.isArray(v) ? v : [v]).filter((u): u is string => typeof u === 'string');
  if (Array.isArray(uv.index) && uv.index.length > 0) return 'index';
  for (const key of ['index-url', 'extra-index-url', 'find-links']) if (urls(uv[key]).some((u) => !isPypiUrl(u))) return key;
  if (uv['no-index'] === true) return 'no-index';
  return null;
}

function tomlIndex(text: string, file: string, out: PypiIndexConfig): void {
  let doc: TomlTable;
  try {
    doc = parseToml(text);
  } catch {
    // Unreadable: assume the worst only if it mentions another index.
    if (/^\s*\[\[\s*tool\.(?:uv\.index|poetry\.source|pdm\.source)\s*\]\]|^\s*(?:extra-)?index-url\s*=/m.test(text)) out.customIndex ??= `${file} (unparsed)`;
    if (/^\s*exclude-newer\s*=/m.test(text)) out.excludeNewer = true;
    return;
  }
  const isUvToml = path.basename(file) === 'uv.toml';
  const tool = table(doc.tool);
  const uv = isUvToml ? doc : table(tool?.uv);
  if (uv) {
    const key = uvIndex(uv);
    if (key) out.customIndex ??= `${key} in ${file}`;
    if (typeof uv['exclude-newer'] === 'string' && uv['exclude-newer'] !== '') out.excludeNewer = true;
    const sources = table(uv.sources);
    if (sources) for (const name of Object.keys(sources)) out.localNames.add(normalizePypiName(name));
  }
  if (!isUvToml) {
    const poetry = table(tool?.poetry);
    if (Array.isArray(poetry?.source) && poetry.source.length > 0) out.customIndex ??= `[[tool.poetry.source]] in ${file}`;
    const pdm = table(tool?.pdm);
    if (Array.isArray(pdm?.source) && pdm.source.some((s) => typeof table(s)?.url === 'string' && !isPypiUrl(String(table(s)?.url)))) out.customIndex ??= `[[tool.pdm.source]] in ${file}`;
    const project = table(doc.project);
    if (typeof project?.name === 'string') out.localNames.add(normalizePypiName(project.name));
    if (typeof poetry?.name === 'string') out.localNames.add(normalizePypiName(poetry.name));
  }
}

/**
 * Whether Python packages in this directory come from PyPI. Reads the
 * environment, pyproject.toml / uv.toml / Pipfile in the directory and its
 * parents, the active virtual environment's pip.conf, and the user and system
 * pip and uv configuration.
 */
export function readPypiIndexConfig(cwd: string, env: NodeJS.ProcessEnv = process.env, home: string = os.homedir()): PypiIndexConfig {
  const out: PypiIndexConfig = { customIndex: null, excludeNewer: false, localNames: new Set() };
  for (const key of INDEX_ENV) {
    const value = env[key];
    if (value === undefined || value.trim() === '') continue;
    if (key.endsWith('NO_INDEX') ? !/^(?:false|0|no|off)$/i.test(value.trim()) : !value.split(/\s+/).every(isPypiUrl)) {
      out.customIndex ??= key;
    }
  }
  if (env.UV_EXCLUDE_NEWER && env.UV_EXCLUDE_NEWER.trim() !== '') out.excludeNewer = true;

  let dir = path.resolve(cwd);
  for (let i = 0; i < 40; i++) {
    for (const name of ['pyproject.toml', 'uv.toml']) {
      const text = readText(path.join(dir, name));
      if (text !== null) tomlIndex(text, path.join(dir, name), out);
    }
    const pipfile = readText(path.join(dir, 'Pipfile'));
    if (pipfile !== null) {
      for (const m of pipfile.matchAll(/^\s*url\s*=\s*["']([^"']+)["']/gm)) if (!isPypiUrl(m[1])) out.customIndex ??= `[[source]] in ${path.join(dir, 'Pipfile')}`;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }

  const pipFiles = [
    env.PIP_CONFIG_FILE,
    env.VIRTUAL_ENV && path.join(env.VIRTUAL_ENV, process.platform === 'win32' ? 'pip.ini' : 'pip.conf'),
    path.join(cwd, '.venv', process.platform === 'win32' ? 'pip.ini' : 'pip.conf'),
    path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'pip', 'pip.conf'),
    path.join(home, '.pip', 'pip.conf'),
    env.APPDATA && path.join(env.APPDATA, 'pip', 'pip.ini'),
    path.join(home, 'pip', 'pip.ini'),
    '/etc/pip.conf',
    '/etc/xdg/pip/pip.conf',
  ].filter((f): f is string => typeof f === 'string' && f !== '');
  for (const file of pipFiles) {
    const text = readText(file);
    const key = text === null ? null : pipConfIndex(text);
    if (key) out.customIndex ??= `${key} in ${file}`;
  }
  const uvFiles = [
    env.UV_CONFIG_FILE,
    path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'uv', 'uv.toml'),
    env.APPDATA && path.join(env.APPDATA, 'uv', 'uv.toml'),
    '/etc/uv/uv.toml',
  ].filter((f): f is string => typeof f === 'string' && f !== '');
  for (const file of uvFiles) {
    const text = readText(file);
    if (text !== null) tomlIndex(text, file, out);
  }
  return out;
}

// ── Assessment ──────────────────────────────────────────────────────────────

let defaultIndex: PopularIndex | null = null;
export function pypiPopularIndex(): PopularIndex {
  defaultIndex ??= buildPopularIndex(POPULAR_PYPI_PACKAGES);
  return defaultIndex;
}

export interface PypiAssessContext {
  client: PypiClient;
  index?: PypiIndexConfig;
  minAgeDays?: number;
  /** Versions published fewer hours ago are fresh releases; 0 turns the check off. */
  freshHours?: number;
  popular?: PopularIndex;
  now?: () => number;
  concurrency?: number;
}

const BLOCKING: ReadonlySet<DepCheck> = new Set((Object.keys(DEPENDENCY_CHECKS) as DepCheck[]).filter((c) => DEPENDENCY_CHECKS[c].severity === 'error'));

function finding(check: DepCheck, message: string): DepFinding {
  return { check, severity: BLOCKING.has(check) ? 'error' : 'warning', message };
}

function verdictOf(findings: DepFinding[]): Verdict {
  if (findings.some((f) => f.severity === 'error')) return 'block';
  return findings.length > 0 ? 'warning' : 'ok';
}

export function pypiLabel(req: PackageRequest): string {
  if (!req.spec) return req.name;
  return /^[<>=!~]/.test(req.spec) ? `${req.name}${req.spec}` : `${req.name}==${req.spec}`;
}

function didYouMean(name: string): string {
  return ` Did you mean "${name}"?`;
}

function latestStable(releases: PypiRelease[]): PypiRelease | null {
  return releases.find((r) => !isPreRelease(r.version)) ?? releases[0] ?? null;
}

/** The release a pinned version refers to, looked up in the feed or (for older versions) on its own. */
async function findPinned(req: PackageRequest & { spec: string }, releases: PypiRelease[], ctx: PypiAssessContext): Promise<{ version: string; publishedAt: string | null; info: PypiReleaseInfo | null } | null> {
  const key = versionKey(req.spec);
  const listed = releases.find((r) => versionKey(r.version) === key);
  if (listed) {
    const info = await ctx.client.getRelease(req.name, listed.version);
    return { version: listed.version, publishedAt: listed.publishedAt, info };
  }
  // Only the newest releases are in the feed; ask for older versions directly,
  // including the zero-padded spellings PEP 440 treats as equal.
  const spellings = new Set([req.spec.replace(/^v/i, '')]);
  const m = /^(\d+(?:\.\d+)*)(.*)$/.exec(req.spec.replace(/^v/i, ''));
  if (m) {
    const parts = m[1].split('.');
    while (parts.length < 3) {
      parts.push('0');
      spellings.add(parts.join('.') + m[2]);
    }
    let trimmed = m[1];
    while (/\.0$/.test(trimmed)) {
      trimmed = trimmed.replace(/\.0$/, '');
      spellings.add(trimmed + m[2]);
    }
  }
  for (const spelling of spellings) {
    const info = await ctx.client.getRelease(req.name, spelling);
    if (info) return { version: spelling, publishedAt: info.uploadedAt, info };
  }
  return null;
}

function freshFinding(name: string, version: string, publishedAt: string | null, ctx: PypiAssessContext, previous: string | null): DepFinding | null {
  const hours = ctx.freshHours ?? DEFAULT_FRESH_HOURS;
  if (!(hours > 0) || ctx.index?.excludeNewer || !publishedAt) return null;
  const when = Date.parse(publishedAt);
  if (Number.isNaN(when)) return null;
  const age = ((ctx.now ?? Date.now)() - when) / 3_600_000;
  if (age < 0 || age >= hours) return null;
  const prev = previous ? ` The release before it is ${name}==${previous}.` : '';
  return finding('fresh-release',
    `${name}==${version} was published ${describeHours(age)}. Hijacked releases of real packages are published like any other and are usually removed within hours; a release that has been public for a day is the safer choice.${prev}`);
}

function previousStable(releases: PypiRelease[], current: string, ctx: PypiAssessContext): string | null {
  const cutoff = (ctx.now ?? Date.now)() - (ctx.freshHours ?? DEFAULT_FRESH_HOURS) * 3_600_000;
  return releases.find((r) => r.version !== current && !isPreRelease(r.version) && r.publishedAt !== null && Date.parse(r.publishedAt) < cutoff)?.version ?? null;
}

/** Check one Python package. Network problems give verdict "unchecked", never a finding. */
export async function assessPypiPackage(req: PackageRequest, ctx: PypiAssessContext): Promise<PackageAssessment> {
  if (ctx.index?.customIndex) return { request: req, verdict: 'skipped', reason: `installed from another index (${ctx.index.customIndex})`, findings: [] };
  if (ctx.index?.localNames.has(req.name)) return { request: req, verdict: 'skipped', reason: 'a local or configured source, not PyPI', findings: [] };
  const popular = ctx.popular ?? pypiPopularIndex();
  const isPopular = popular.has(req.name);
  const importOf = PYTHON_IMPORT_NAMES[req.name];
  const usual = importOf && importOf !== req.name ? importOf : null;
  try {
    const releases = await ctx.client.getReleases(req.name);
    if (releases === null) {
      const similar = usual ?? findLookalike(req.name, popular, PYPI_AFFIXES);
      const why = usual
        ? `"${req.name}" is the module name; the project that provides it is "${usual}".`
        : 'AI assistants often invent package names or use the import name, and anyone can register an unused name later.';
      return {
        request: req,
        verdict: 'block',
        findings: [finding('package-not-found', `"${req.name}" does not exist on PyPI. ${why}${similar && !usual ? didYouMean(similar) : usual ? ` Install "${usual}" instead.` : ''}`)],
        ...(similar ? { similarTo: similar } : {}),
      };
    }

    const now = (ctx.now ?? Date.now)();
    const oldest = releases[releases.length - 1];
    // The feed holds the newest releases only: a full feed means the first release is older than its oldest entry.
    const firstKnown = releases.length < FEED_SIZE && oldest?.publishedAt ? Date.parse(oldest.publishedAt) : Number.NaN;
    const ageDays = Number.isNaN(firstKnown) ? null : Math.max(0, (now - firstKnown) / 86_400_000);
    const facts: PackageFacts = {
      popular: isPopular,
      version: null,
      createdAt: Number.isNaN(firstKnown) ? null : new Date(firstKnown).toISOString(),
      ageDays: ageDays === null ? null : Math.floor(ageDays),
      weeklyDownloads: null,
      installScripts: [],
      deprecated: null,
    };
    const findings: DepFinding[] = [];

    let installs: { version: string; publishedAt: string | null } | null = null;
    if (isExactPythonVersion(req.spec)) {
      const pinned = await findPinned(req as PackageRequest & { spec: string }, releases, ctx);
      if (!pinned) {
        const latest = latestStable(releases);
        findings.push(finding('version-not-found', `${pypiLabel(req)} does not exist.${latest ? ` The latest version is ${latest.version}.` : ''} Assistants often guess version numbers.`));
        return { request: req, verdict: 'block', findings, facts };
      }
      installs = pinned;
      if (pinned.info?.yanked) {
        findings.push(finding('yanked-release', `${req.name}==${pinned.version} was yanked by its maintainers${pinned.info.yankedReason ? `: "${pinned.info.yankedReason}"` : ''}. pip installs a yanked release only when it is pinned exactly.`));
      }
    } else if (req.spec === null) {
      installs = latestStable(releases);
    }
    facts.version = installs?.version ?? null;
    facts.publishedAt = installs?.publishedAt ?? null;

    if (!isPopular) {
      const similar = usual ?? findLookalike(req.name, popular, PYPI_AFFIXES);
      const minAge = ctx.minAgeDays ?? DEFAULT_MIN_AGE_DAYS;
      const young = ageDays !== null && ageDays < minAge;
      if (usual) {
        findings.push(finding('import-name', `"${req.name}" is the module name of "${usual}". The PyPI project called "${req.name}" is a different project${young ? ` and was first published ${describeAge(ageDays)}` : ''}; make sure it is the one you meant.`));
      } else if (similar && young) {
        findings.push(finding('typosquat-suspect', `"${req.name}" looks like the popular package "${similar}" and was first published ${describeAge(ageDays)}. Typosquatting packages look exactly like this.${didYouMean(similar)}`));
      } else if (similar && ageDays !== null && ageDays < 365) {
        findings.push(finding('lookalike-name', `"${req.name}" looks like the popular package "${similar}". Make sure it is the package you meant.`));
      }
      if (young && !findings.some((f) => f.check === 'typosquat-suspect') && ageDays !== null) {
        findings.push(finding('new-package', `"${req.name}" was first published ${describeAge(ageDays)}. New packages have no track record yet.`));
      }
      const fresh = !young && installs ? freshFinding(req.name, installs.version, installs.publishedAt, ctx, previousStable(releases, installs.version, ctx)) : null;
      if (fresh && !(await yankedLatest(req, installs, ctx))) findings.push(fresh);
      return { request: req, verdict: verdictOf(findings), findings, facts, ...(similar ? { similarTo: similar } : {}) };
    }

    const fresh = installs ? freshFinding(req.name, installs.version, installs.publishedAt, ctx, previousStable(releases, installs.version, ctx)) : null;
    if (fresh && !(await yankedLatest(req, installs, ctx))) findings.push(fresh);
    return { request: req, verdict: verdictOf(findings), findings, facts };
  } catch (error) {
    if (error instanceof RegistryError) return { request: req, verdict: 'unchecked', reason: error.message, findings: [] };
    throw error;
  }
}

/** An unpinned install skips yanked releases, so a yanked newest release is not what gets installed. */
async function yankedLatest(req: PackageRequest, installs: { version: string } | null, ctx: PypiAssessContext): Promise<boolean> {
  if (req.spec !== null || !installs) return false;
  const info = await ctx.client.getRelease(req.name, installs.version);
  return info?.yanked === true;
}

/** Check several Python packages in parallel; duplicates are checked once. */
export async function assessPypiPackages(requests: PackageRequest[], ctx: PypiAssessContext): Promise<PackageAssessment[]> {
  const key = (r: PackageRequest): string => `${r.name}@${r.spec ?? ''}`;
  const unique = new Map<string, PackageRequest>();
  for (const req of requests) if (!unique.has(key(req))) unique.set(key(req), req);
  const queue = [...unique.values()];
  const results = new Map<string, PackageAssessment>();
  const work = async (): Promise<void> => {
    const req = queue.shift();
    if (!req) return;
    results.set(key(req), await assessPypiPackage(req, ctx));
    await work();
  };
  await Promise.all(Array.from({ length: Math.min(ctx.concurrency ?? 6, queue.length) }, work));
  return requests.map((req) => ({ ...results.get(key(req))!, request: req }));
}
