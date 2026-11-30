import fs from 'fs';
import path from 'path';
import { pathToFileURL, fileURLToPath } from 'url';
import chalk from 'chalk';
import { log } from './logger.js';
import { AGENT_RULES } from '../../src/configs/agent.js';
import { findCoveringDirective, parseEslintDirective, type EslintDirective } from './directives.js';
import { virtualRules } from './check-catalog.js';
import recommendedConfig from '../../src/configs/recommended.js';
import strictConfig from '../../src/configs/strict.js';
import securityConfig from '../../src/configs/security.js';
export { AGENT_RULES };

// ─── Types ────────────────────────────────────────────────────────────────────

type RuleLevel = 'error' | 'warn' | 'off';

export type Preset = 'recommended' | 'strict' | 'security' | 'agent';

export interface RunOptions {
  preset: Preset;
  targetPath: string;
  /** Explicit list of absolute file paths — bypasses glob traversal (used for changed-file mode) */
  files?: string[];
  maxWarnings?: number;
  jsonOutput?: boolean;
  debugTiming?: boolean;
  sarif?: boolean;
  /** Working directory override (monorepo subdirectory support) */
  workingDirectory?: string;
  /** Use packaged rules/parser, never load plugin code from the scanned workspace. */
  isolated?: boolean;
  /**
   * How inline ESLint directives that cover AI Guard findings are treated.
   * Defaults to 'allow' for CLI scans and 'ignore' for isolated (MCP) scans.
   */
  inlineSuppressions?: InlineSuppressionMode;
  /** Rule levels merged over the preset (used by `verify` to raise its floor). */
  rules?: Record<string, RuleLevel>;
  /**
   * Source text for some of the explicit files, keyed by absolute path. Those
   * files are linted from this text instead of the disk (`verify --staged`
   * lints what is staged, which can differ from the working tree).
   */
  sources?: Record<string, string>;
}

/**
 * Inline suppression policy for AI Guard findings.
 * - allow:          a covering directive hides the finding from totals and exit
 *                   codes; it is still listed in `suppressedIssues`.
 * - require-reason: only directives with a ` -- reason` hide findings.
 * - ignore:         directives never hide AI Guard findings.
 */
export type InlineSuppressionMode = 'allow' | 'require-reason' | 'ignore';

export const INLINE_SUPPRESSION_MODES: readonly InlineSuppressionMode[] = ['allow', 'require-reason', 'ignore'];

export function isInlineSuppressionMode(value: unknown): value is InlineSuppressionMode {
  return typeof value === 'string' && (INLINE_SUPPRESSION_MODES as readonly string[]).includes(value);
}

/** The inline directive that covers a finding. */
export interface SuppressionDirective {
  kind: EslintDirective['kind'];
  line: number;
  text: string;
  justification?: string;
}

export interface SuppressedIssue {
  filePath: string;
  issue: IssueDetail;
  directive: SuppressionDirective;
}

export interface IssueDetail {
  ruleId: string;
  severity: 1 | 2;
  message: string;
  line: number;
  column: number;
  endLine?: number;
  endColumn?: number;
  /** Confidence tier from CONFIDENCE_TIER — included in JSON output */
  confidence?: 'high' | 'medium' | 'low' | 'informational';
  /** High-level category (Async Stability, Security, etc.) */
  category?: string;
  /** Async risk type for async-reliability rules */
  asyncRiskType?: string;
  /** Short remediation guidance */
  remediation?: string;
  /**
   * Set when an inline directive covers this finding but did not hide it
   * (inline-suppressions mode 'ignore', or 'require-reason' without a reason).
   */
  suppression?: SuppressionDirective & { honored: false; reason: 'mode-ignore' | 'missing-justification' };
  /** True when ESLint offers an autofix for this finding. */
  fixable?: boolean;
}

export interface FileResult {
  filePath: string;
  issues: IssueDetail[];      // ai-guard/* findings only
  errorCount: number;
  warningCount: number;
}

/**
 * An issue from a non-ai-guard rule (e.g., react-hooks/exhaustive-deps not found,
 * foreign plugin rules, missing rule definitions). These are ESLint ecosystem issues
 * and must NEVER appear in ai-guard findings or affect the score/confidence.
 */
export interface EcosystemIssue {
  type: 'missing-rule' | 'foreign-rule' | 'config-error';
  ruleId: string | null;
  message: string;
  filePath: string;
  line: number;
  column: number;
}

/**
 * A fatal parse error — ESLint could not parse the file at all.
 * Not an ai-guard finding. Shown in a separate section.
 */
export interface ParserError {
  filePath: string;
  message: string;
  line: number;
}

export interface TimingBreakdown {
  pluginLoadMs: number;
  parserLoadMs: number;
  lintMs: number;
  processMs: number;
  /** True if plugin/parser came from module cache (warm start) */
  fromCache: boolean;
}

export interface RunResult {
  files: FileResult[];
  totalErrors: number;
  totalWarnings: number;
  totalIssues: number;
  filesScanned: number;
  ruleBreakdown: Map<string, number>;
  topFiles: Array<{ path: string; count: number }>;
  durationMs: number;
  timing?: TimingBreakdown;
  /** ESLint ecosystem issues — NOT ai-guard findings */
  ecosystemIssues: EcosystemIssue[];
  /** Fatal parser errors — NOT ai-guard findings */
  parserErrors: ParserError[];
  /** Explicitly requested files skipped by DEFAULT_IGNORE_PATTERNS (relative to cwd). Not counted in filesScanned. */
  ignoredFiles: string[];
  /** True if @typescript-eslint/parser was found and loaded */
  tsParserAvailable: boolean;
  /** AI Guard findings hidden by inline directives (never counted in totals). */
  suppressedIssues?: SuppressedIssue[];
  /** Policy applied to inline directives for this scan. */
  inlineSuppressions?: InlineSuppressionMode;
  /** Check-weakening analysis attached by `changed --integrity` (see cli/utils/integrity). */
  integrity?: import('./integrity/types.js').IntegrityEnvelope;
}

