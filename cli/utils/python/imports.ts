/**
 * Imports of modules that nothing in the repository provides: not the standard
 * library, not a module or package in the repository, and not a package any
 * requirements file, pyproject.toml, Pipfile, setup.py/setup.cfg or conda
 * environment declares. An agent that imports a module it invented (or one
 * that is only installed on its machine) produces code that fails on import.
 *
 * Declared names are read generously (every word in every manifest counts), so
 * the check stays quiet whenever the package might be declared some other way;
 * it is reported as a disclosure, never blocking. Repositories without any
 * Python manifest are not checked.
 */

import childProcess from 'child_process';
import fs from 'fs';
import path from 'path';
import { scanPython, type PyLogicalLine } from '../integrity/py-source.js';
import { isPythonManifest, readPythonManifest } from '../deps/python-dependencies.js';
import { PYTHON_IMPORT_NAMES } from '../deps/pypi.js';
import { PYTHON_STDLIB } from './stdlib.js';
import { pythonIssue, type PythonIssue } from './checks.js';

/** Module name → project, beyond PYTHON_IMPORT_NAMES (common names that differ from the project). */
const EXTRA_IMPORT_NAMES: Readonly<Record<string, string[]>> = {
  bs4: ['beautifulsoup4'],
  mpl_toolkits: ['matplotlib'],
  rest_framework: ['djangorestframework'],
  corsheaders: ['django-cors-headers'],
  debug_toolbar: ['django-debug-toolbar'],
  environ: ['django-environ'],
  crispy_forms: ['django-crispy-forms'],
  allauth: ['django-allauth'],
  storages: ['django-storages'],
  django_filters: ['django-filter'],
  bio: ['biopython'],
  win32con: ['pywin32'],
  win32gui: ['pywin32'],
  pythoncom: ['pywin32'],
  pywintypes: ['pywin32'],
  ipython: ['ipython'],
  lxml: ['lxml'],
  psycopg: ['psycopg', 'psycopg-binary'],
  markdown_it: ['markdown-it-py'],
  google: [],
};

/** Namespace packages shared by many projects: the project cannot be told from the import. */
const NAMESPACES = new Set(['google', 'azure', 'zope', 'jaraco', 'backports', 'sphinxcontrib', 'ruamel', 'opentelemetry']);

/** Tooling that is present wherever Python code is run or tested. */
const ALWAYS_AVAILABLE = new Set(['pip', 'setuptools', 'pkg_resources', 'wheel', 'pytest', '_pytest', 'conftest']);

const EXTRA_MANIFESTS = new Set(['setup.py', 'setup.cfg', 'environment.yml', 'environment.yaml', 'tox.ini', 'noxfile.py', 'hatch.toml', 'pixi.toml']);
const MAX_MANIFEST_BYTES = 1024 * 1024;

const normalize = (name: string): string => name.toLowerCase().replace(/[-_.]+/g, '-');

export interface PythonProject {
  /** Top-level module and package names that exist in the repository. */
  local: Set<string>;
  /** Normalized words from every manifest, and the projects parsed from them. */
  declared: Set<string>;
  manifests: string[];
}

function gitFiles(root: string): string[] {
  try {
    const out = childProcess.execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000, maxBuffer: 64 * 1024 * 1024, windowsHide: true,
    });
    return out.split('\0').filter(Boolean);
  } catch {
    return [];
  }
}

/** What the repository provides and declares, or null when it has no Python manifest to judge against. */
export function loadPythonProject(root: string, files: string[] = gitFiles(root)): PythonProject | null {
  const local = new Set<string>();
  const declared = new Set<string>();
  const manifests: string[] = [];
  for (const file of files) {
    const parts = file.split('/');
    for (const dir of parts.slice(0, -1)) local.add(dir);
    const base = parts[parts.length - 1];
    const stem = base.split('.')[0];
    if (/\.(?:py|pyi|pyx|pxd|so|pyd)$/i.test(base)) local.add(stem);
    if (!isPythonManifest(file) && !EXTRA_MANIFESTS.has(base)) continue;
    let text: string;
    try {
      const abs = path.join(root, file);
      if (fs.statSync(abs).size > MAX_MANIFEST_BYTES) continue;
      text = fs.readFileSync(abs, 'utf8');
    } catch {
      continue;
    }
    manifests.push(file);
    for (const word of text.match(/[A-Za-z0-9][A-Za-z0-9._-]*/g) ?? []) declared.add(normalize(word));
    if (isPythonManifest(file)) {
      for (const entry of readPythonManifest(file, text).entries) declared.add(normalize(entry.request.name));
    }
  }
  return manifests.length > 0 ? { local, declared, manifests } : null;
}

function isDeclared(module: string, project: PythonProject): boolean {
  const lower = module.toLowerCase();
  const n = normalize(module);
  const candidates = new Set([n, ...(EXTRA_IMPORT_NAMES[lower] ?? []).map(normalize)]);
  const mapped = PYTHON_IMPORT_NAMES[lower];
  if (mapped) candidates.add(normalize(mapped));
  for (const c of candidates) {
    if (project.declared.has(c)) return true;
    for (const variant of [`python-${c}`, `py${c}`, `${c}-python`, `${c}py`, `django-${c}`, `flask-${c}`]) {
      if (project.declared.has(variant)) return true;
    }
  }
  // psycopg2 → psycopg2-binary, grpc → grpcio, pdfminer → pdfminer-six
  if (n.length >= 4) for (const d of project.declared) if (d.startsWith(n)) return true;
  return false;
}

/** Enclosing headers make an import optional or platform-specific: try/except ImportError, if TYPE_CHECKING, version checks. */
function isGuarded(lines: PyLogicalLine[], i: number): boolean {
  let indent = lines[i].indent;
  for (let k = i - 1; k >= 0 && indent > 0; k--) {
    if (lines[k].indent >= indent) continue;
    indent = lines[k].indent;
    if (/^(?:try|else)\s*:|^(?:el)?if\b.*\b(?:TYPE_CHECKING|sys\.(?:version_info|platform)|platform\.|os\.name)\b/.test(lines[k].bare)) return true;
  }
  return false;
}

/** Imports in `text` that nothing in the project provides. */
export function undeclaredImports(text: string, project: PythonProject): PythonIssue[] {
  const out: PythonIssue[] = [];
  const { lines } = scanPython(text);
  const seen = new Set<string>();
  for (let i = 0; i < lines.length; i++) {
    const bare = lines[i].bare;
    let modules: string[] = [];
    const from = /^from\s+([A-Za-z_][\w.]*)\s+import\b/.exec(bare);
    const imp = /^import\s+(.+)$/.exec(bare);
    if (from) modules = [from[1]];
    else if (imp) modules = imp[1].split(',').map((s) => s.trim().split(/\s+as\s+/)[0].trim());
    else continue;
    if (isGuarded(lines, i)) continue;
    for (const dotted of modules) {
      const top = dotted.split('.')[0];
      if (!/^[A-Za-z_]\w*$/.test(top) || seen.has(top)) continue;
      if (PYTHON_STDLIB.has(top) || ALWAYS_AVAILABLE.has(top) || NAMESPACES.has(top.toLowerCase())) continue;
      if (project.local.has(top) || isDeclared(top, project)) continue;
      seen.add(top);
      out.push(pythonIssue('undeclared-import', lines[i].line, lines[i].endLine,
        `\`${top}\` is not in the standard library, not a module in this repository, and no dependency file declares a package that provides it (${project.manifests.slice(0, 3).join(', ')}${project.manifests.length > 3 ? ', …' : ''}). The import fails wherever the package is not already installed.`));
    }
  }
  return out;
}
