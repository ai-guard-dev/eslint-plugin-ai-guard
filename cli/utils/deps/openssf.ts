/**
 * openssf.ts — OpenSSF data for package checks.
 *
 *   OSV (api.osv.dev)   known-malicious: the version is listed as malware, by
 *                       the OpenSSF Malicious Packages project (MAL- ids) or a
 *                       GitHub malware advisory (CWE-506). Blocks.
 *                       known-vulnerability: the version has published
 *                       vulnerabilities. Warns.
 *   deps.dev            The OpenSSF Scorecard score of the package's source
 *                       repository, for packages outside the popular list.
 *                       Reported as a fact, never as a finding.
 *
 * These are the checks the OpenSSF "Concise Guide for Evaluating Open Source
 * Software" asks for. Lookups that fail never block: OSV failures are reported
 * through onError and the package keeps its registry verdict.
 *
 * AI_GUARD_OPENSSF=off turns the lookups off (air-gapped machines, tests).
 * AI_GUARD_OSV_URL and AI_GUARD_DEPSDEV_URL point them at mirrors.
 */

import { PKG_VERSION } from '../version.js';
import { FACT_DEP_CHECKS, type DepFinding, type PackageAssessment, type PackageFacts } from './assess.js';
import { DEPENDENCY_CHECKS } from '../check-catalog.js';
import { rangeIncludes } from './package-spec.js';

export interface OpenSsfEndpoints {
  osv: string;
  depsDev: string;
}

export const OPENSSF_ENDPOINTS: OpenSsfEndpoints = {
  osv: 'https://api.osv.dev',
  depsDev: 'https://api.deps.dev',
};

export interface OpenSsfClientOptions {
  endpoints?: OpenSsfEndpoints;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  /** Advisory documents fetched per run, to tell malware from ordinary vulnerabilities. */
  maxDetails?: number;
  /** Scorecard lookups per run (each is two requests). */
  maxScorecards?: number;
}

export interface OsvQuery {
  ecosystem: 'npm' | 'PyPI';
  name: string;
  version: string;
}

interface AdvisoryDetails {
  summary: string;
  malicious: boolean;
  withdrawn: boolean;
}

export type Scorecard = NonNullable<PackageFacts['scorecard']>;

const USER_AGENT = `ai-guard/${PKG_VERSION} (+https://github.com/ai-guard-dev/eslint-plugin-ai-guard)`;
/**
 * Malware advisories without a CWE: "crossenv is malware", "Malicious code in x".
 * Not a bare "malicious": ordinary advisories say "via malicious URLs".
 */
const MALWARE_SUMMARY = /\bis malware\b|^(embedded\s+)?malicious (code|package|version)\b/i;
/** OSV accepts up to 1,000 queries per batch. */
const BATCH_SIZE = 1000;

export class OpenSsfClient {
  private readonly endpoints: OpenSsfEndpoints;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  readonly maxDetails: number;
  readonly maxScorecards: number;
  private readonly details = new Map<string, Promise<AdvisoryDetails | null>>();

  constructor(options: OpenSsfClientOptions = {}) {
    this.endpoints = options.endpoints ?? OPENSSF_ENDPOINTS;
    this.timeoutMs = options.timeoutMs ?? 5000;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.maxDetails = options.maxDetails ?? 40;
    this.maxScorecards = options.maxScorecards ?? 25;
  }

