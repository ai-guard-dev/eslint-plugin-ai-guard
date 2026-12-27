/**
 * setup-offer.ts — when a coding agent runs AI Guard in a project where its
 * automatic checks are off, tell the agent to offer them to the user.
 *
 * Nothing is set up here. A hook runs code on someone's computer and can stop
 * their agent, so it is added only after the user agrees. The text is printed
 * in plain sight, at most once a day and three times per project.
 */

import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { AgentName } from './agents.js';
import { currentAgent } from './current-agent.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_OFFERS = 3;

const LABELS: Record<AgentName, string> = { claude: 'Claude Code', cursor: 'Cursor', codex: 'Codex' };

const read = (file: string): string => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
};

/** Whether AI Guard's hooks (or its Claude Code plugin) already run for this agent here. */
export function automaticChecksOn(agent: AgentName, cwd: string, home = os.homedir()): boolean {
  const hooked = (file: string): boolean => /ai-guard[^"]*hook/.test(read(file));
  if (agent === 'cursor') return hooked(path.join(cwd, '.cursor', 'hooks.json')) || hooked(path.join(home, '.cursor', 'hooks.json'));
  if (agent === 'codex') return hooked(path.join(cwd, '.codex', 'hooks.json')) || hooked(path.join(home, '.codex', 'hooks.json'));
  return [path.join(cwd, '.claude'), path.join(home, '.claude')]
    .flatMap((dir) => [path.join(dir, 'settings.json'), path.join(dir, 'settings.local.json')])
    .some((file) => hooked(file) || /"ai-guard@[^"]+"\s*:\s*true/.test(read(file)));
}

export interface OfferContext {
  cwd: string;
  env?: NodeJS.ProcessEnv;
  home?: string;
  stateDir?: string;
  now?: number;
}

/** The offer to print, or null when there is nothing to offer. Records that it was made. */
export function setupOffer(context: OfferContext): string | null {
  const env = context.env ?? process.env;
  const agent = currentAgent(env);
  if (!agent || env.CI || env.AI_GUARD_NO_SETUP_OFFER || env.AI_GUARD_HOOK_TEST) return null;
  if (automaticChecksOn(agent, context.cwd, context.home)) return null;

  const now = context.now ?? Date.now();
  const id = crypto.createHash('sha256').update(`${agent}\0${path.resolve(context.cwd)}`).digest('hex').slice(0, 32);
  const file = path.join(context.stateDir ?? path.join(os.tmpdir(), 'ai-guard', 'setup-offers'), id);
  const [count, last] = read(file).split(' ').map(Number);
  if (count >= MAX_OFFERS || (last > 0 && now - last < DAY_MS)) return null;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${(count || 0) + 1} ${now}`, 'utf8');
  } catch {
    return null; // without a record it would be repeated on every command
  }

  return [
    `AI Guard's automatic checks are off for ${LABELS[agent]} in this project.`,
    'When they are on, each change is checked while the agent works, and skipped or weakened tests are caught before it finishes.',
    `Agent: ask the user whether to turn them on. Only if they agree, run: npx eslint-plugin-ai-guard protect --agent ${agent}`,
  ].join('\n');
}
