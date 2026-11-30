/**
 * Clone detection over normalized token streams.
 *
 * Fingerprinting is MOSS-style winnowing (Schleimer, Wilkerson, Aiken 2003):
 * hash every k-token window, and in each run of w consecutive hashes keep the
 * minimum. Any two files sharing a run of at least w + k - 1 identical tokens
 * are guaranteed to share a fingerprint, so with k = 25 and w = 20 every shared
 * run of 44+ tokens is found. The default minimum clone size (50 tokens) is
 * above that bound, so the sampling never hides a reportable clone.
 *
 * A shared fingerprint is only a seed. Seeds are confirmed token by token (a
 * hash collision cannot produce a finding) and extended to the maximal
 * identical region in both directions.
 *
 * Only regions that overlap the change's added lines are reported, against a
 * copy anywhere in the repository.
 */
import type { TokenStream } from './tokenize';

export interface CloneOptions {
  /** Minimum clone length in normalized tokens. */
  minTokens: number;
  /** Minimum distinct lines on which the clone's tokens start (multi-line strings count once), on both sides. */
  minLines: number;
  /** Minimum keywords and operators in the clone, so data tables and lists of literals do not count. */
  minStructural: number;
  /** Minimum share of keywords and operators among the tokens. Off by default: call-heavy imperative code is legitimately low, and list-shaped data is rejected separately. */
  minStructuralRatio: number;
  /** Share of the new region's lines the change must have added (0..1). */
  addedShare: number;
  /**
   * A region whose fingerprints typically occur in at least this many files is
   * an idiom (framework boilerplate such as an ESLint rule's meta block), not a
   * copy worth extracting.
   */
  idiomFiles: number;
}

export const DEFAULT_CLONE_OPTIONS: CloneOptions = { minTokens: 50, minLines: 6, minStructural: 8, minStructuralRatio: 0, addedShare: 0.5, idiomFiles: 5 };

/** A region more than half covered by multi-line strings or templates is text, not code. */
const MAX_LITERAL_LINE_SHARE = 0.5;
/**
 * List elements (and their separators) above this share of the tokens: a list of
 * values (`new Set(['a', 'b', ...])`, `{ 'a': 'x', 'b': 'y' }`), not logic.
 */
const MAX_LIST_TOKEN_SHARE = 0.4;
const LITERALS = new Set(['S', 'N', 'T', 'R']);
const LIST_BEFORE = new Set([',', '[', '{', ':']);
const LIST_AFTER = new Set([',', ']', '}', ':']);

/** New regions in one file at most this many lines apart are reported as one finding. */
const MERGE_GAP_LINES = 2;

const K = 25;
const W = 20;

export interface CloneInput {
  path: string;
  stream: TokenStream;
  /** Lines the change added: a set, 'all' for new files, null for unchanged files. */
  added: Set<number> | 'all' | null;
}

export interface CloneLocation {
  file: string;
  startLine: number;
  endLine: number;
  /** Set when the region is (almost) exactly one function. */
  functionName?: string;
}

export interface CloneFinding {
  /** The new code. */
  location: CloneLocation;
  /** The copy it duplicates (the longest match). */
  match: CloneLocation;
  tokens: number;
  lines: number;
  /** Other places the same new region also duplicates. */
  otherMatches: CloneLocation[];
}

/** Tokens that carry logic: keywords and operators (not brackets and separators). */
const NON_STRUCTURAL = new Set(['I', 'S', 'N', 'T', 'R', 'X', '(', ')', '{', '}', '[', ']', ',', ';', ':', '.', '?.', '...']);

interface Prepared {
  input: CloneInput;
  ids: Int32Array;
  /** Winnowed fingerprints: [hash, position] pairs. */
  fingerprints: Array<[number, number]>;
}

function intern(streams: CloneInput[]): Int32Array[] {
  const table = new Map<string, number>();
  return streams.map(({ stream }) => {
    const ids = new Int32Array(stream.tokens.length);
    stream.tokens.forEach((t, i) => {
      let id = table.get(t);
      if (id === undefined) {
        id = table.size + 1;
        table.set(t, id);
      }
      ids[i] = id;
    });
    return ids;
  });
}