// ─── Module-level cache ───────────────────────────────────────────────────────
//
// PERFORMANCE CRITICAL: ESLint initialization is expensive (~200-800ms per call
// due to module loading, config resolution, and parser startup). By caching the
// ESLint instance, plugin module, and TS parser at module level, we eliminate
// this overhead from all subsequent calls within the same process.
//
// Cache key: `${cwd}::${preset}` — invalidated on CWD or preset change.
// This is safe because a single CLI invocation uses one CWD and one preset.

// ─── Issue metadata ───────────────────────────────────────────────────────────
// Lookup tables for enriching IssueDetail with confidence, category,
// asyncRiskType, and remediation. Used in JSON output and SARIF results.

export const ISSUE_CONFIDENCE: Record<string, 'high' | 'medium' | 'low' | 'informational'> = {
  // HIGH — near-certain bugs: false positive rate <2% in real-world codebases
  'ai-guard/no-hardcoded-secret':    'high',  // Literal credential string in source: almost always a mistake
  'ai-guard/no-eval-dynamic':        'high',  // Dynamic eval: no legitimate modern use case
  'ai-guard/no-floating-promise':    'high',  // Unhandled promise: async failures silently swallowed

  // MEDIUM — likely bugs, but legitimate patterns exist
  'ai-guard/no-empty-catch':         'medium', // CHANGED from high: empty catch is valid for optional ops (JSON.parse, feature detection)
  'ai-guard/no-sql-string-concat':   'medium', // SQL injection risk, but ORM template literals can FP
  'ai-guard/no-await-in-loop':       'medium', // Sequential await is often intentional (rate limiting, ordering)
  'ai-guard/require-auth-middleware':'medium', // Context-blind: public routes are valid
  'ai-guard/require-authz-check':    'medium', // Context-blind: some resources are public
  'ai-guard/no-catch-log-rethrow':   'medium', // Log-then-rethrow is a known antipattern but sometimes intentional
  'ai-guard/no-catch-without-use':   'medium', // Unused catch param common in TS
  'ai-guard/no-unsafe-deserialize':  'medium', // JSON.parse is sometimes safe with trusted input

  // LOW — possible improvement, high false-positive rate
  'ai-guard/no-async-array-callback':'low',    // Promise.all is better, but forEach async is not always a bug
  'ai-guard/no-dead-branch':         'low',    // Static analysis of conditions is inherently imprecise
  'ai-guard/no-broad-exception':     'low',    // Catching Error is common and sometimes correct
  'ai-guard/no-console-in-handler':  'low',    // Stylistic: debug logs left in vs intentional logging
  'ai-guard/no-duplicate-logic-block':'low',   // May be coincidental similarity, not true duplication

  // INFORMATIONAL — hints only, never fail CI
  'ai-guard/no-async-without-await': 'informational', // Framework patterns (Next.js RSC, etc.) make this very noisy
  'ai-guard/no-redundant-await':     'informational', // Explicit await in return is idiomatic in many codebases
  'ai-guard/no-client-exposed-secret': 'high',
  'ai-guard/no-invisible-unicode': 'high',
  'ai-guard/no-undeclared-import': 'high',
  'ai-guard/no-insecure-random': 'medium',
  'ai-guard/no-jwt-decode-as-verify': 'medium',
  'ai-guard/no-permissive-cors': 'medium',
  'ai-guard/no-unsanitized-html': 'medium',
  'ai-guard/no-silent-fallback': 'medium',
  'ai-guard/no-unvalidated-cast': 'medium',
  'ai-guard/no-placeholder-implementation': 'medium',
  'ai-guard/no-stale-api': 'medium',
  'ai-guard/no-unknown-export': 'medium',
  'ai-guard/no-tautological-assertion': 'high',
  'ai-guard/no-assertionless-test': 'medium',
  'ai-guard/no-test-env-branch': 'medium',
};

export const ISSUE_CATEGORY: Record<string, string> = {
  'ai-guard/no-floating-promise':    'Async Reliability',
  'ai-guard/no-await-in-loop':       'Async Reliability',
  'ai-guard/no-async-without-await': 'Async Reliability',
  'ai-guard/no-async-array-callback':'Async Reliability',
  'ai-guard/no-redundant-await':     'Async Reliability',
  'ai-guard/no-empty-catch':         'Reliability',
  'ai-guard/no-broad-exception':     'Reliability',
  'ai-guard/no-catch-log-rethrow':   'Reliability',
  'ai-guard/no-catch-without-use':   'Reliability',
  'ai-guard/no-hardcoded-secret':    'Security',
  'ai-guard/no-eval-dynamic':        'Security',
  'ai-guard/no-sql-string-concat':   'Security',
  'ai-guard/no-unsafe-deserialize':  'Security',
  'ai-guard/require-auth-middleware':'Security',
  'ai-guard/require-authz-check':    'Security',
  'ai-guard/no-console-in-handler':  'AI Patterns',
  'ai-guard/no-duplicate-logic-block':'AI Patterns',
  'ai-guard/no-dead-branch':         'AI Patterns',
  'ai-guard/no-client-exposed-secret': 'Security',
  'ai-guard/no-invisible-unicode': 'Security',
  'ai-guard/no-undeclared-import': 'Security',
  'ai-guard/no-insecure-random': 'Security',
  'ai-guard/no-jwt-decode-as-verify': 'Security',
  'ai-guard/no-permissive-cors': 'Security',
  'ai-guard/no-unsanitized-html': 'Security',
  'ai-guard/no-silent-fallback': 'Reliability',
  'ai-guard/no-unvalidated-cast': 'Reliability',
  'ai-guard/no-placeholder-implementation': 'AI Patterns',
  'ai-guard/no-stale-api': 'AI Patterns',
  'ai-guard/no-unknown-export': 'AI Patterns',
  'ai-guard/no-tautological-assertion': 'AI Patterns',
  'ai-guard/no-assertionless-test': 'AI Patterns',
  'ai-guard/no-test-env-branch': 'AI Patterns',
};

