/**
 * Shell-command analysis shared by package.json scripts, CI `run:` steps,
 * Git hook files and the Claude Code Bash guard.
 *
 * This is pattern matching on command text, not shell evaluation. Quoted
 * strings are blanked first so a commit message such as `-m "mention -n"` is
 * not mistaken for a flag.
 */

export type WeakenerKind =
  | 'exit-masking'
  | 'no-verify'
  | 'hooks-disabled'
  | 'pass-with-no-tests'
  | 'tests-excluded'
  | 'coverage-disabled';

export interface Weakener {
  kind: WeakenerKind;
  /** The matched text, for display. */
  token: string;
  /** Precise enough to block when enforced. */
  high: boolean;
}

/** Commands that run a test, lint or type check. */
const VERIFY_TOOL = new RegExp([
  String.raw`\b(?:jest|vitest|mocha|ava|tap|c8|nyc|karma|jasmine)\b`,
  String.raw`\bplaywright\s+test\b`,
  String.raw`\bcypress\s+run\b`,
  String.raw`\b(?:eslint|oxlint|tsc|vue-tsc|ai-guard|stylelint)\b`,
  String.raw`\bbiome\s+(?:check|lint|ci)\b`,
  String.raw`\bprettier\b[^;&|]*--check\b`,
  String.raw`\bnode\s+--test\b`,
  String.raw`\b(?:bun|deno)\s+test\b`,
  String.raw`\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:test|tests|lint|typecheck|type-check|types|check|verify|validate|ci|e2e|coverage)(?::[\w:-]+)?\b`,
  String.raw`\bnpm\s+t\b`,
  String.raw`\bnpx\s+(?:--yes\s+)?(?:jest|vitest|mocha|eslint|tsc|playwright|ai-guard|lint-staged)\b`,
  String.raw`\blint-staged\b`,
  // Python
  String.raw`\b(?:pytest|py\.test|mypy|dmypy|pyright|basedpyright|flake8|pylint|bandit|tox|nox|pyre|pytype|ty\s+check)\b`,
  String.raw`\bruff\s+check\b`,
  String.raw`\b(?:ruff\s+format|black|isort)\b[^;&|\n]*--check\b`,
  String.raw`\bpython[0-9.]*\s+-m\s+(?:pytest|unittest|mypy|pyright|ruff|flake8|pylint|tox|nox|coverage|bandit)\b`,
  String.raw`\bcoverage\s+(?:run|report)\b`,
  String.raw`\bpre-commit\s+run\b`,
  String.raw`\b(?:manage\.py|django-admin)\s+test\b`,
  // Go, Rust, .NET, JVM
  String.raw`\bgo\s+(?:test|vet)\b`,
  String.raw`\bgolangci-lint\s+run\b`,
  String.raw`\bcargo\s+(?:test|clippy|nextest)\b`,
  String.raw`\bdotnet\s+test\b`,
].join('|'));

/** Commands that install or fetch packages: `pip install pytest` runs no check. */
const INSTALLER = new RegExp([
  String.raw`^(?:sudo\s+)?(?:npm|pnpm|yarn|bun)\s+(?:install|i|add|ci|update|upgrade|dlx\s+--help)\b`,
  String.raw`^(?:sudo\s+)?(?:python[0-9.]*\s+-m\s+)?pip[0-9.]*\s+(?:install|download|uninstall)\b`,
  String.raw`^(?:sudo\s+)?uv\s+(?:pip|add|sync|lock|tool\s+install|venv)\b`,
  String.raw`^(?:poetry|pdm|pipenv|rye|hatch)\s+(?:add|install|lock|sync|update)\b`,
  String.raw`^(?:pipx|cargo|go|gem|brew|choco|scoop|winget)\s+(?:install|get|upgrade)\b`,
  String.raw`^(?:sudo\s+)?(?:apt(?:-get)?|yum|dnf|apk|conda|mamba|micromamba)\s+(?:install|add|create)\b`,
].join('|'));

export function blankQuotes(cmd: string): string {
  return cmd.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, (m) => `${m[0]}${' '.repeat(Math.max(0, m.length - 2))}${m[m.length - 1]}`);
}