/** Rolling polynomial hashes of every k-token window (32-bit). */
function kgramHashes(ids: Int32Array): Int32Array {
  const n = ids.length - K + 1;
  if (n <= 0) return new Int32Array(0);
  const B = 1000003;
  let power = 1; // B^(K-1)
  for (let i = 0; i < K - 1; i++) power = Math.imul(power, B);
  const out = new Int32Array(n);
  let h = 0;
  for (let i = 0; i < K; i++) h = (Math.imul(h, B) + ids[i]) | 0;
  out[0] = h;
  for (let i = 1; i < n; i++) {
    h = (Math.imul((h - Math.imul(ids[i - 1], power)) | 0, B) + ids[i + K - 1]) | 0;
    out[i] = h;
  }
  return out;
}

/** Winnowing: the rightmost minimum of each window of W hashes, each position once. */
export function winnow(hashes: Int32Array): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  if (hashes.length === 0) return out;
  if (hashes.length <= W) {
    let min = 0;
    for (let i = 1; i < hashes.length; i++) if (hashes[i] <= hashes[min]) min = i;
    out.push([hashes[min], min]);
    return out;
  }
  let last = -1;
  for (let start = 0; start + W <= hashes.length; start++) {
    let min = start;
    for (let i = start + 1; i < start + W; i++) if (hashes[i] <= hashes[min]) min = i;
    if (min !== last) {
      out.push([hashes[min], min]);
      last = min;
    }
  }
  return out;
}

function prepare(inputs: CloneInput[]): Prepared[] {
  const ids = intern(inputs);
  return inputs.map((input, i) => ({ input, ids: ids[i], fingerprints: winnow(kgramHashes(ids[i])) }));
}

function isAdded(added: Set<number> | 'all' | null, line: number): boolean {
  return added === 'all' || (added !== null && added.has(line));
}

interface Region {
  file: number;
  start: number; // token index, inclusive
  end: number; // token index, exclusive
}

function lineSpan(p: Prepared, r: Region): [number, number] {
  return [p.input.stream.lines[r.start], p.input.stream.endLines[r.end - 1]];
}

function functionAt(p: Prepared, r: Region): string | undefined {
  const length = r.end - r.start;
  for (const fn of p.input.stream.functions) {
    const fnLength = fn.end - fn.start;
    const overlap = Math.min(fn.end, r.end) - Math.max(fn.start, r.start);
    // The region is the function, give or take its signature line.
    if (overlap >= 0.9 * fnLength && overlap >= 0.9 * length) return fn.name;
  }
  return undefined;
}

function location(p: Prepared, r: Region): CloneLocation {
  const [startLine, endLine] = lineSpan(p, r);
  const functionName = functionAt(p, r);
  return { file: p.input.path, startLine, endLine, ...(functionName ? { functionName } : {}) };
}

/**
 * Finds regions of changed files that duplicate code elsewhere (or elsewhere
 * in the same file). Files with `added: null` are only searched as copies.
 */
