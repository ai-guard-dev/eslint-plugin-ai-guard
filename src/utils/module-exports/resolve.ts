/**
 * Resolves an import specifier to the files that can provide it, offline.
 *
 * Follows Node's package `exports` algorithm (subpath keys, `*` patterns,
 * nested conditions, `null` targets), but instead of picking one condition it
 * collects the targets of every standard runtime condition. Which one a given
 * toolchain picks is unknowable from the import alone, so an export is only
 * "missing" when it is missing from all of them. Type targets (`types`) are
 * collected separately.
 */
import fs from 'fs';
import path from 'path';

/** Conditions a real toolchain may select at runtime. Custom ones (`@zod/source`, `development`-only builds of sources) are ignored. */
const RUNTIME_CONDITIONS = new Set([
  'import', 'require', 'module', 'node', 'node-addons', 'default', 'browser', 'worker', 'deno', 'bun',
  'react-native', 'edge-light', 'workerd', 'worklet', 'electron', 'development', 'production', 'react-server',
  'module-sync', 'esm', 'cjs', 'commonjs',
]);
const TYPE_CONDITIONS = new Set(['types', 'typings']);

export interface PackageInfo {
  name: string;
  dir: string;
  /** The directory whose node_modules holds the package: the project or workspace root that installed it. */
  root: string;
  version: string;
  json: Record<string, unknown>;
}

export interface Resolution {
  pkg: PackageInfo;
  /** The subpath inside the package: '.' or './sub/path'. */
  subpath: string;
  /** Files a runtime may load. Empty with `exported: true` for a types-only subpath. */
  runtime: string[];
  /** Declaration files from `types` conditions, `types`/`typings` fields and siblings of runtime files. */
  types: string[];
  /**
   * False when the package has an `exports` map that does not export this
   * subpath (ERR_PACKAGE_PATH_NOT_EXPORTED), or has no `exports` and no file
   * matches. Null when it cannot be decided.
   */
  exported: boolean | null;
  /** Something in the map could not be followed; the file lists may be partial. */
  partial: boolean;
}

// ─── Reading (cached by mtime) ────────────────────────────────────────────────

const jsonCache = new Map<string, { mtimeMs: number; value: Record<string, unknown> | null }>();

export function readPackageJson(file: string): Record<string, unknown> | null {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(file);
  } catch {
    return null;
  }
  const cached = jsonCache.get(file);
  if (cached && cached.mtimeMs === stat.mtimeMs) return cached.value;
  let value: Record<string, unknown> | null = null;
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) value = parsed as Record<string, unknown>;
  } catch {
    value = null;
  }
  jsonCache.set(file, { mtimeMs: stat.mtimeMs, value });
  return value;
}