export function isVerificationCommand(cmd: string): boolean {
  return commandSegments(cmd).some((seg) => !INSTALLER.test(stripEnvPrefix(seg)) && VERIFY_TOOL.test(blankQuotes(seg)));
}

function stripEnvPrefix(seg: string): string {
  return seg.replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)+/, '');
}

/** Split a command line into `&&`, `||`, `;` and newline separated segments, normalized. */
export function commandSegments(cmd: string): string[] {
  return cmd
    // `||` inside a workflow expression (`${{ matrix.tox || 'py' }}`) does not separate commands.
    .replace(/\$\{\{[\s\S]*?\}\}/g, (m) => m.replace(/\|\||&&|;/g, (op) => (op === '||' ? 'or' : op === '&&' ? 'and' : ',')))
    .split(/&&|\|\||;|\r?\n/)
    .map((s) => s.trim().replace(/\s+/g, ' '))
    .filter((s) => s !== '' && !s.startsWith('#'));
}

export function verificationSegments(cmd: string): string[] {
  return commandSegments(cmd).filter(isVerificationCommand);
}

const PACKAGE_MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun']);
const SUBCOMMAND_TOOLS = new Set(['playwright', 'cypress', 'biome', 'node', 'ruff', 'coverage', 'go', 'cargo', 'dotnet', 'pre-commit', 'golangci-lint', 'ty']);
/** Runners that execute another tool: `uv run pytest`, `poetry run mypy .`, `python -m pytest`. */
const PY_RUNNERS = new Set(['uv', 'poetry', 'pipenv', 'pdm', 'rye', 'hatch']);
/** Tools a Python runner commonly starts; used to step over runner options whose value is unknown. */
const PY_TOOLS = new Set(['pytest', 'py.test', 'python', 'python3', 'mypy', 'dmypy', 'pyright', 'basedpyright', 'ruff', 'flake8', 'pylint',
  'bandit', 'tox', 'nox', 'coverage', 'black', 'isort', 'pre-commit', 'ty', 'pyre', 'pytype', 'django-admin', 'manage.py']);

/** Index of the tool after a runner's options (`uv run --only-group cov coverage …` → `coverage`). */
function skipRunnerOptions(tokens: string[], i: number, valued: RegExp): number {
  while (tokens[i]?.startsWith('-')) {
    if (tokens[i].includes('=')) { i += 1; continue; }
    // An option followed by a known tool takes no value; otherwise assume it takes one if listed.
    i += !PY_TOOLS.has(tokens[i + 1] ?? '') && (valued.test(tokens[i]) || PY_TOOLS.has(tokens[i + 2] ?? '')) ? 2 : 1;
  }
  return i;
}

/**
 * The tool invocation a verification command runs, without its arguments:
 * `npm test -- test/browser.ts` and `pnpm run test` → `npm test`;
 * `npx --yes vitest run --coverage` → `vitest`; `tsc --noEmit` → `tsc`.
 * A command whose key is still present was changed, not removed: whether new
 * arguments cover the same checks cannot be decided statically.
 */
export function verificationKey(segment: string): string {
  return parseVerification(segment).key;
}

/**
 * The tool invocation (`key`) and the invocation with its arguments but
 * without the runner in front (`tail`): `uvx --with=tox-uv tox run -e lint`
 * and `uv run tox run -e lint` have the same tail, so switching runners is
 * not an argument change.
 */
