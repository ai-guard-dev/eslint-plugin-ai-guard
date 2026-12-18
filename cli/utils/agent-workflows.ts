/**
 * agent-workflows.ts — AI agents in GitHub Actions workflows.
 *
 * An agent in CI reads whatever the workflow hands it. When that includes text
 * an outside contributor wrote (an issue, a comment, a pull request title or
 * body), the contributor can give the agent instructions: "PromptPwnd" (Aikido
 * Security, 2025) found this in workflows of Fortune 500 companies. The OpenSSF
 * guide "Finding and Fixing Vulnerabilities Using AI" lists the countermeasures
 * these checks look for:
 *
 *   agent-prompt-injection      untrusted event text in an agent step's prompt,
 *                               inputs, environment or command line
 *   agent-untrusted-checkout    pull_request_target checks out the pull request
 *                               and runs an agent on it, with the base repository's
 *                               secrets and token
 *   agent-permissions-disabled  an agent CLI with its permission checks turned off
 *   agent-open-trigger          claude-code-action opened to users without write access
 *
 * Passing the text through an environment variable prevents shell injection, not
 * prompt injection: the agent still reads it, so env is checked too.
 */

import { load as loadYaml } from 'js-yaml';
import type { AgentConfigFinding } from './agent-config.js';
import { AGENT_CONFIG_CHECKS, type AgentConfigCheck } from './check-catalog.js';

/**
 * Events an outside contributor can fire that run with the repository's secrets and a
 * write-capable token. pull_request and pull_request_review(_comment) runs from forks
 * get neither, so text read there is still untrusted but the damage is limited.
 */
const UNTRUSTED_TRIGGERS = new Set(['issues', 'issue_comment', 'pull_request_target', 'discussion', 'discussion_comment']);