  /** Parsed JSON body (unvalidated: callers narrow every field), or null on 404. */
  private async getJson(url: string, init: RequestInit = {}): Promise<unknown> {
    const res = await this.fetchImpl(url, {
      ...init,
      headers: { 'user-agent': USER_AGENT, accept: 'application/json', ...(init.body ? { 'content-type': 'application/json' } : {}) },
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`${new URL(url).host} answered HTTP ${res.status}`);
    const body: unknown = await res.json();
    return body;
  }

  /** Advisory ids affecting each queried version, in query order. */
  async queryBatch(queries: OsvQuery[]): Promise<string[][]> {
    const out: string[][] = [];
    for (let i = 0; i < queries.length; i += BATCH_SIZE) {
      const chunk = queries.slice(i, i + BATCH_SIZE);
      const body = { queries: chunk.map((q) => ({ package: { name: q.name, ecosystem: q.ecosystem }, version: q.version })) };
      const results = list(obj(await this.getJson(`${this.endpoints.osv}/v1/querybatch`, { method: 'POST', body: JSON.stringify(body) })).results);
      for (let j = 0; j < chunk.length; j++) {
        const ids = list(obj(results[j]).vulns).map((v) => obj(v).id).filter((id): id is string => typeof id === 'string');
        out.push([...new Set(ids)]);
      }
    }
    return out;
  }

  /** Summary and malware classification of one advisory; null when it cannot be read. */
  advisory(id: string): Promise<AdvisoryDetails | null> {
    let pending = this.details.get(id);
    if (!pending) {
      pending = this.getJson(`${this.endpoints.osv}/v1/vulns/${encodeURIComponent(id)}`)
        .then((raw) => {
          if (raw === null) return null;
          const v = obj(raw);
          const summary = typeof v.summary === 'string' ? v.summary : '';
          const cwes = list(obj(v.database_specific).cwe_ids).map(String);
          return {
            summary,
            malicious: cwes.includes('CWE-506') || MALWARE_SUMMARY.test(summary),
            withdrawn: typeof v.withdrawn === 'string' && v.withdrawn !== '',
          };
        })
        .catch(() => null);
      this.details.set(id, pending);
    }
    return pending;
  }

  /** Scorecard of the version's source repository, from deps.dev; null when there is none. */
  async scorecard(ecosystem: 'npm' | 'pypi', name: string, version: string): Promise<Scorecard | null> {
    const base = `${this.endpoints.depsDev}/v3/systems/${ecosystem}/packages/${encodeURIComponent(name)}/versions/${encodeURIComponent(version)}`;
    const related = list(obj(await this.getJson(base)).relatedProjects).map(obj);
    const project = obj(related.find((p) => p.relationType === 'SOURCE_REPO')?.projectKey).id;
    if (typeof project !== 'string' || project === '') return null;
    const card = obj(obj(await this.getJson(`${this.endpoints.depsDev}/v3/projects/${encodeURIComponent(project)}`)).scorecard);
    if (typeof card.overallScore !== 'number') return null;
    const date = typeof card.date === 'string' ? card.date.slice(0, 10) : null;
    return { score: card.overallScore, project, date };
  }
}

function obj(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** The default client, or null when AI_GUARD_OPENSSF turns the lookups off. */
export function openSsfFromEnv(env: NodeJS.ProcessEnv = process.env, options: Omit<OpenSsfClientOptions, 'endpoints'> = {}): OpenSsfClient | null {
  if (/^(0|off|false|no)$/i.test(env.AI_GUARD_OPENSSF ?? '')) return null;
  return new OpenSsfClient({
    ...options,
    endpoints: {
      osv: (env.AI_GUARD_OSV_URL || OPENSSF_ENDPOINTS.osv).replace(/\/+$/, ''),
      depsDev: (env.AI_GUARD_DEPSDEV_URL || OPENSSF_ENDPOINTS.depsDev).replace(/\/+$/, ''),
    },
  });
}

export interface AddOpenSsfOptions {
  /** Called once when OSV cannot be reached. */
  onError?: (message: string) => void;
  /** Look up Scorecard scores (default true; the install hook turns it off for speed). */
  scorecards?: boolean;
}

function eligible(a: PackageAssessment): a is PackageAssessment & { facts: PackageFacts & { version: string } } {
  if (a.verdict === 'skipped' || a.verdict === 'unchecked') return false;
  if (!a.facts?.version) return false;
  // Popular npm packages are looked up at `latest`; when the declared range excludes it
  // (`"next": "^14"`), that is not the version that installs, so there is nothing to look up.
  if (ecosystemOf(a) === 'npm' && rangeIncludes(a.request.spec ?? null, a.facts.version) === false) return false;
  return !a.findings.some((f) => FACT_DEP_CHECKS.has(f.check));
}

function ecosystemOf(a: PackageAssessment): 'npm' | 'pypi' {
  return a.request.ecosystem === 'pypi' ? 'pypi' : 'npm';
}

function label(a: PackageAssessment & { facts: { version: string } }): string {
  return ecosystemOf(a) === 'pypi' ? `${a.request.name}==${a.facts.version}` : `${a.request.name}@${a.facts.version}`;
}

function listIds(ids: string[], max = 3): string {
  const shown = ids.slice(0, max).join(', ');
  return ids.length > max ? `${shown} and ${ids.length - max} more` : shown;
}

function makeFinding(check: 'known-malicious' | 'known-vulnerability', message: string): DepFinding {
  return { check, severity: DEPENDENCY_CHECKS[check].severity, message };
}

async function inPool<T>(items: T[], size: number, work: (item: T) => Promise<void>): Promise<void> {
  const queue = [...items];
  const next = async (): Promise<void> => {
    const item = queue.shift();
    if (item === undefined) return;
    await work(item);
    await next();
  };
  await Promise.all(Array.from({ length: Math.min(size, queue.length) }, next));
}

/**
 * Add OSV findings and Scorecard facts to registry assessments. Returns new
 * assessment objects; a null client returns the input unchanged.
 */
export async function addOpenSsfFindings(assessments: PackageAssessment[], client: OpenSsfClient | null, options: AddOpenSsfOptions = {}): Promise<PackageAssessment[]> {
  const out = assessments.map((a) => ({ ...a, findings: [...a.findings], ...(a.facts ? { facts: { ...a.facts } } : {}) }));
  if (!client) return out;
  const targets = out.filter(eligible);
  if (targets.length === 0) return out;

  const osv = (async (): Promise<void> => {
    let ids: string[][];
    try {
      ids = await client.queryBatch(targets.map((a) => ({ ecosystem: ecosystemOf(a) === 'pypi' ? 'PyPI' : 'npm', name: a.request.name, version: a.facts.version })));
    } catch (error) {
      options.onError?.(`Could not reach OSV (api.osv.dev) to check for known malicious packages and vulnerabilities: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    let budget = client.maxDetails;
    await Promise.all(targets.map(async (a, i) => {
      const found = ids[i] ?? [];
      if (found.length === 0) return;
      const malicious: string[] = [];
      const vulnerable: string[] = [];
      for (const id of found) {
        if (id.startsWith('MAL-')) { malicious.push(id); continue; }
        if (budget <= 0) { vulnerable.push(id); continue; }
        budget--;
        const d = await client.advisory(id);
        if (d?.withdrawn) continue;
        (d?.malicious ? malicious : vulnerable).push(id);
      }
      if (malicious.length > 0) {
        const source = malicious.some((id) => id.startsWith('MAL-')) ? ', from the OpenSSF Malicious Packages project' : '';
        a.findings.push(makeFinding('known-malicious',
          `${label(a)} is listed as malicious (${listIds(malicious)}${source}; see osv.dev). Do not install it. If it was installed, treat the machine and its credentials as exposed.`));
      } else if (vulnerable.length > 0) {
        const n = vulnerable.length;
        a.findings.push(makeFinding('known-vulnerability',
          `${label(a)} has ${n} known vulnerabilit${n === 1 ? 'y' : 'ies'} (${listIds(vulnerable)}). Install a version with ${n === 1 ? 'it' : 'them'} fixed; osv.dev lists the fixed versions.`));
      }
    }));
  })();

  const scorecards = options.scorecards === false ? Promise.resolve() : inPool(
    targets.filter((a) => !a.facts.popular).slice(0, client.maxScorecards), 4,
    async (a) => {
      try {
        const card = await client.scorecard(ecosystemOf(a), a.request.name, a.facts.version);
        if (card) a.facts.scorecard = card;
      } catch {
        // Scorecard is informational: a failed lookup is left out.
      }
    },
  );

  await Promise.all([osv, scorecards]);
  for (const a of targets) {
    if (a.findings.some((f) => f.severity === 'error')) a.verdict = 'block';
    else if (a.findings.length > 0 && a.verdict === 'ok') a.verdict = 'warning';
  }
  return out;
}
