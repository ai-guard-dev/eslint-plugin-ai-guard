/**
 * Module augmentation lookup. `declare module 'pkg' { export interface X {} }`
 * adds type exports to a package from outside it: from the project's own
 * TypeScript files, or from another installed package (vitest augments
 * @vitest/expect). A package's type exports are only complete when nothing
 * augments it, so this answers "could anything add names to pkg's types?".
 *
 * Over-approximates on purpose: an augmentation counts whether or not the
 * augmenting file is part of a given compilation.
 */
import fs from 'fs';
import path from 'path';
import { readPackageJson } from './resolve';

const DECLARE_MODULE = /declare\s+module\s+(['"])([^'"\n]+)\1/g;
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'out', 'coverage', '.next', '.nuxt', '.turbo', '.cache', '.output', '.vercel']);
const MAX_FILES = 20000;
const MAX_FILE_BYTES = 1024 * 1024;
const TTL_MS = 30_000;

function collectDeclaredModules(text: string, into: Set<string>): void {
  if (!text.includes('declare')) return;
  DECLARE_MODULE.lastIndex = 0;
  for (let m = DECLARE_MODULE.exec(text); m; m = DECLARE_MODULE.exec(text)) into.add(m[2]);
}

/**
 * Walks `dir` for files matching `accept`; null when the cap is hit. In a
 * project, build and dependency folders are skipped; in an installed package
 * only nested node_modules are (its declarations usually live in dist/).
 */
function walkFiles(dir: string, accept: (name: string) => boolean, kind: 'project' | 'package', limit = MAX_FILES): string[] | null {
  const out: string[] = [];
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || (kind === 'project' && SKIP_DIRS.has(entry.name))) continue;
        stack.push(path.join(current, entry.name));
      } else if (entry.isFile() && accept(entry.name)) {
        out.push(path.join(current, entry.name));
        if (out.length > limit) return null;
      }
    }
  }
  return out;
}

function readSmall(file: string): string | null {
  try {
    if (fs.statSync(file).size > MAX_FILE_BYTES) return null;
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

// ─── The project's own files ──────────────────────────────────────────────────

const projectCache = new Map<string, { at: number; modules: Set<string> | null }>();
/** Per-file results, so a re-scan only reads files whose mtime changed. */
const projectFileCache = new Map<string, { mtimeMs: number; modules: string[] }>();

/** Module names the project's TypeScript files augment; null when the project is too large to scan (treat everything as augmented). */
function projectAugmentations(projectRoot: string): Set<string> | null {
  const hit = projectCache.get(projectRoot);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.modules;
  const files = walkFiles(projectRoot, (name) => /\.(?:d\.)?[cm]?tsx?$/.test(name), 'project');
  let modules: Set<string> | null = null;
  if (files) {
    modules = new Set();
    for (const file of files) {
      let mtimeMs: number;
      try {
        mtimeMs = fs.statSync(file).mtimeMs;
      } catch {
        continue;
      }
      let entry = projectFileCache.get(file);
      if (!entry || entry.mtimeMs !== mtimeMs) {
        const found = new Set<string>();
        const text = readSmall(file);
        if (text) collectDeclaredModules(text, found);
        entry = { mtimeMs, modules: [...found] };
        projectFileCache.set(file, entry);
      }
      for (const m of entry.modules) modules.add(m);
    }
  }
  projectCache.set(projectRoot, { at: Date.now(), modules });
  return modules;
}

// ─── Installed packages that depend on the target ─────────────────────────────

const dependentsCache = new Map<string, { at: number; index: Map<string, string[]> }>();

/** dependency name -> directories of installed packages that list it (dependencies, peer, optional). */
function dependentsIndex(nodeModules: string): Map<string, string[]> {
  const hit = dependentsCache.get(nodeModules);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.index;
  const index = new Map<string, string[]>();
  const addPackage = (dir: string): void => {
    const json = readPackageJson(path.join(dir, 'package.json'));
    if (!json) return;
    for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
      const deps = json[field];
      if (!deps || typeof deps !== 'object') continue;
      for (const dep of Object.keys(deps as Record<string, unknown>)) {
        const list = index.get(dep) ?? [];
        list.push(dir);
        index.set(dep, list);
      }
    }
  };
  let entries: string[] = [];
  try {
    entries = fs.readdirSync(nodeModules);
  } catch {
    // no node_modules
  }
  for (const entry of entries) {
    if (entry.startsWith('.')) continue;
    const dir = path.join(nodeModules, entry);
    if (entry.startsWith('@')) {
      let scoped: string[] = [];
      try {
        scoped = fs.readdirSync(dir);
      } catch {
        continue;
      }
      for (const sub of scoped) addPackage(path.join(dir, sub));
    } else addPackage(dir);
  }
  dependentsCache.set(nodeModules, { at: Date.now(), index });
  return index;
}

const packageCache = new Map<string, Set<string> | null>();

/** Module names a package's declaration files augment; null when it has too many files to scan. */
function packageAugmentations(dir: string): Set<string> | null {
  if (packageCache.has(dir)) return packageCache.get(dir)!;
  const files = walkFiles(dir, (name) => /\.d\.[cm]?ts$/.test(name), 'package', 2000);
  let modules: Set<string> | null = null;
  if (files) {
    modules = new Set();
    for (const file of files) {
      const text = readSmall(file);
      if (text) collectDeclaredModules(text, modules);
    }
  }
  packageCache.set(dir, modules);
  return modules;
}

export function clearAugmentationCache(): void {
  projectCache.clear();
  projectFileCache.clear();
  dependentsCache.clear();
  packageCache.clear();
}

/**
 * Whether anything could augment `specifier`'s type exports. `installRoot` is
 * the directory whose node_modules holds the package (the project or
 * workspace root that installed it).
 */
export function findAugmentation(specifier: string, packageName: string, installRoot: string): string | null {
  const project = projectAugmentations(installRoot);
  if (project === null) return 'the project has too many TypeScript files to check for module augmentations';
  if (project.has(specifier) || project.has(packageName)) return `the project augments "${project.has(specifier) ? specifier : packageName}"`;

  const dependents = dependentsIndex(path.join(installRoot, 'node_modules')).get(packageName) ?? [];
  for (const dir of dependents) {
    const modules = packageAugmentations(dir);
    if (modules === null) return `${path.basename(dir)} has too many declaration files to check for augmentations`;
    if (modules.has(specifier) || modules.has(packageName)) return `${path.basename(dir)} augments "${packageName}"`;
  }
  return null;
}