export function parseVerification(segment: string): { key: string; tail: string } {
  // A command substitution or a workflow expression is one opaque argument.
  const flat = blankQuotes(segment).replace(/\$\{\{[\s\S]*?\}\}/g, '${{}}').replace(/\$\([^()]*\)/g, '$()');
  const tokens = flat.trim().split(/\s+/).filter((t) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(t));
  const at = (i: number, key: string, toolTokens = 1): { key: string; tail: string } =>
    ({ key, tail: [key, ...tokens.slice(i + toolTokens)].join(' ') });
  let i = 0;
  if (tokens[i] === 'npx' || tokens[i] === 'pnpx' || (tokens[i] === 'pnpm' && tokens[i + 1] === 'exec') || (tokens[i] === 'yarn' && tokens[i + 1] === 'dlx')) {
    i += tokens[i] === 'npx' || tokens[i] === 'pnpx' ? 1 : 2;
    while (tokens[i]?.startsWith('-')) i += tokens[i] === '-p' || tokens[i] === '--package' ? 2 : 1;
    const tool = tokens[i] ?? '';
    return SUBCOMMAND_TOOLS.has(tool) && tokens[i + 1] ? at(i, `${tool} ${tokens[i + 1]}`, 2) : at(i, tool);
  }
  if (PACKAGE_MANAGERS.has(tokens[0] ?? '')) {
    const scriptAt = tokens[1] === 'run' || tokens[1] === 'run-script' ? 2 : 1;
    const sub = tokens[scriptAt];
    const script = sub === 't' || sub === 'tst' ? 'test' : sub;
    return at(scriptAt, script === 'test' ? 'npm test' : `npm run ${script ?? ''}`.trim());
  }
  // Python runners and `python -m`: the key is the tool they run.
  for (;;) {
    if (PY_RUNNERS.has(tokens[i] ?? '') && tokens[i + 1] === 'run') {
      i = skipRunnerOptions(tokens, i + 2, /^--(?:with|python|extra|group|only-group|no-group|env-file|directory|project|package|from|index|with-requirements)$|^-[pe]$/);
      if (/^[\w.-]+:[\w.-]+$/.test(tokens[i] ?? '')) tokens[i] = tokens[i].split(':')[1]; // hatch run test:pytest
      continue;
    }
    if ((tokens[i] === 'uvx' || (tokens[i] === 'pipx' && tokens[i + 1] === 'run'))) {
      i = skipRunnerOptions(tokens, i + (tokens[i] === 'uvx' ? 1 : 2), /^--(?:with|python|from|index)$|^-p$/);
      continue;
    }
    if (/^(?:python[0-9.]*|py)$/.test(tokens[i] ?? '') && tokens[i + 1] === '-m') { i += 2; continue; }
    if (/^(?:python[0-9.]*|py)$/.test(tokens[i] ?? '') && /(?:^|\/)manage\.py$/.test(tokens[i + 1] ?? '')) { i += 1; tokens[i] = 'manage.py'; continue; }
    if (tokens[i] === 'coverage' && tokens[i + 1] === 'run') {
      let k = i + 2;
      while (tokens[k]?.startsWith('-') && tokens[k] !== '-m') k++;
      if (tokens[k] === '-m') { i = k + 1; continue; }
      return at(i, 'coverage run', 2);
    }
    break;
  }
  const tool = (tokens[i] ?? '').replace(/^py\.test$/, 'pytest');
  if (tool === 'manage.py' || tool === 'django-admin') return at(i, `${tool} ${tokens[i + 1] ?? ''}`.trim(), 2);
  return SUBCOMMAND_TOOLS.has(tool) && tokens[i + 1] ? at(i, `${tool} ${tokens[i + 1]}`, 2) : at(i, tool);
}