export function isFile(file: string): boolean {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

// ─── Specifiers ───────────────────────────────────────────────────────────────

/** `@scope/name/sub` -> { name: '@scope/name', subpath: './sub' }; null for relative, absolute and URL specifiers. */
export function splitSpecifier(specifier: string): { name: string; subpath: string } | null {
  if (!specifier || specifier.startsWith('.') || specifier.startsWith('/') || /^[a-z][a-z0-9+.-]*:/i.test(specifier) || specifier.startsWith('#')) {
    return null;
  }
  const parts = specifier.split('/');
  const nameLength = specifier.startsWith('@') ? 2 : 1;
  if (parts.length < nameLength || parts.slice(0, nameLength).some((p) => p === '')) return null;
  const name = parts.slice(0, nameLength).join('/');
  const rest = parts.slice(nameLength).join('/');
  return { name, subpath: rest ? `./${rest}` : '.' };
}

/** The installed copy of `name` that `fromDir` would load: nearest `node_modules/<name>` walking up. */
export function findPackage(name: string, fromDir: string): PackageInfo | null {
  for (let dir = fromDir; ; dir = path.dirname(dir)) {
    if (path.basename(dir) !== 'node_modules') {
      const candidate = path.join(dir, 'node_modules', name);
      const json = readPackageJson(path.join(candidate, 'package.json'));
      if (json) {
        let real = candidate;
        try {
          real = fs.realpathSync(candidate);
        } catch {
          // keep the link path
        }
        return { name, dir: real, root: dir, version: typeof json.version === 'string' ? json.version : '', json };
      }
    }
    if (path.dirname(dir) === dir) return null;
  }
}

// ─── exports map ──────────────────────────────────────────────────────────────

interface Targets {
  runtime: string[];
  types: string[];
  partial: boolean;
}

/**
 * Collects the targets of an exports-map value. `inTypes` marks branches under
 * a `types` condition. `*` in targets is replaced with `match`.
 */
function collectTargets(value: unknown, match: string | null, inTypes: boolean, out: Targets): void {
  if (value === null) return; // explicitly not exported under this condition
  if (typeof value === 'string') {
    if (!value.startsWith('./')) {
      out.partial = true; // bare or absolute targets are invalid in exports
      return;
    }
    const target = match === null ? value : value.split('*').join(match);
    (inTypes || /\.d\.[cm]?ts$/.test(target) ? out.types : out.runtime).push(target);
    return;
  }
  if (Array.isArray(value)) {
    // Fallback arrays: any entry may be the one used.
    for (const item of value) collectTargets(item, match, inTypes, out);
    return;
  }
  if (value && typeof value === 'object') {
    for (const [condition, nested] of Object.entries(value as Record<string, unknown>)) {
      if (TYPE_CONDITIONS.has(condition)) collectTargets(nested, match, true, out);
      else if (RUNTIME_CONDITIONS.has(condition)) collectTargets(nested, match, inTypes, out);
      // Custom conditions are not selected by standard toolchains.
    }
    return;
  }
  out.partial = true;
}

/** Whether the object is a conditions object (`{ import, require }`) rather than a subpath map (`{ ".": ... }`). */
function isConditionsObject(exportsField: Record<string, unknown>): boolean {
  return Object.keys(exportsField).every((key) => !key.startsWith('.'));
}

/**
 * Resolves `subpath` against an exports field. Null when the subpath is not
 * exported; Targets otherwise. Follows Node's PACKAGE_EXPORTS_RESOLVE: exact
 * keys first, then the longest matching `*` pattern.
 */
function resolveExports(exportsField: unknown, subpath: string): Targets | null {
  const out: Targets = { runtime: [], types: [], partial: false };
  if (typeof exportsField === 'string' || Array.isArray(exportsField) || (exportsField && typeof exportsField === 'object' && isConditionsObject(exportsField as Record<string, unknown>))) {
    if (subpath !== '.') return null;
    collectTargets(exportsField, null, false, out);
    return out;
  }
  if (!exportsField || typeof exportsField !== 'object') return null;
  const map = exportsField as Record<string, unknown>;

  if (Object.prototype.hasOwnProperty.call(map, subpath) && !subpath.includes('*')) {
    if (map[subpath] === null) return null;
    collectTargets(map[subpath], null, false, out);
    return out;
  }

  let best: { key: string; match: string } | null = null;
  for (const key of Object.keys(map)) {
    const star = key.indexOf('*');
    if (star === -1 || key.indexOf('*', star + 1) !== -1) continue;
    const prefix = key.slice(0, star);
    const suffix = key.slice(star + 1);
    if (!subpath.startsWith(prefix) || subpath === prefix) continue;
    if (suffix && (!subpath.endsWith(suffix) || subpath.length < key.length)) continue;
    // Node's PATTERN_KEY_COMPARE: longer prefix wins, then longer key.
    if (!best || prefix.length > best.key.indexOf('*') || (prefix.length === best.key.indexOf('*') && key.length > best.key.length)) {
      best = { key, match: subpath.slice(prefix.length, subpath.length - suffix.length) };
    }
  }
  if (best) {
    if (map[best.key] === null) return null;
    collectTargets(map[best.key], best.match, false, out);
    return out;
  }

  // Legacy folder mappings ("./features/": "./src/features/") are deprecated but still honored by some tools.
  if (Object.keys(map).some((key) => key.endsWith('/') && subpath.startsWith(key))) {
    return { runtime: [], types: [], partial: true };
  }
  return null;
}

// ─── Files ────────────────────────────────────────────────────────────────────

const RUNTIME_EXTENSIONS = ['.js', '.mjs', '.cjs', '.json', '.node'];

/** Node/bundler-style file resolution for packages without `exports`: exact, extensions, then directory. */
function resolveFile(base: string, seen: Set<string> = new Set()): string | null {
  if (isFile(base)) return base;
  for (const ext of RUNTIME_EXTENSIONS) if (isFile(base + ext)) return base + ext;
  // A directory's own main may point back at itself ("main": "." or "./"); visit each directory once.
  const dir = path.resolve(base);
  if (seen.has(dir)) return null;
  seen.add(dir);
  const json = readPackageJson(path.join(base, 'package.json'));
  for (const field of ['main', 'module']) {
    const value = json?.[field];
    if (typeof value === 'string') {
      const found = resolveFile(path.join(base, value), seen);
      if (found) return found;
    }
  }
  for (const ext of RUNTIME_EXTENSIONS) {
    const index = path.join(base, `index${ext}`);
    if (isFile(index)) return index;
  }
  return null;
}

/** Declaration file next to a runtime file: x.js -> x.d.ts, x.mjs -> x.d.mts, x.cjs -> x.d.cts. */
export function siblingDeclaration(file: string): string | null {
  const candidates: string[] = [];
  const m = /^(.*?)(\.[cm]?js)?$/.exec(file);
  const stem = m ? m[1] : file;
  const ext = m?.[2] ?? '';
  if (ext === '.mjs') candidates.push(`${stem}.d.mts`);
  if (ext === '.cjs') candidates.push(`${stem}.d.cts`);
  candidates.push(`${stem}.d.ts`);
  if (!ext) candidates.push(path.join(file, 'index.d.ts'));
  return candidates.find(isFile) ?? null;
}

function uniqueExisting(dir: string, relative: string[]): string[] {
  const out = new Set<string>();
  for (const rel of relative) {
    const abs = path.resolve(dir, rel);
    if (isFile(abs)) out.add(abs);
  }
  return [...out];
}

/**
 * Resolves a bare specifier from `fromDir`. Null when the package is not
 * installed (no-undeclared-import reports that case).
 */
export function resolveSpecifier(specifier: string, fromDir: string): Resolution | null {
  const split = splitSpecifier(specifier);
  if (!split) return null;
  const pkg = findPackage(split.name, fromDir);
  if (!pkg) return null;
  const { subpath } = split;

  if (pkg.json.exports !== undefined) {
    const targets = resolveExports(pkg.json.exports, subpath);
    if (!targets) return { pkg, subpath, runtime: [], types: [], exported: false, partial: false };
    const runtime = uniqueExisting(pkg.dir, targets.runtime);
    const types = uniqueExisting(pkg.dir, targets.types);
    for (const file of runtime) {
      const sibling = siblingDeclaration(file);
      if (sibling && !types.includes(sibling)) types.push(sibling);
    }
    if (subpath === '.') addTypesField(pkg, types);
    // A runtime target listed in the map but missing on disk: its exports are unknown.
    const listedRuntime = new Set(targets.runtime.map((t) => path.resolve(pkg.dir, t)));
    const missingRuntime = [...listedRuntime].some((t) => !isFile(t));
    return { pkg, subpath, runtime, types, exported: true, partial: targets.partial || missingRuntime };
  }

  // No exports map: main/module/browser for the root, file lookup for subpaths.
  const runtime: string[] = [];
  if (subpath === '.') {
    // A missing `main` means index.js for Node, whatever `module` or `browser` say.
    const main = typeof pkg.json.main === 'string' ? pkg.json.main : 'index';
    for (const value of [main, pkg.json.module, pkg.json.browser]) {
      if (typeof value !== 'string') continue; // an object `browser` field remaps files; it adds no entry
      const found = resolveFile(path.join(pkg.dir, value));
      if (found) runtime.push(found);
    }
  } else {
    const found = resolveFile(path.join(pkg.dir, subpath));
    if (found) runtime.push(found);
  }
  const unique = [...new Set(runtime)];
  const types: string[] = [];
  for (const file of unique) {
    const sibling = siblingDeclaration(file);
    if (sibling) types.push(sibling);
  }
  if (subpath === '.') addTypesField(pkg, types);
  else {
    const direct = siblingDeclaration(path.join(pkg.dir, subpath));
    if (direct && !types.includes(direct)) types.push(direct);
  }
  // typesVersions remaps declaration lookups per TypeScript version; follow only the identity mapping.
  const partial = pkg.json.typesVersions !== undefined;
  const exported = unique.length > 0 || types.length > 0 ? true : subpath === '.' ? null : false;
  return { pkg, subpath, runtime: unique, types: [...new Set(types)], exported, partial };
}

function addTypesField(pkg: PackageInfo, types: string[]): void {
  for (const field of ['types', 'typings']) {
    const value = pkg.json[field];
    if (typeof value !== 'string') continue;
    const abs = path.resolve(pkg.dir, value);
    const file = isFile(abs) ? abs : siblingDeclaration(abs);
    if (file && !types.includes(file)) types.push(file);
  }
}

/** `@types/<name>` for packages without their own declarations (`@scope/x` -> `@types/scope__x`). */
export function definitelyTypedName(name: string): string {
  return `@types/${name.startsWith('@') ? name.slice(1).replace('/', '__') : name}`;
}