const AGENT_ACTION = /^[\w.-]+\/[\w./-]*(?:claude-code|gemini-cli|codex-action|opencode|aider|cursor-agent|qwen-code|goose)[\w./-]*@/i;
const AGENT_CLI = /(?:^|[\s;&|(`])(?:npx\s+(?:-y\s+|--yes\s+)?)?(?:@anthropic-ai\/claude-code|@google\/gemini-cli|@openai\/codex|@qwen-code\/qwen-code|claude|gemini|codex|aider|opencode|cursor-agent|qwen|goose)(?:@[\w.-]+)?\s+(?:-|exec\b|run\b)/m;
const UNTRUSTED_EXPRESSION = /\$\{\{\s*(github\.event\.(?:issue|pull_request|comment|review|review_comment|discussion)\.(?:title|body)|github\.event\.pull_request\.head\.(?:ref|label)|github\.event\.head_commit\.message|github\.event\.commits[^}]*|github\.head_ref)\s*\}\}/g;
const PERMISSIONS_OFF = /--dangerously-skip-permissions\b|--dangerously-bypass-approvals-and-sandbox\b|--yolo\b|--approval-mode[=\s]+["']?yolo\b|--permission-mode[=\s]+["']?bypassPermissions\b/;
const HEAD_CHECKOUT = /github\.event\.pull_request\.head\.(?:sha|ref)|refs\/pull\/|github\.head_ref/;
/**
 * Conditions that limit a job to trusted people: author association, named users, same-repository
 * PRs, a label (only people with triage access can add one), or a permission-check job.
 */
const TRUST_CONDITION = /author_association|\.user\.login\s*==|github\.(?:triggering_)?actor\s*==|github\.event\.label\.name\s*==|head\.repo\.full_name\s*==\s*github\.repository|head\.repo\.fork\s*==\s*false|!\s*github\.event\.pull_request\.head\.repo\.fork|needs\.[\w-]+\.outputs\.[\w-]*(?:authori[sz]ed|allowed|trusted|permission)/i;

interface Step {
  if: string;
  uses: string;
  run: string;
  with: Record<string, unknown>;
  env: Record<string, unknown>;
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function triggers(doc: Record<string, unknown>): Set<string> {
  // YAML 1.1 parsers read a bare `on` as true; js-yaml (1.2) keeps "on".
  const on = doc.on ?? doc.true;
  if (typeof on === 'string') return new Set([on]);
  if (Array.isArray(on)) return new Set(on.map(String));
  return new Set(Object.keys(record(on)));
}

function steps(job: Record<string, unknown>): Step[] {
  const raw = Array.isArray(job.steps) ? job.steps : [];
  return raw.map((s) => {
    const r = record(s);
    return {
      if: typeof r.if === 'string' ? r.if : '',
      uses: typeof r.uses === 'string' ? r.uses : '',
      run: typeof r.run === 'string' ? r.run : '',
      with: record(r.with),
      env: record(r.env),
    };
  });
}

function isAgent(step: Step): boolean {
  return AGENT_ACTION.test(step.uses) || AGENT_CLI.test(step.run);
}

function stepText(step: Step): string {
  return [step.run, ...Object.values(step.with).map(String), ...Object.values(step.env).map(String)].join('\n');
}

class Locator {
  private readonly starts: number[] = [0];
  constructor(private readonly text: string) {
    for (let i = 0; i < text.length; i++) if (text[i] === '\n') this.starts.push(i + 1);
  }
  /** Line of the first occurrence of `needle` at or after `from`, and the index found. */
  find(needle: string, from = 0): { line: number; index: number } {
    let index = needle ? this.text.indexOf(needle, from) : -1;
    if (index < 0 && from > 0) index = this.text.indexOf(needle);
    if (index < 0) return { line: 1, index: from };
    let lo = 0;
    let hi = this.starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.starts[mid] <= index) lo = mid; else hi = mid - 1;
    }
    return { line: lo + 1, index };
  }
}

function firstLine(s: string): string {
  return s.split('\n').map((l) => l.trim()).find((l) => l !== '') ?? '';
}

/** Scans one workflow file. Files that are not valid YAML are left to GitHub to reject. */
export function scanWorkflowText(file: string, text: string): AgentConfigFinding[] {
  let doc: unknown;
  try {
    doc = loadYaml(text);
  } catch {
    return [];
  }
  const workflow = record(doc);
  const jobs = record(workflow.jobs);
  if (Object.keys(jobs).length === 0) return [];
  const on = triggers(workflow);
  const untrusted = [...on].filter((t) => UNTRUSTED_TRIGGERS.has(t));
  const loc = new Locator(text);
  const findings: AgentConfigFinding[] = [];
  const add = (check: AgentConfigCheck, line: number, message: string, excerpt?: string, severity?: 'warning'): void => {
    findings.push({ check, severity: severity ?? AGENT_CONFIG_CHECKS[check].severity, file, line, column: 1, message, ...(excerpt ? { excerpt } : {}) });
  };
  // Severity of prompt injection depends on the trigger, so it is set per finding.
  const addInjection = (line: number, message: string, excerpt: string, gated: boolean): void => {
    findings.push({ check: 'agent-prompt-injection', severity: untrusted.length > 0 && !gated ? 'error' : 'warning', file, line, column: 1, message, excerpt });
  };

  let cursor = 0;
  for (const [jobName, rawJob] of Object.entries(jobs)) {
    const job = record(rawJob);
    const jobSteps = steps(job);
    cursor = loc.find(`${jobName}:`, cursor).index;
    // A required environment (reviewers approve each run) or a trust condition is a human gate.
    const jobGated = job.environment !== undefined || TRUST_CONDITION.test(typeof job.if === 'string' ? job.if : '');
    const headCheckout = on.has('pull_request_target') && jobSteps.some((s) => /^actions\/checkout@/i.test(s.uses) && HEAD_CHECKOUT.test(String(s.with.ref ?? '')));

    for (const step of jobSteps) {
      const anchor = step.uses || firstLine(step.run);
      const at = loc.find(anchor, cursor);
      cursor = at.index;
      if (!isAgent(step)) continue;
      const gated = jobGated || TRUST_CONDITION.test(step.if);
      const gateNote = gated ? ' The job looks limited to trusted people or approved runs; confirm that the condition holds for every trigger.' : '';
      const agent = step.uses ? step.uses.replace(/@.*$/, '') : firstLine(step.run).slice(0, 60);
      const inputs = stepText(step);

      const exprs = [...new Set([...inputs.matchAll(UNTRUSTED_EXPRESSION)].map((m) => m[1]))];
      if (exprs.length > 0) {
        const first = [...text.slice(at.index).matchAll(UNTRUSTED_EXPRESSION)][0];
        const line = first ? loc.find(first[0], at.index).line : at.line;
        const who = untrusted.length > 0 ? `Anyone who can open an issue or pull request can write this text (${untrusted.join(', ')}), so they can give the agent instructions.` : 'Whoever writes this text can give the agent instructions.';
        addInjection(line,
          `The AI agent step (${agent}) reads ${exprs.map((e) => `\`${e}\``).join(', ')}. ${who} Don't give an agent that reads untrusted text secrets or a write token, and treat its output as untrusted (PromptPwnd).${gateNote}`,
          exprs.join(', '), gated);
      }

      if (headCheckout) {
        add('agent-untrusted-checkout', at.line,
          `This pull_request_target workflow checks out the pull request's code and runs an AI agent (${agent}) on it with the base repository's secrets and token. A malicious pull request can instruct the agent through its code, comments or file names. Run agents on untrusted changes under pull_request, without secrets or write permissions.${gateNote}`,
          agent, gated ? 'warning' : undefined);
      }

      const off = PERMISSIONS_OFF.exec(inputs);
      if (off) {
        add('agent-permissions-disabled', loc.find(off[0], at.index).line,
          `The AI agent (${agent}) runs with its permission checks turned off (${off[0]}). Anything it reads can make it run any command with this job's token and secrets. Give it an explicit list of allowed tools instead.`,
          off[0]);
      }

      const open = step.with.allowed_non_write_users;
      if (/claude-code-action/i.test(step.uses) && open !== undefined && String(open).trim() !== '') {
        add('agent-open-trigger', loc.find('allowed_non_write_users', at.index).line,
          `allowed_non_write_users lets people without write access to the repository start ${agent}${String(open).trim() === '*' ? ' (all of them)' : ''}. They can then direct the agent, which runs with this workflow's secrets.`,
          `allowed_non_write_users: ${String(open)}`);
      }
    }
  }
  // A step found twice (same text in two jobs) is reported once per line.
  const seen = new Set<string>();
  return findings.filter((f) => {
    const key = `${f.check}:${f.line}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