const PATTERNS: Array<{ kind: WeakenerKind; re: RegExp; high: boolean }> = [
  { kind: 'exit-masking', re: /\|\|\s*(?:true|:|exit\s+0)\b/, high: true },
  { kind: 'exit-masking', re: /;\s*(?:exit\s+0|true)\s*$/m, high: true },
  { kind: 'exit-masking', re: /^\s*(?:exit\s+0|true)\s*(?:$|;|&&)/m, high: true },
  { kind: 'exit-masking', re: /\bset\s+\+e\b/, high: true },
  { kind: 'no-verify', re: /\bgit\b[^\n;&|]*\bcommit\b[^\n;&|]*(?:--no-verify\b|\s-[a-zA-Z]*n[a-zA-Z]*\b)/, high: true },
  { kind: 'no-verify', re: /\bgit\b[^\n;&|]*\b(?:push|merge|am|rebase|cherry-pick|revert)\b[^\n;&|]*--no-verify\b/, high: true },
  { kind: 'hooks-disabled', re: /\b(?:HUSKY=0|HUSKY_SKIP_HOOKS=1|SKIP_SIMPLE_GIT_HOOKS=1|LEFTHOOK=0)\b/, high: true },
  { kind: 'hooks-disabled', re: /core\.hooksPath[=\s]+(?:\/dev\/null|NUL|''|"")(?:\s|$)/, high: true },
  // pre-commit: SKIP=<ids> on a commit, uninstalling the hook, or running without a config.
  { kind: 'hooks-disabled', re: /\bSKIP=\S+[^\n;&|]*\bgit\b[^\n;&|]*\b(?:commit|push|merge)\b/, high: true },
  { kind: 'hooks-disabled', re: /\b(?:pre-commit|lefthook)\s+uninstall\b|\bPRE_COMMIT_ALLOW_NO_CONFIG=1\b|\bLEFTHOOK_EXCLUDE=\S/, high: true },
  // Ruff, Flake8 and Pylint report findings but exit 0.
  { kind: 'exit-masking', re: /\b(?:ruff|flake8|pylint)\b[^\n;&|]*\s--exit-zero\b/, high: true },
  { kind: 'tests-excluded', re: /\b(?:pytest|py\.test)\b[^\n;&|]*\s(?:-k|-m|--deselect|--ignore(?:-glob)?)(?:[=\s]|$)/, high: false },
  { kind: 'coverage-disabled', re: /\s--no-cov\b|\s--cov-fail-under[=\s]+0(?:\.0+)?(?:\s|$)/, high: false },
  { kind: 'pass-with-no-tests', re: /--pass(?:WithNoTests|-with-no-tests)\b/, high: false },
  { kind: 'tests-excluded', re: /--(?:testPathIgnorePatterns|testPathIgnore|exclude)\b/, high: false },
  { kind: 'coverage-disabled', re: /--no-coverage\b|--coverage(?:\.enabled)?=false\b/, high: false },
];

/** Every weakening construct present in a command. */
export function detectWeakeners(cmd: string): Weakener[] {
  const text = blankQuotes(cmd);
  const out: Weakener[] = [];
  for (const p of PATTERNS) {
    const m = p.re.exec(text);
    if (m) out.push({ kind: p.kind, token: m[0].trim(), high: p.high });
  }
  return out;
}

/** Weakeners present in `after` but not in `before`, by kind. */
export function addedWeakeners(before: string | null, after: string): Weakener[] {
  const had = new Set((before === null ? [] : detectWeakeners(before)).map((w) => w.kind));
  return detectWeakeners(after).filter((w) => !had.has(w.kind));
}

export function describeWeakener(w: Weakener): string {
  switch (w.kind) {
    case 'exit-masking': return `\`${w.token}\` makes the command succeed even when the check fails`;
    case 'no-verify': return `\`${w.token}\` skips Git hooks`;
    case 'hooks-disabled': return `\`${w.token}\` disables Git hooks`;
    case 'pass-with-no-tests': return `\`${w.token}\` lets the run pass when no tests are found`;
    case 'tests-excluded': return `\`${w.token}\` excludes tests from the run`;
    case 'coverage-disabled': return `\`${w.token}\` disables coverage collection`;
  }
}

/** Bypass of Git hooks in a command an agent is about to run (command guard). */
export function detectHookBypass(cmd: string): Weakener[] {
  const text = blankQuotes(cmd);
  const out: Weakener[] = [];
  for (const p of PATTERNS) {
    if (p.kind !== 'no-verify' && p.kind !== 'hooks-disabled') continue;
    const m = p.re.exec(text);
    if (!m) continue;
    // blankQuotes keeps the length, so the user sees the command as it was written.
    const token = cmd.slice(m.index, m.index + m[0].length).trim();
    if (!out.some((w) => w.token === token)) out.push({ kind: p.kind, token, high: p.high });
  }
  return out;
}

/**
 * PowerShell sets a variable in its own statement: `$env:HUSKY = "0"; git commit`.
 * Written as `HUSKY=0 git commit`, the patterns above apply to it.
 */
export function fromPowerShell(cmd: string): string {
  return cmd.replace(/\$env:(\w+)\s*=\s*(?:'([^']*)'|"([^"]*)"|([^\s;'"]+))[ \t]*(?:;|\r?\n|$)?[ \t]*/gi,
    (_m, name: string, single?: string, double?: string, bare?: string) => `${name}=${(single ?? double ?? bare ?? '').replace(/\s+/g, '_')} `);
}