export const ISSUE_ASYNC_RISK_TYPE: Record<string, string> = {
  'ai-guard/no-floating-promise':    'floating-promise',
  'ai-guard/no-await-in-loop':       'sequential-await',
  'ai-guard/no-async-without-await': 'unnecessary-async',
  'ai-guard/no-async-array-callback':'async-array-callback',
  'ai-guard/no-redundant-await':     'redundant-await',
};

export const ISSUE_REMEDIATION: Record<string, string> = {
  'ai-guard/no-floating-promise':    'Add `await` before the call, assign to a variable, or add `.catch()` to handle rejection.',
  'ai-guard/no-await-in-loop':       'Collect promises in an array and use `await Promise.all(...)` outside the loop.',
  'ai-guard/no-async-without-await': 'Remove `async` if no async operations are needed, or add an `await` expression.',
  'ai-guard/no-async-array-callback':'Use `Promise.all(array.map(async item => ...))` to ensure all async callbacks are awaited.',
  'ai-guard/no-redundant-await':     'Remove the `await` \u2014 the value is already resolved.',
  'ai-guard/no-empty-catch':         'Add error handling in the catch block, or at minimum log the error.',
  'ai-guard/no-broad-exception':     'Catch specific error types or re-throw after handling.',
  'ai-guard/no-catch-log-rethrow':   'Either log the error OR rethrow it \u2014 doing both duplicates the error in logs.',
  'ai-guard/no-catch-without-use':   'Use the caught error variable or rename to `_` to signal intentional suppression.',
  'ai-guard/no-hardcoded-secret':    'Move credentials to environment variables: `process.env.SECRET_KEY`.',
  'ai-guard/no-eval-dynamic':        'Avoid eval and Function constructors. Use safer alternatives like JSON.parse.',
  'ai-guard/no-sql-string-concat':   'Use parameterized queries or an ORM to prevent SQL injection.',
  'ai-guard/no-unsafe-deserialize':  'Validate input with a schema library (zod, joi, yup) before parsing.',
  'ai-guard/require-auth-middleware':'Add an authentication middleware before the route handler.',
  'ai-guard/require-authz-check':    'Verify the requesting user has permission to access this resource.',
  'ai-guard/no-console-in-handler':  'Replace console.log with a structured logger (pino, winston, etc.).',
  'ai-guard/no-duplicate-logic-block':'Extract the duplicated logic into a shared function.',
  'ai-guard/no-dead-branch':         'Remove the unreachable branch or fix the condition.',
  'ai-guard/no-client-exposed-secret': 'Remove the public prefix and read the secret only in server code (API route, server action); rotate the key if it shipped.',
  'ai-guard/no-invisible-unicode': 'Delete the invisible characters, or write them as visible escape sequences (e.g. \\u202E) if the text needs them.',
  'ai-guard/no-undeclared-import': 'Confirm the package exists on npm and is the one you meant, then add it to package.json; otherwise fix the import.',
  'ai-guard/no-insecure-random': 'Generate secrets with crypto.randomBytes() or crypto.randomUUID() (crypto.getRandomValues() in the browser).',
  'ai-guard/no-jwt-decode-as-verify': 'Verify the token with jwt.verify(token, secret, { algorithms: [...] }) and use only its result.',
  'ai-guard/no-permissive-cors': 'List the allowed origins explicitly when credentials are enabled; never reflect the request Origin.',
  'ai-guard/no-unsanitized-html': 'Sanitize with DOMPurify.sanitize(), or render the value as text (textContent / JSX text).',
  'ai-guard/no-silent-fallback': 'Fail at startup when a required secret is missing; log and rethrow (or return an error state) instead of returning empty data.',
  'ai-guard/no-unvalidated-cast': 'Validate the data with a schema (zod, valibot, ajv) or type it as unknown and narrow it, instead of asserting its type.',
  'ai-guard/no-placeholder-implementation': 'Restore elided code and implement stubs before shipping; move mock data into test fixtures.',
  'ai-guard/no-stale-api': 'Use the current API named in the message; the installed package version no longer has this one.',
  'ai-guard/no-unknown-export': 'Use a name the package actually exports (see the suggestion and the package documentation), or import from a subpath its exports map lists.',
  'ai-guard/no-tautological-assertion': 'Assert on a value produced by the code under test, compared with an independent expected value.',
  'ai-guard/no-assertionless-test': 'Add an expect(...) for the behaviour the test name describes.',
  'ai-guard/no-test-env-branch': 'Remove the test-only shortcut; inject the dependency or mock it in the test so the real code path runs.',
};

// Virtual rules: agent-config and test-integrity checks (see check-catalog.ts).
// They share these tables so terminal, JSON, SARIF and --fail-on treat them like rules.
for (const [id, meta] of Object.entries(virtualRules())) {
  ISSUE_CONFIDENCE[id] ??= meta.confidence;
  ISSUE_CATEGORY[id] ??= meta.category;
  ISSUE_REMEDIATION[id] ??= meta.remediation;
}

interface CachedRunner {
  eslint: unknown; // ESLint instance — typed as unknown to avoid importing ESLint at module level
  /** Constructor and options, to build a fixing instance with the same config. */
  ESLintClass: unknown;
  eslintOptions: Record<string, unknown>;
  tsParserAvailable: boolean;
  pluginLoadMs: number;
  parserLoadMs: number;
}

const _runnerCache = new Map<string, CachedRunner>();

/** Clear the module-level runner cache. Useful in tests that need a fresh state. */
export function clearRunnerCache(): void {
  _runnerCache.clear();
}

// ─── Plugin normalizer ────────────────────────────────────────────────────────

