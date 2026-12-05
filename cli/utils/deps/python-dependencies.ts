/**
 * python-dependencies.ts — the PyPI dependencies declared in requirements
 * files, pyproject.toml and Pipfile, and the ones a change added.
 *
 *   requirements*.txt, requirements/*.txt   one requirement per line
 *   pyproject.toml   [project] dependencies and optional-dependencies,
 *                    [dependency-groups], Poetry's dependency tables
 *   Pipfile          [packages] and [dev-packages]
 *
 * As for package.json, a dependency counts as added when its (normalized)
 * name is in no dependency field of the same file before the change. Path,
 * URL, VCS and workspace entries are left out: they do not come from PyPI. A
 * requirements file that sets its own index (--index-url, --find-links,
 * --no-index) reports its entries as skipped.
 */

import { readAfter, readBefore, type ChangeSet } from '../change-set.js';
import { parseToml, type TomlTable } from '../integrity/py-config-parse.js';
import { isExactPythonVersion, normalizePypiName, parsePythonRequirement } from './pypi.js';
import type { PackageRequest } from './package-spec.js';

export interface PythonDependencyEntry {
  /** Repository-relative path with forward slashes. */
  manifest: string;
  /** Where in the file: "dependencies", "optional-dependencies.dev", "tool.poetry.dependencies", "requirements"... */
  field: string;
  request: PackageRequest;
  line: number;
  /** The file installs from another index; the entry is not looked up on PyPI. */
  customIndex?: string;
}

export interface PythonManifestRead {
  entries: PythonDependencyEntry[];
  error?: string;
}

const SEGMENTS_IGNORED = new Set(['node_modules', '.venv', 'venv', '.tox', '.nox', 'site-packages', '__pypackages__', '.git']);

/** requirements.txt, requirements-dev.txt, requirements/base.txt, dev-requirements.txt, pyproject.toml, Pipfile. */
export function isPythonManifest(file: string): boolean {
  const parts = file.split('/');
  if (parts.some((p) => SEGMENTS_IGNORED.has(p))) return false;
  const base = parts[parts.length - 1];
  if (base === 'pyproject.toml' || base === 'Pipfile') return true;
  if (!/\.(?:txt|in)$/i.test(base)) return false;
  return /requirements/i.test(base) || (parts.length > 1 && /^requirements$/i.test(parts[parts.length - 2]));
}

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 1-based line of the first mention of a project name (any spelling PEP 503 treats as equal). */
function lineOf(lines: string[], name: string, from = 0): number {
  const pattern = new RegExp(`(?:^|["'\\s])${name.split('-').map(escapeRegExp).join('[-_.]+')}(?=$|[\\s\\[=<>!~;,"'@])`, 'i');
  for (let i = from; i < lines.length; i++) if (pattern.test(lines[i])) return i + 1;
  return from > 0 ? lineOf(lines, name, 0) : 1;
}

