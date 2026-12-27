import type { AgentName } from './agents.js';

/**
 * The coding agent whose shell this process runs in, from the environment
 * variables the agents set. Cursor and Codex come first: IDE extensions set
 * CLAUDECODE in every integrated terminal.
 */
export function currentAgent(env: NodeJS.ProcessEnv = process.env): AgentName | null {
  if (env.CURSOR_AGENT || env.CURSOR_EXTENSION_HOST_ROLE === 'agent-exec') return 'cursor';
  if (env.CODEX_SANDBOX || env.CODEX_THREAD_ID || env.CODEX_CI) return 'codex';
  if (env.CLAUDECODE || env.CLAUDE_CODE_CHILD_SESSION) return 'claude';
  return null;
}