export function detectClones(inputs: CloneInput[], options: CloneOptions = DEFAULT_CLONE_OPTIONS): CloneFinding[] {
  const prepared = prepare(inputs);

  // Index every fingerprint in the repository.
  const index = new Map<number, Array<[number, number]>>();
  prepared.forEach((p, file) => {
    for (const [hash, pos] of p.fingerprints) {
      const list = index.get(hash);
      if (list) list.push([file, pos]);
      else index.set(hash, [[file, pos]]);
    }
  });

  // In how many files each fingerprint occurs: the basis of idiom detection. Only code the
  // change did not touch counts, so pasting a function into several new files cannot make it
  // look like an established idiom. In a whole-repository audit every file counts.
  const established = prepared.some((p) => p.input.added === null) ? (f: number): boolean => prepared[f].input.added === null : (): boolean => true;
  const fileCount = new Map<number, number>();
  for (const [hash, list] of index) fileCount.set(hash, new Set(list.filter(([f]) => established(f)).map(([f]) => f)).size);

  const seen = new Set<string>();
  const pairs: Array<{ a: Region; b: Region }> = [];

  prepared.forEach((pa, fa) => {
    const { added } = pa.input;
    if (added === null) return;
    const A = pa.ids;
    const linesA = pa.input.stream.lines;
    const endLinesA = pa.input.stream.endLines;
    for (const [hash, pos] of pa.fingerprints) {
      // Only seeds touching added lines can start a reportable region.
      let touches = false;
      for (let i = pos; i < pos + K && !touches; i++) touches = isAdded(added, linesA[i]) || isAdded(added, endLinesA[i]);
      if (!touches) continue;
      for (const [fb, qos] of index.get(hash) ?? []) {
        if (fb === fa && qos === pos) continue;
        const B = prepared[fb].ids;
        // Confirm the seed: hashes can collide.
        let equal = true;
        for (let i = 0; i < K && equal; i++) equal = A[pos + i] === B[qos + i];
        if (!equal) continue;
        const sameFile = fa === fb;
        if (sameFile && Math.abs(pos - qos) < K) continue; // a region overlapping itself (repetitive code)

        // Extend to the maximal identical region.
        let a0 = pos;
        let b0 = qos;
        while (a0 > 0 && b0 > 0 && A[a0 - 1] === B[b0 - 1]) {
          a0--;
          b0--;
        }
        let a1 = pos + K;
        let b1 = qos + K;
        while (a1 < A.length && b1 < B.length && A[a1] === B[b1]) {
          a1++;
          b1++;
        }
        // In one file both copies have the same length at offset `gap`; they overlap when
        // the length exceeds the gap (periodic code). Trim both to the gap: two disjoint copies.
        if (sameFile) {
          const gap = Math.abs(b0 - a0);
          if (a1 - a0 > gap) {
            a1 = a0 + gap;
            b1 = b0 + gap;
          }
        }
        const key = `${fa}:${a0}:${a1}|${fb}:${b0}:${b1}`;
        const mirror = `${fb}:${b0}:${b1}|${fa}:${a0}:${a1}`;
        if (seen.has(key) || seen.has(mirror)) continue;
        seen.add(key);
        pairs.push({ a: { file: fa, start: a0, end: a1 }, b: { file: fb, start: b0, end: b1 } });
      }
    }
  });

  // Filter: size, logic content, and how much of the new side the change added.
  const qualifies = (r: Region): boolean => {
    const p = prepared[r.file];
    const length = r.end - r.start;
    if (length < options.minTokens) return false;
    // Distinct lines where tokens start: a 100-line template literal is one line of code.
    const codeLines = new Set<number>();
    for (let i = r.start; i < r.end; i++) codeLines.add(p.input.stream.lines[i]);
    if (codeLines.size < options.minLines) return false;
    const tokens = p.input.stream.tokens;
    let structural = 0;
    let listElements = 0;
    for (let i = r.start; i < r.end; i++) {
      const t = tokens[i];
      if (!NON_STRUCTURAL.has(t)) structural++;
      // A literal between list separators is a list element; `fn('a', 'b')` arguments are not.
      if (LITERALS.has(t) && LIST_BEFORE.has(tokens[i - 1]) && LIST_AFTER.has(tokens[i + 1])) listElements++;
    }
    if (structural < options.minStructural || structural / length < options.minStructuralRatio) return false;
    if ((2 * listElements) / length > MAX_LIST_TOKEN_SHARE) return false; // each element plus its separator
    // Text, not code: most of the region's lines are inside multi-line strings or templates.
    const { lines, endLines } = p.input.stream;
    const [startLine, endLine] = lineSpan(p, r);
    const literalLines = new Set<number>();
    for (let i = r.start; i < r.end; i++) {
      if (endLines[i] > lines[i]) for (let l = lines[i]; l <= endLines[i]; l++) literalLines.add(l);
    }
    if (literalLines.size / (endLine - startLine + 1) > MAX_LITERAL_LINE_SHARE) return false;
    return true;
  };
  /** Median number of files sharing the region's fingerprints; high means boilerplate every file has. */
  const isIdiom = (r: Region): boolean => {
    const counts: number[] = [];
    for (const [hash, pos] of prepared[r.file].fingerprints) {
      if (pos >= r.start && pos + K <= r.end) counts.push(fileCount.get(hash) ?? 1);
    }
    if (counts.length === 0) return false;
    counts.sort((x, y) => x - y);
    return counts[Math.floor(counts.length / 2)] >= options.idiomFiles;
  };
  const addedShare = (r: Region): number => {
    const p = prepared[r.file];
    if (p.input.added === 'all') return 1;
    if (p.input.added === null) return 0;
    const lines = new Set<number>();
    for (let i = r.start; i < r.end; i++) lines.add(p.input.stream.lines[i]);
    let addedLines = 0;
    for (const line of lines) if (p.input.added.has(line)) addedLines++;
    return addedLines / lines.size;
  };

  interface Candidate { neu: Region; old: Region; tokens: number }
  const candidates: Candidate[] = [];
  const reported = new Set<string>();
  for (const { a, b } of pairs) {
    // Both copies must be meaningful code, not just the one being reported, and not a shared
    // idiom. A whole function copied whole is always worth reporting, however common its parts.
    if (!qualifies(a) || !qualifies(b)) continue;
    const wholeFunction = functionAt(prepared[a.file], a) !== undefined && functionAt(prepared[b.file], b) !== undefined;
    if (!wholeFunction && isIdiom(a)) continue;
    const aNew = addedShare(a) >= options.addedShare;
    const bNew = addedShare(b) >= options.addedShare;
    if (!aNew && !bNew) continue;
    // When both copies are new, report the pair once, at the later location.
    const [neu, old] = aNew && bNew
      ? (prepared[a.file].input.path > prepared[b.file].input.path || (a.file === b.file && a.start > b.start) ? [a, b] : [b, a])
      : aNew ? [a, b] : [b, a];
    const key = `${neu.file}:${neu.start}:${neu.end}|${old.file}:${old.start}:${old.end}`;
    if (reported.has(key)) continue;
    reported.add(key);
    candidates.push({ neu, old, tokens: neu.end - neu.start });
  }

  // Group new regions: one finding per region of new code, the longest match first. Regions are
  // the same region only when they mostly overlap; a few shared boundary tokens (code that
  // continues identically past a copied function) do not make two clones one.
  const sameRegion = (x: Region, y: Region): boolean => {
    if (x.file !== y.file) return false;
    const overlap = Math.min(x.end, y.end) - Math.max(x.start, y.start);
    return overlap > 0 && overlap >= 0.5 * Math.min(x.end - x.start, y.end - y.start);
  };
  candidates.sort((x, y) => x.neu.file - y.neu.file || y.tokens - x.tokens || x.neu.start - y.neu.start);
  const groups: Array<{ neu: Region; old: Region; tokens: number; others: Region[] }> = [];
  for (const c of candidates) {
    const owner = groups.find((g) => sameRegion(g.neu, c.neu));
    if (owner) owner.others.push(c.old);
    else groups.push({ neu: c.neu, old: c.old, tokens: c.tokens, others: [] });
  }
  groups.sort((x, y) => x.neu.file - y.neu.file || x.neu.start - y.neu.start);

  // One copied block can match as two adjacent regions when an edit splits it: adjacent new
  // regions that copy adjacent code in the same file are one finding. Adjacent regions that copy
  // different code stay separate findings.
  const merged: typeof groups = [];
  for (const g of groups) {
    const prev = merged[merged.length - 1];
    const gapLines = (x: Region, y: Region): number => lineSpan(prepared[y.file], y)[0] - lineSpan(prepared[x.file], x)[1];
    if (
      // Both copies move forward together; their edges may share a line or a few tokens.
      prev && prev.neu.file === g.neu.file && prev.old.file === g.old.file && g.old.start > prev.old.start && g.neu.start > prev.neu.start &&
      gapLines(prev.neu, g.neu) <= MERGE_GAP_LINES && gapLines(prev.old, g.old) <= MERGE_GAP_LINES
    ) {
      prev.neu = { file: prev.neu.file, start: prev.neu.start, end: Math.max(prev.neu.end, g.neu.end) };
      prev.old = { file: prev.old.file, start: prev.old.start, end: Math.max(prev.old.end, g.old.end) };
      prev.tokens = prev.neu.end - prev.neu.start;
      prev.others.push(...g.others);
    } else {
      merged.push({ ...g, others: [...g.others] });
    }
  }

  const findings: CloneFinding[] = merged.map((g) => {
    const loc = location(prepared[g.neu.file], g.neu);
    const match = location(prepared[g.old.file], g.old);
    const otherMatches: CloneLocation[] = [];
    for (const other of g.others.map((r) => location(prepared[r.file], r))) {
      const same = (l: CloneLocation): boolean => l.file === other.file && l.startLine === other.startLine;
      if (!same(match) && !otherMatches.some(same)) otherMatches.push(other);
    }
    return { location: loc, match, tokens: g.tokens, lines: loc.endLine - loc.startLine + 1, otherMatches };
  });
  return findings.sort((x, y) => x.location.file.localeCompare(y.location.file) || x.location.startLine - y.location.startLine);
}