type AiGuardPlugin = {
  rules: Record<string, unknown>;
  configs?: Record<string, unknown>;
  meta?: Record<string, unknown>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function normalizePlugin(raw: unknown): AiGuardPlugin {
  if (isRecord(raw) && isRecord(raw.default) && isRecord(raw.default.rules)) {
    return raw.default as AiGuardPlugin;
  }
  if (isRecord(raw) && isRecord(raw.rules)) {
    return raw as AiGuardPlugin;
  }
  throw new Error(
    'Could not load eslint-plugin-ai-guard. Run: npm install eslint-plugin-ai-guard',
  );
}

// ─── Preset rule maps ─────────────────────────────────────────────────────────

/**
 * Preset rule maps are derived from the plugin's own preset configs
 * (src/configs/*), so the CLI, the MCP server and ESLint users always run
 * the same rules at the same levels. Rules set to 'off' are dropped.
 */
function enabledRules(rules: Record<string, unknown> | undefined): Record<string, RuleLevel> {
  const out: Record<string, RuleLevel> = {};
  for (const [ruleId, level] of Object.entries(rules ?? {})) {
    if (level === 'error' || level === 'warn') out[ruleId] = level;
  }
  return out;
}

const RECOMMENDED_RULES = enabledRules(recommendedConfig.rules);
const STRICT_RULES = enabledRules(strictConfig.rules);
const SECURITY_RULES = enabledRules(securityConfig.rules);

/**
 * Agent preset — optimized for PostToolUse hooks (Claude Code, Cursor, etc.).
 *
 * Design principles:
 * - HIGH confidence only: near-zero false-positive rate rules
 * - FAST execution: minimal rule count reduces AST traversal time
 * - ACTIONABLE: every finding has a concrete, single-file fix
 * - NO NOISE: excludes context-dependent rules (auth middleware, await-in-loop)
 *
 * Benchmark evidence: These rules ran at 100% precision across 378 files (4 repos)
 * with 0% FP rate on security rules and <7% on async stability.
 */
// AGENT_RULES is defined in and imported from src/configs/agent.ts as the single source of truth.

function getRules(preset: Preset): Record<string, RuleLevel> {
  if (preset === 'strict') return STRICT_RULES;
  if (preset === 'security') return SECURITY_RULES;
  if (preset === 'agent') return AGENT_RULES;
  return RECOMMENDED_RULES;
}

// ─── Default ignores ──────────────────────────────────────────────────────────
//
// PERFORMANCE: This list is critical for scan speed. Every directory listed here
// is skipped entirely during file traversal. Broad patterns (node_modules, dist)
// eliminate the bulk of files in typical projects. The extended list targets
// monorepo tooling and framework-generated directories.

export const DEFAULT_IGNORE_PATTERNS = [
  // Core — always skip
  '**/node_modules/**',
  '**/.next/**',
  '**/dist/**',
  '**/build/**',
  '**/coverage/**',
  '**/out/**',
  '**/.git/**',
  // Build artifacts and caches
  '**/.cache/**',
  '**/.turbo/**',
  '**/.nx/**',
  '**/.parcel-cache/**',
  '**/.webpack/**',
  '**/tmp/**',
  '**/temp/**',
  // Package manager artifacts
  '**/.yarn/**',
  '**/.pnp.*',
  // Framework generated
  '**/.expo/**',
  '**/.svelte-kit/**',
  '**/storybook-static/**',
  '**/.storybook/generated/**',
  // Generated code
  '**/generated/**',
  '**/__generated__/**',
  '**/vendor/**',
  // Test outputs
  '**/test-results/**',
  '**/playwright-report/**',
  // Misc
  '**/.docusaurus/**',
  '**/.vitepress/cache/**',
];

/** Whether a repository-relative path falls under DEFAULT_IGNORE_PATTERNS. */
export function isDefaultIgnored(relPath: string): boolean {
  const normalized = '/' + relPath.replace(/\\/g, '/') + '/';
  return DEFAULT_IGNORE_PATTERNS.some((pattern) => {
    const segment = pattern.replace(/^\*\*\//, '').replace(/\/\*\*$/, '');
    return segment === '.pnp.*' ? normalized.split('/').some((p) => p.startsWith('.pnp.')) : normalized.includes('/' + segment + '/');
  });
}

export function isSkippablePatternError(error: Error): boolean {
  const msg = error.message.toLowerCase();
  return (
    msg.includes('no files') ||
    msg.includes('no files matching') ||
    msg.includes('ignored') ||
    msg.includes('all files matched by') ||
    msg.includes('are ignored') ||
    msg.includes('was ignored') ||
    msg.includes('file ignored')
  );
}

// ─── Message classifier ───────────────────────────────────────────────────────

type MessageSource = 'ai-guard' | 'parser-error' | 'ecosystem';

function classifyMessage(msg: { ruleId: string | null; fatal?: boolean; message: string }): MessageSource {
  // Fatal parse errors (ESLint couldn't parse the file at all)
  if (msg.fatal === true) return 'parser-error';

  // Explicit parse errors in the message body
  if (msg.ruleId === null && (
    msg.message.startsWith('Parsing error') ||
    msg.message.includes('Unexpected token') ||
    msg.message.includes('SyntaxError')
  )) {
    return 'parser-error';
  }

  // Our rules — the only ones that count as ai-guard findings
  if (msg.ruleId && msg.ruleId.startsWith('ai-guard/')) {
    return 'ai-guard';
  }

  // Everything else: missing rule definitions, foreign plugin rules, config issues
  return 'ecosystem';
}

function classifyEcosystemType(
  msg: { ruleId: string | null; message: string },
): EcosystemIssue['type'] {
  const lower = msg.message.toLowerCase();
  if (lower.includes('definition for rule') && lower.includes('was not found')) {
    return 'missing-rule';
  }
  if (lower.includes('configuration') || lower.includes('config')) {
    return 'config-error';
  }
  return 'foreign-rule';
}

// ─── Plugin loader ────────────────────────────────────────────────────────────

async function loadPluginModuleFromCwd(cwd: string): Promise<unknown> {
  const { createRequire } = await import('module');
  const requireFromCwd = createRequire(path.join(cwd, 'package.json'));

  try {
    const resolved = requireFromCwd.resolve('eslint-plugin-ai-guard');
    return import(pathToFileURL(resolved).href);
  } catch {
    // Fall through to local dist fallback.
  }

  const localDistEntry = path.join(cwd, 'dist', 'index.js');
  if (fs.existsSync(localDistEntry)) {
    return import(pathToFileURL(localDistEntry).href);
  }

  const localSrcEntry = path.join(cwd, 'src', 'index.ts');
  if (fs.existsSync(localSrcEntry)) {
    try {
      return import(pathToFileURL(localSrcEntry).href);
    } catch (err: unknown) {
      const reason = err instanceof Error ? err.message : String(err);
      log.debug(`Local src plugin import failed: ${reason}`);
    }
  }

  // Fallback: load plugin from our own package (where this module is running from)
  try {
    const selfRequire = createRequire(import.meta.url);
    const selfResolved = selfRequire.resolve('eslint-plugin-ai-guard');
    return import(pathToFileURL(selfResolved).href);
  } catch {
    // Fall through
  }

  try {
    const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
    const selfDist = path.join(pkgRoot, 'dist', 'index.js');
    if (fs.existsSync(selfDist)) {
      return import(pathToFileURL(selfDist).href);
    }
    const selfSrc = path.join(pkgRoot, 'src', 'index.ts');
    if (fs.existsSync(selfSrc)) {
      return import(pathToFileURL(selfSrc).href);
    }
  } catch {
    // Fall through
  }

  throw new Error(
    'eslint-plugin-ai-guard is not installed. Run: npm install --save-dev eslint-plugin-ai-guard',
  );
}

// ─── Inline directive collector ───────────────────────────────────────────────
//
// The runner lints with inline configuration disabled, so ESLint itself never
// hides an AI Guard finding. This internal rule records each file's ESLint
// directive comments from the real parse (comments only, so directive-like
// text inside strings is ignored); applySuppressionPolicy then decides which
// findings a directive covers. It never reports problems.

const directiveSink = new Map<string, EslintDirective[]>();

interface CollectorComment {
  type: string;
  value: string;
  loc: { start: { line: number; column: number }; end: { line: number; column: number } };
}

const directiveCollectorRule = {
  meta: { type: 'problem', schema: [] },
  create(context: {
    filename?: string;
    getFilename?: () => string;
    sourceCode?: { getAllComments(): CollectorComment[] };
    getSourceCode?: () => { getAllComments(): CollectorComment[] };
  }) {
    return {
      Program(): void {
        const sourceCode = context.sourceCode ?? context.getSourceCode?.();
        const filename = context.filename ?? context.getFilename?.();
        if (!sourceCode || !filename) return;
        const found: EslintDirective[] = [];
        for (const c of sourceCode.getAllComments()) {
          const d = parseEslintDirective({
            type: c.type, value: c.value,
            line: c.loc.start.line, column: c.loc.start.column,
            endLine: c.loc.end.line, endColumn: c.loc.end.column,
          });
          if (d) found.push(d);
        }
        if (found.length > 0) directiveSink.set(path.resolve(filename), found);
      },
    };
  },
};

const INTERNAL_PLUGIN = { rules: { directives: directiveCollectorRule } };
const INTERNAL_RULES = { 'ai-guard-internal/directives': 'warn' };

/**
 * Split a file's findings into active and suppressed according to the policy.
 * Shared by every scan path so CLI, Action, hook and MCP agree.
 */
export function applySuppressionPolicy(
  issues: IssueDetail[],
  directives: readonly EslintDirective[],
  mode: InlineSuppressionMode,
): { active: IssueDetail[]; suppressed: Array<{ issue: IssueDetail; directive: SuppressionDirective }> } {
  if (directives.length === 0) return { active: issues, suppressed: [] };
  const active: IssueDetail[] = [];
  const suppressed: Array<{ issue: IssueDetail; directive: SuppressionDirective }> = [];
  for (const issue of issues) {
    const d = findCoveringDirective(directives, issue.ruleId, issue.line, issue.column);
    if (!d) { active.push(issue); continue; }
    const directive: SuppressionDirective = {
      kind: d.kind, line: d.line, text: d.text,
      ...(d.justification ? { justification: d.justification } : {}),
    };
    if (mode === 'allow' || (mode === 'require-reason' && d.justification)) {
      suppressed.push({ issue, directive });
    } else {
      active.push({
        ...issue,
        suppression: { ...directive, honored: false, reason: mode === 'ignore' ? 'mode-ignore' : 'missing-justification' },
      });
    }
  }
  return { active, suppressed };
}

// ─── Cached runner builder ────────────────────────────────────────────────────
//
// PERFORMANCE: This function builds the ESLint instance and caches it. All
// subsequent calls with the same cwd+preset reuse the cached instance, reducing
// startup overhead from ~500-1000ms to ~0ms on warm runs within the same process.

function runnerCacheKey(eslintCwd: string, preset: Preset, isolated: boolean, overrides?: Record<string, RuleLevel>): string {
  const extra = overrides ? JSON.stringify(Object.entries(overrides).sort()) : '';
  return `${eslintCwd}::${preset}::${isolated}::${extra}`;
}

async function getOrBuildRunner(
  cwd: string,
  preset: Preset,
  eslintCwd: string,
  isolated = false,
  ruleOverrides?: Record<string, RuleLevel>,
): Promise<{ runner: CachedRunner; fromCache: boolean }> {
  const cacheKey = runnerCacheKey(eslintCwd, preset, isolated, ruleOverrides);
  const cached = _runnerCache.get(cacheKey);
  if (cached) {
    return { runner: cached, fromCache: true };
  }

  // ── Parallel initialization ────────────────────────────────────────────────
  // Load ESLint module, plugin, and TS parser concurrently for maximum speed.
  // These are independent operations that can safely run in parallel.

  const [{ ESLint }, rawPlugin, tsParserResult] = await Promise.all([
    // 1. Load ESLint
    import('eslint').catch(() => {
      throw new Error('ESLint is not installed. Run: npm install --save-dev eslint');
    }),

    // 2. Load plugin
    isolated ? import('../../src/rules/index.js').then(({ allRules }) => ({ rules: allRules })) : loadPluginModuleFromCwd(cwd),

    // 3. Load TS parser (optional — errors are caught)
    Promise.resolve().then(() => {
      const parserStart = Date.now();
      try {
        // Prefer parser from user's project (correct version), fall back to ours
        let tsParser: unknown;
        try {
          if (isolated) throw new Error('Use packaged parser');
          tsParser = require(path.join(
            cwd,
            'node_modules',
            '@typescript-eslint',
            'parser',
          ));
        } catch {
          tsParser = require('@typescript-eslint/parser');
        }
        return { tsParser, available: true, loadMs: Date.now() - parserStart };
      } catch {
        log.debug('@typescript-eslint/parser not found — TypeScript files will use espree fallback');
        return { tsParser: null, available: false, loadMs: Date.now() - parserStart };
      }
    }),
  ]);

  const plugin = normalizePlugin(rawPlugin);
  const rules = ruleOverrides ? { ...getRules(preset), ...ruleOverrides } : getRules(preset);
  const { tsParser, available: tsParserAvailable } = tsParserResult;

  // ── Build flat config ──────────────────────────────────────────────────────
  //
  // PERFORMANCE: Using a single config block with `files` arrays instead of
  // separate blocks reduces ESLint's config resolution overhead. The ignores
  // block is placed first so ESLint can skip excluded files early.

  const configBlocks: Array<Record<string, unknown>> = [
    // Ignore block first — ESLint can skip excluded files without processing
    { ignores: DEFAULT_IGNORE_PATTERNS },
    // JS/JSX — espree parser with JSX support
    {
      files: ['**/*.js', '**/*.jsx', '**/*.mjs', '**/*.cjs'],
      plugins: { 'ai-guard': plugin, 'ai-guard-internal': INTERNAL_PLUGIN } as Record<string, unknown>,
      languageOptions: {
        parserOptions: {
          ecmaVersion: 'latest',
          sourceType: 'module',
          ecmaFeatures: { jsx: true },
        },
      },
      rules: { ...rules, ...INTERNAL_RULES } as Record<string, unknown>,
    },
  ];

  if (tsParser) {
    // TS + TSX with TypeScript parser — JSX enabled for both
    configBlocks.push({
      files: ['**/*.ts', '**/*.tsx', '**/*.mts', '**/*.cts'],
      plugins: { 'ai-guard': plugin, 'ai-guard-internal': INTERNAL_PLUGIN } as Record<string, unknown>,
      languageOptions: {
        parser: tsParser,
        parserOptions: {
          ecmaVersion: 'latest',
          sourceType: 'module',
          ecmaFeatures: { jsx: true },
        },
      },
      rules: { ...rules, ...INTERNAL_RULES } as Record<string, unknown>,
    });
  } else {
    // No TS parser — lint ts/tsx with espree (may partially fail on TS syntax)
    configBlocks.push({
      files: ['**/*.ts', '**/*.tsx', '**/*.mts', '**/*.cts'],
      plugins: { 'ai-guard': plugin, 'ai-guard-internal': INTERNAL_PLUGIN } as Record<string, unknown>,
      languageOptions: {
        parserOptions: {
          ecmaVersion: 'latest',
          sourceType: 'module',
          ecmaFeatures: { jsx: true },
        },
      },
      rules: { ...rules, ...INTERNAL_RULES } as Record<string, unknown>,
    });
  }

  const eslintOptions = {
    cwd: eslintCwd,
    overrideConfigFile: true as unknown as string,
    overrideConfig: configBlocks,
    // Inline directives are interpreted by applySuppressionPolicy, never by
    // ESLint, so a comment cannot silently hide an AI Guard finding. This
    // instance only runs AI Guard rules; users' own ESLint runs are unaffected.
    allowInlineConfig: false,
  };
  const eslint = new ESLint(eslintOptions);

  const runner: CachedRunner = {
    eslint,
    ESLintClass: ESLint,
    eslintOptions: eslintOptions as Record<string, unknown>,
    tsParserAvailable,
    pluginLoadMs: 0, // accounted in parallel Promise.all
    parserLoadMs: tsParserResult.loadMs,
  };

  _runnerCache.set(cacheKey, runner);
  return { runner, fromCache: false };
}

// ─── File patterns ────────────────────────────────────────────────────────────

const JS_TS_FILE_PATTERNS = [
  '**/*.js', '**/*.jsx', '**/*.ts', '**/*.tsx',
  '**/*.mts', '**/*.cts', '**/*.mjs', '**/*.cjs',
];

// ─── Core runner ──────────────────────────────────────────────────────────────

export async function runEslint(options: RunOptions): Promise<RunResult> {
  const overallStart = Date.now();

  const resolvedTargetPath = path.resolve(options.targetPath);

  if (!fs.existsSync(resolvedTargetPath)) {
    throw new Error(`Path not found: ${options.targetPath}`);
  }

  const targetStat = fs.statSync(resolvedTargetPath);
  const isSingleFileTarget = targetStat.isFile();
  const targetBase = isSingleFileTarget
    ? path.dirname(resolvedTargetPath)
    : resolvedTargetPath;

  // Isolated (MCP) runs never resolve anything from process.cwd().
  const cwd = options.isolated ? targetBase : process.cwd();

  // Explicit files (single-file target or `files`) as absolute paths, resolved
  // against the same base ESLint used before.
  const explicitFiles = options.files && options.files.length > 0
    ? options.files.map((f) => path.resolve(targetBase, f))
    : isSingleFileTarget
    ? [resolvedTargetPath]
    : null;

  // Ignore globs (DEFAULT_IGNORE_PATTERNS) resolve relative to ESLint's cwd.
  // Using the file's own directory would turn `dist/x.js` into `x.js` and
  // silently bypass `**/dist/**`, so explicit files inside the project are
  // linted from the project root. Files outside it keep their own directory,
  // because ESLint ignores files outside its base path.
  const isInsideCwd = (f: string): boolean => {
    const rel = path.relative(cwd, f);
    return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
  };
  const eslintCwd = explicitFiles && explicitFiles.every(isInsideCwd)
    ? cwd
    : targetBase;

  // ── Get or build cached runner ─────────────────────────────────────────────
  const initStart = Date.now();
  const { runner, fromCache } = await getOrBuildRunner(cwd, options.preset, eslintCwd, options.isolated, options.rules);
  const initMs = Date.now() - initStart;

  const timing: TimingBreakdown = {
    pluginLoadMs: fromCache ? 0 : runner.pluginLoadMs,
    parserLoadMs: fromCache ? 0 : runner.parserLoadMs,
    lintMs: 0,
    processMs: 0,
    fromCache,
  };

  // ── Lint files ─────────────────────────────────────────────────────────────
  //
  // PERFORMANCE: Single lintFiles() call with all patterns is dramatically faster
  // than Promise.all of individual pattern calls. ESLint can batch file resolution
  // and share parser instances across files when called once.

  // ── Determine lint target ──────────────────────────────────────────────────
  //
  // Two modes:
  //  1. Explicit file list (changed-file mode): pass absolute paths directly
  //     to lintFiles() — bypasses glob traversal entirely. This is the fastest
  //     path and enables changed-file PR scanning.
  //  2. Pattern-based (full scan): use JS_TS_FILE_PATTERNS with cwd.

  const patterns = explicitFiles ?? JS_TS_FILE_PATTERNS; // explicit files are absolute

  const lintStart = Date.now();
  directiveSink.clear();
  const suppressionMode: InlineSuppressionMode =
    options.inlineSuppressions ?? (options.isolated ? 'ignore' : 'allow');
  let rawResults: Array<{
    filePath: string;
    messages: Array<{
      ruleId: string | null;
      severity: number;
      message: string;
      line: number;
      column: number;
      endLine?: number;
      endColumn?: number;
      fatal?: boolean;
      fix?: unknown;
    }>;
    errorCount: number;
    warningCount: number;
  }>;

  const eslint = runner.eslint as {
    lintFiles(patterns: string[]): Promise<typeof rawResults>;
    lintText(code: string, options: { filePath: string; warnIgnored?: boolean }): Promise<typeof rawResults>;
  };

  try {
    const sources = options.sources
      ? new Map(Object.entries(options.sources).map(([file, text]) => [path.resolve(targetBase, file), text]))
      : null;
    if (sources && explicitFiles) {
      const fromText = explicitFiles.filter((f) => sources.has(f));
      const fromDisk = explicitFiles.filter((f) => !sources.has(f));
      const textResults = await Promise.all(fromText.map((f) => eslint.lintText(sources.get(f)!, { filePath: f, warnIgnored: false })));
      rawResults = [...textResults.flat(), ...(fromDisk.length > 0 ? await eslint.lintFiles(fromDisk) : [])];
    } else {
      rawResults = await eslint.lintFiles(patterns);
    }
  } catch (err: unknown) {
    const error = err instanceof Error ? err : new Error(String(err));

    if (!options.isolated && isSkippablePatternError(error)) {
      // Single-call failed with "no files" — fall back to per-pattern
      log.debug('Single-call lintFiles failed, falling back to per-pattern');
      const perPatternResults = await Promise.allSettled(
        patterns.map(async (pattern) => {
          try {
            return await eslint.lintFiles([pattern]);
          } catch (patternErr: unknown) {
            const patternError = patternErr instanceof Error ? patternErr : new Error(String(patternErr));
            if (isSkippablePatternError(patternError)) {
              log.debug(`Skipping pattern '${pattern}' (no lintable files)`);
              return [] as typeof rawResults;
            }
            throw patternError;
          }
        }),
      );
      for (const result of perPatternResults) {
        if (result.status === 'rejected') throw result.reason;
      }
      rawResults = perPatternResults
        .filter((r): r is PromiseFulfilledResult<typeof rawResults> => r.status === 'fulfilled')
        .flatMap((r) => r.value);
    } else {
      // Invalidate the cache for this key so the next call rebuilds fresh
      _runnerCache.delete(runnerCacheKey(eslintCwd, options.preset, options.isolated ?? false, options.rules));
      throw error;
    }
  }
  timing.lintMs = Date.now() - lintStart;

  // ── Process results ────────────────────────────────────────────────────────
  const processStart = Date.now();

  const files: FileResult[] = [];
  const ecosystemIssues: EcosystemIssue[] = [];
  const parserErrors: ParserError[] = [];
  const ruleBreakdown = new Map<string, number>();
  let totalErrors = 0;
  let totalWarnings = 0;
  const ignoredFiles: string[] = [];
  const suppressedIssues: SuppressedIssue[] = [];

  for (const result of rawResults) {
    if (result.messages.length === 0) continue;

    const relPath = path.relative(cwd, result.filePath);
    const detected: IssueDetail[] = [];

    for (const m of result.messages) {
      // ESLint's "File ignored because of a matching ignore pattern" warning
      if (m.ruleId === null && !m.fatal && m.message.startsWith('File ignored ')) {
        ignoredFiles.push(relPath);
        continue;
      }

      const source = classifyMessage(m);

      if (source === 'parser-error') {
        parserErrors.push({
          filePath: relPath,
          message: m.message,
          line: m.line ?? 0,
        });
        continue;
      }

      if (source === 'ecosystem') {
        ecosystemIssues.push({
          type: classifyEcosystemType(m),
          ruleId: m.ruleId,
          message: m.message,
          filePath: relPath,
          line: m.line ?? 0,
          column: m.column ?? 0,
        });
        continue;
      }

      // source === 'ai-guard'
      const ruleId = m.ruleId ?? 'unknown';
      const issue: IssueDetail = {
        ruleId,
        severity: m.severity as 1 | 2,
        message: m.message,
        line: m.line,
        column: m.column,
        endLine: m.endLine,
        endColumn: m.endColumn,
        confidence: ISSUE_CONFIDENCE[ruleId],
        category: ISSUE_CATEGORY[ruleId],
        asyncRiskType: ISSUE_ASYNC_RISK_TYPE[ruleId],
        remediation: ISSUE_REMEDIATION[ruleId],
        ...(m.fix !== undefined ? { fixable: true } : {}),
      };

      detected.push(issue);
    }

    const { active: aiGuardIssues, suppressed } = applySuppressionPolicy(
      detected,
      directiveSink.get(path.resolve(result.filePath)) ?? [],
      suppressionMode,
    );
    for (const s of suppressed) suppressedIssues.push({ filePath: relPath, ...s });

    let fileErrors = 0;
    let fileWarnings = 0;
    for (const issue of aiGuardIssues) {
      if (issue.severity === 2) {
        fileErrors++;
        totalErrors++;
      } else {
        fileWarnings++;
        totalWarnings++;
      }
      ruleBreakdown.set(
        issue.ruleId,
        (ruleBreakdown.get(issue.ruleId) ?? 0) + 1,
      );
    }

    if (aiGuardIssues.length > 0) {
      files.push({
        filePath: relPath,
        issues: aiGuardIssues,
        errorCount: fileErrors,
        warningCount: fileWarnings,
      });
    }
  }

  const filesScanned = rawResults.length - ignoredFiles.length;

  const topFiles = [...files]
    .sort((a, b) => b.issues.length - a.issues.length)
    .slice(0, 10)
    .map((f) => ({ path: f.filePath, count: f.issues.length }));

  timing.processMs = Date.now() - processStart;

  if (options.debugTiming) {
    const totalMs = Date.now() - overallStart;
    const cacheLabel = fromCache ? chalk.green('warm cache') : chalk.yellow('cold start');
    log.debug(`Init:    ${initMs}ms (${cacheLabel})`);
    log.debug(`Lint:    ${timing.lintMs}ms`);
    log.debug(`Process: ${timing.processMs}ms`);
    log.debug(`Total:   ${totalMs}ms | Files: ${filesScanned} | ${filesScanned > 0 ? Math.round(totalMs / filesScanned) : 0}ms/file`);
  }

  return {
    files,
    totalErrors,
    totalWarnings,
    totalIssues: totalErrors + totalWarnings,
    filesScanned,
    ruleBreakdown,
    topFiles,
    durationMs: Date.now() - overallStart,
    timing,
    ecosystemIssues,
    parserErrors,
    ignoredFiles,
    tsParserAvailable: runner.tsParserAvailable,
    suppressedIssues,
    inlineSuppressions: suppressionMode,
  };
}

// ─── Autofix ──────────────────────────────────────────────────────────────────

export interface FixTextResult {
  /** Source after fixes (equal to the input when nothing was fixed). */
  output: string;
  changed: boolean;
  /** Rules whose fixes were applied. */
  fixedRuleIds: string[];
  /** Number of findings fixed. */
  fixedCount: number;
  /** ai-guard findings that remain after fixing. */
  remaining: IssueDetail[];
  /** Set when the file could not be parsed; nothing is fixed then. */
  parserError?: string;
}

type LintMessage = { ruleId: string | null; severity: number; message: string; line: number; column: number; endLine?: number; endColumn?: number; fatal?: boolean; fix?: unknown };
type LintTextResult = { output?: string; messages: LintMessage[] };
type LintTextCapable = { lintText(code: string, options: { filePath: string; warnIgnored?: boolean }): Promise<LintTextResult[]> };

function toIssue(m: LintMessage): IssueDetail {
  const ruleId = m.ruleId ?? 'unknown';
  return {
    ruleId,
    severity: m.severity as 1 | 2,
    message: m.message,
    line: m.line,
    column: m.column,
    endLine: m.endLine,
    endColumn: m.endColumn,
    confidence: ISSUE_CONFIDENCE[ruleId],
    category: ISSUE_CATEGORY[ruleId],
    remediation: ISSUE_REMEDIATION[ruleId],
    ...(m.fix !== undefined ? { fixable: true } : {}),
  };
}

/**
 * Applies ai-guard autofixes to source text in memory. Never writes files.
 * `rules` (full IDs) limits which rules may fix; by default every enabled rule may.
 */
export async function fixSourceText(options: {
  filePath: string;
  text: string;
  preset: Preset;
  /** Directory the ESLint instance runs in; must contain filePath. */
  cwd: string;
  rules?: string[];
  isolated?: boolean;
}): Promise<FixTextResult> {
  const { runner } = await getOrBuildRunner(options.cwd, options.preset, options.cwd, options.isolated ?? false);
  const allowed = options.rules && options.rules.length > 0 ? new Set(options.rules) : null;
  const isAllowed = (ruleId: string | null): boolean => Boolean(ruleId && ruleId.startsWith('ai-guard/') && (!allowed || allowed.has(ruleId)));

  const linter = runner.eslint as LintTextCapable;
  const [before] = await linter.lintText(options.text, { filePath: options.filePath, warnIgnored: true });
  const fatal = before?.messages.find((m) => m.fatal);
  if (!before || fatal) {
    return { output: options.text, changed: false, fixedRuleIds: [], fixedCount: 0, remaining: [], parserError: fatal?.message ?? 'File was not linted' };
  }
  const fixable = before.messages.filter((m) => m.fix !== undefined && isAllowed(m.ruleId));
  if (fixable.length === 0) {
    return { output: options.text, changed: false, fixedRuleIds: [], fixedCount: 0, remaining: before.messages.filter((m) => m.ruleId?.startsWith('ai-guard/')).map(toIssue) };
  }

  const ESLintClass = runner.ESLintClass as new (opts: Record<string, unknown>) => LintTextCapable;
  const fixer = new ESLintClass({ ...runner.eslintOptions, fix: (m: { ruleId: string | null }) => isAllowed(m.ruleId) });
  const [after] = await fixer.lintText(options.text, { filePath: options.filePath, warnIgnored: true });
  const output = after?.output ?? options.text;
  const remaining = (after?.messages ?? []).filter((m) => m.ruleId?.startsWith('ai-guard/')).map(toIssue);
  const remainingByRule = new Map<string, number>();
  for (const issue of remaining) remainingByRule.set(issue.ruleId, (remainingByRule.get(issue.ruleId) ?? 0) + 1);
  const beforeByRule = new Map<string, number>();
  for (const m of fixable) beforeByRule.set(m.ruleId as string, (beforeByRule.get(m.ruleId as string) ?? 0) + 1);
  const fixedRuleIds = [...beforeByRule.keys()].filter((id) => (remainingByRule.get(id) ?? 0) < (before.messages.filter((m) => m.ruleId === id).length)).sort();

  return {
    output,
    changed: output !== options.text,
    fixedRuleIds,
    fixedCount: Math.max(0, before.messages.filter((m) => m.ruleId?.startsWith('ai-guard/')).length - remaining.length),
    remaining,
  };
}