function readRequirements(manifest: string, text: string): PythonManifestRead {
  const entries: PythonDependencyEntry[] = [];
  let customIndex: string | undefined;
  const physical = text.split(/\r?\n/);
  for (let i = 0; i < physical.length; i++) {
    const start = i;
    let line = physical[i];
    while (line.endsWith('\\') && i + 1 < physical.length) line = line.slice(0, -1) + ' ' + physical[++i];
    const content = line.replace(/(?:^|\s)#.*$/, '').trim();
    if (content === '') continue;
    if (content.startsWith('-')) {
      const m = /^(--index-url|-i|--extra-index-url|--find-links|-f|--no-index)(?:[=\s]+(\S+))?/.exec(content);
      if (m && (m[1] === '--no-index' || !/^https?:\/\/(?:pypi\.org|pypi\.python\.org)(?:\/|$)/i.test(m[2] ?? ''))) customIndex ??= m[1];
      continue; // -r, -c, -e and other options name files, paths or settings
    }
    const request = parsePythonRequirement(content.replace(/\s+--hash[=\s]\S+/g, '').trim());
    if (request) entries.push({ manifest, field: 'requirements', request, line: start + 1 });
  }
  if (customIndex) for (const e of entries) e.customIndex = `${customIndex} in ${manifest}`;
  return { entries };
}

function table(value: unknown): TomlTable | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as TomlTable : null;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

/** A Poetry or Pipfile entry: `"^1.2"`, `"==1.2.3"`, `"*"` or `{ version = "...", ... }`. Null for path, git and URL entries. */
function tableEntry(name: string, value: unknown, raw: string): PackageRequest | null {
  let version: string | null = null;
  if (typeof value === 'string') version = value.trim();
  else {
    const t = table(value);
    // Path, VCS and URL entries, and entries from a named index (Pipfile `index`, Poetry `source`), do not come from PyPI.
    if (!t || ['path', 'git', 'url', 'file', 'workspace', 'hg', 'svn', 'bzr'].some((k) => k in t) || typeof t.index === 'string' || typeof t.source === 'string') return null;
    version = typeof t.version === 'string' ? t.version.trim() : null;
  }
  const normalized = normalizePypiName(name);
  if (version === null || version === '' || version === '*') return { name: normalized, spec: null, raw, ecosystem: 'pypi' };
  const exact = /^={0,3}\s*(\S+)$/.exec(version);
  if (exact && isExactPythonVersion(exact[1])) return { name: normalized, spec: exact[1], raw, ecosystem: 'pypi' };
  return { name: normalized, spec: version.replace(/\s+/g, ''), raw, ecosystem: 'pypi' };
}

function readPyproject(manifest: string, text: string): PythonManifestRead {
  let doc: TomlTable;
  try {
    doc = parseToml(text);
  } catch (error) {
    return { entries: [], error: `Could not parse ${manifest}: ${error instanceof Error ? error.message : String(error)}` };
  }
  const lines = text.split(/\r?\n/);
  const entries: PythonDependencyEntry[] = [];
  const project = table(doc.project);
  const own = typeof project?.name === 'string' ? normalizePypiName(project.name) : null;
  const tool = table(doc.tool);
  const uvSources = table(table(tool?.uv)?.sources);
  const local = new Set(Object.keys(uvSources ?? {}).map(normalizePypiName));
  const push = (field: string, request: PackageRequest | null): void => {
    if (!request || request.name === own || local.has(request.name)) return;
    entries.push({ manifest, field, request, line: lineOf(lines, request.name) });
  };
  for (const req of strings(project?.dependencies)) push('dependencies', parsePythonRequirement(req));
  for (const [extra, reqs] of Object.entries(table(project?.['optional-dependencies']) ?? {})) {
    for (const req of strings(reqs)) push(`optional-dependencies.${extra}`, parsePythonRequirement(req));
  }
  for (const [group, reqs] of Object.entries(table(doc['dependency-groups']) ?? {})) {
    for (const req of strings(reqs)) push(`dependency-groups.${group}`, parsePythonRequirement(req));
  }
  for (const req of strings(table(tool?.uv)?.['dev-dependencies'])) push('tool.uv.dev-dependencies', parsePythonRequirement(req));
  const poetry = table(tool?.poetry);
  if (poetry) {
    const own2 = typeof poetry.name === 'string' ? normalizePypiName(poetry.name) : null;
    const poetryTables: Array<[string, TomlTable | null]> = [
      ['tool.poetry.dependencies', table(poetry.dependencies)],
      ['tool.poetry.dev-dependencies', table(poetry['dev-dependencies'])],
      ...Object.entries(table(poetry.group) ?? {}).map(([g, v]): [string, TomlTable | null] => [`tool.poetry.group.${g}.dependencies`, table(table(v)?.dependencies)]),
    ];
    for (const [field, deps] of poetryTables) {
      for (const [name, value] of Object.entries(deps ?? {})) {
        if (name.toLowerCase() === 'python' || normalizePypiName(name) === own2) continue;
        push(field, tableEntry(name, value, `${name} = ${JSON.stringify(value)}`));
      }
    }
  }
  return { entries };
}

function readPipfile(manifest: string, text: string): PythonManifestRead {
  let doc: TomlTable;
  try {
    doc = parseToml(text);
  } catch (error) {
    return { entries: [], error: `Could not parse ${manifest}: ${error instanceof Error ? error.message : String(error)}` };
  }
  const lines = text.split(/\r?\n/);
  const sources = Array.isArray(doc.source) ? doc.source.map((s) => table(s)?.url).filter((u): u is string => typeof u === 'string') : [];
  const custom = sources.find((u) => !/^https?:\/\/(?:pypi\.org|pypi\.python\.org)(?:\/|$)/i.test(u));
  const entries: PythonDependencyEntry[] = [];
  for (const field of ['packages', 'dev-packages']) {
    for (const [name, value] of Object.entries(table(doc[field]) ?? {})) {
      const request = tableEntry(name, value, `${name} = ${JSON.stringify(value)}`);
      if (request) entries.push({ manifest, field, request, line: lineOf(lines, request.name), ...(custom ? { customIndex: `[[source]] in ${manifest}` } : {}) });
    }
  }
  return { entries };
}

/** The PyPI dependencies in one Python manifest. */
export function readPythonManifest(manifest: string, text: string): PythonManifestRead {
  const base = manifest.split('/').pop() ?? manifest;
  if (base === 'pyproject.toml') return readPyproject(manifest, text);
  if (base === 'Pipfile') return readPipfile(manifest, text);
  return readRequirements(manifest, text);
}

/** PyPI dependencies the change added, per manifest. */
export function addedPythonDependencies(changeSet: ChangeSet): { entries: PythonDependencyEntry[]; errors: Array<{ file: string; message: string }> } {
  const entries: PythonDependencyEntry[] = [];
  const errors: Array<{ file: string; message: string }> = [];
  for (const file of changeSet.files) {
    if (file.status === 'deleted' || !isPythonManifest(file.path)) continue;
    const after = readAfter(changeSet, file.path);
    if (after === null) continue;
    const read = readPythonManifest(file.path, after);
    if (read.error) {
      errors.push({ file: file.path, message: read.error });
      continue;
    }
    let before = new Set<string>();
    if (file.status !== 'added' && file.status !== 'untracked') {
      const text = readBefore(changeSet, file.oldPath);
      // An unreadable earlier version: every dependency counts as added.
      if (text !== null) before = new Set(readPythonManifest(file.oldPath, text).entries.map((e) => e.request.name));
    }
    const seen = new Set<string>();
    for (const entry of read.entries) {
      if (before.has(entry.request.name) || seen.has(`${entry.request.name}@${entry.request.spec ?? ''}`)) continue;
      seen.add(`${entry.request.name}@${entry.request.spec ?? ''}`);
      entries.push(entry);
    }
  }
  return { entries, errors };
}
