import { describe, expect, it } from 'vitest';
import { ruleTester } from '../helpers/rule-tester';
import { noHardcodedSecret, providerKey } from '../../src/rules/security/no-hardcoded-secret';
import { detectHookBypass, fromPowerShell } from '../../cli/utils/integrity/commands';
import { handleHookInput } from '../../cli/commands/claude-hook';
import { mergeAiGuardHook } from '../../cli/commands/init-claude';
import { checkPython } from '../../cli/utils/python/checks';

// Fake keys, joined here so secret scanners do not flag this file.
const BODY = 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8';
const stripe = ['sk', 'live', BODY].join('_');
const github = ['ghp', BODY].join('_');
const openai = ['sk', 'proj', BODY].join('-');

const reported = (code: string, output: string): object => ({
  code,
  output: null,
  errors: [{ messageId: 'hardcodedKeyArgument', suggestions: [{ messageId: 'useEnv', output }] }],
});

ruleTester.run('no-hardcoded-secret (keys passed directly into a call)', noHardcodedSecret, {
  valid: [
    `new Stripe(process.env.STRIPE_SECRET_KEY);`,
    `new Stripe('sk_live_your_key_here_please');`,
    `new Stripe('sk_live_xxxxxxxxxxxxxxxxxxxx');`,
    `value.startsWith('sk_live_');`,
    `new Stripe(...args);`,
    { code: `new Stripe('${stripe}');`, filename: '/repo/tests/billing.test.ts' },
  ],
  invalid: [
    reported(`new Stripe('${stripe}', { apiVersion: '2024-06-20' });`, `new Stripe(process.env.STRIPE_SECRET_KEY, { apiVersion: '2024-06-20' });`),
    reported(`const stripe = require('stripe')('${stripe}');`, `const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);`),
    reported(`client.setToken(\`${github}\`);`, `client.setToken(process.env.GITHUB_TOKEN);`),
    reported(`headers.set('Authorization', 'Bearer ${openai}');`, `headers.set('Authorization', process.env.OPENAI_API_KEY);`),
  ] as never,
});

describe('providerKey', () => {
  it('names the provider and its usual variable', () => {
    expect(providerKey(stripe)).toEqual({ provider: 'Stripe', envName: 'STRIPE_SECRET_KEY' });
    expect(providerKey(['sk', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6'].join('-'))).toEqual({ provider: 'API', envName: 'API_KEY' });
    expect(providerKey('hello')).toBeNull();
  });
});

describe('command guard in PowerShell', () => {
  const ask = async (tool_name: string, command: string): Promise<string | undefined> => {
    const out = await handleHookInput({ hook_event_name: 'PreToolUse', tool_name, tool_input: { command } }, { bashGuard: 'ask' } as never);
    return (out as { hookSpecificOutput?: { permissionDecision?: string } } | null)?.hookSpecificOutput?.permissionDecision;
  };

  it.each([
    'git commit -am "wip" --no-verify',
    '$env:HUSKY=0; git commit -m wip',
    '$env:HUSKY = "0"\ngit commit -m wip',
    "$env:SKIP = 'eslint,tests'; git commit -m wip",
    'npx ai-guard integrity --turn-off integrity-test-skipped',
  ])('asks before %s', async (command) => {
    expect(await ask('PowerShell', command)).toBe('ask');
  });

  it.each(['git commit -m "explain --no-verify"', '$env:HUSKY = "1"; git commit -m wip', '$env:NODE_ENV = "test"; npm test'])('lets %s run', async (command) => {
    expect(await ask('PowerShell', command)).toBeUndefined();
  });

  it('leaves the rest of the command as it is', () => {
    expect(fromPowerShell('$env:A = "x y"; git status; $b = 1')).toBe('A=x_y git status; $b = 1');
  });

  it('shows the command as written, once', () => {
    expect(detectHookBypass('git commit -am "wip" --no-verify').map((w) => w.token)).toEqual(['git commit -am "wip" --no-verify']);
  });
});

describe('init-hooks: setups that only watch Bash', () => {
  const COMMAND = 'node "${CLAUDE_PROJECT_DIR}/node_modules/eslint-plugin-ai-guard/dist/cli/hook.js" --agent claude';
  const ours = { type: 'command', command: COMMAND };
  const theirs = { type: 'command', command: 'echo test' };
  const merge = (PreToolUse: object[]): ReturnType<typeof mergeAiGuardHook> => mergeAiGuardHook({ hooks: { PreToolUse } } as never);

  it('widens a group that holds only AI Guard, once', () => {
    const first = merge([{ matcher: 'Bash', hooks: [ours] }]);
    expect(first.added).toContain('PreToolUse');
    expect(first.settings.hooks!.PreToolUse).toEqual([{ matcher: 'Bash|PowerShell', hooks: [ours] }]);
    expect(mergeAiGuardHook(first.settings).changed).toBe(false);
  });

  it('moves AI Guard out of a shared group, so other hooks keep their matcher', () => {
    expect(merge([{ matcher: 'Bash', hooks: [theirs, ours] }]).settings.hooks!.PreToolUse).toEqual([
      { matcher: 'Bash', hooks: [theirs] },
      { matcher: 'Bash|PowerShell', hooks: [ours] },
    ]);
  });

  it('leaves a matcher the user chose', () => {
    expect(merge([{ matcher: 'Bash(git *)', hooks: [ours] }]).added).not.toContain('PreToolUse');
  });
});

describe('Python: keys passed directly into a call', () => {
  const ids = (code: string, file = 'app/billing.py'): string[] => checkPython(code + '\n', file).map((i) => i.ruleId);

  it('reports complete provider keys, once', () => {
    expect(ids(`client = stripe.StripeClient("${stripe}")`)).toEqual(['ai-guard/python/hardcoded-secret']);
    expect(ids(`session.headers.update(build("Authorization", "Bearer ${github}"))`)).toEqual(['ai-guard/python/hardcoded-secret']);
    expect(ids(`client = OpenAI(api_key="${openai}")`)).toEqual(['ai-guard/python/hardcoded-secret']);
  });

  it('stays quiet on prefixes, placeholders, tests and docstrings', () => {
    expect(ids('ok = value.startswith("sk_live_")')).toEqual([]);
    expect(ids('client = stripe.StripeClient("sk_live_xxxxxxxxxxxxxxxxxxxx")')).toEqual([]);
    expect(ids(`client = stripe.StripeClient("${stripe}")`, 'tests/test_billing.py')).toEqual([]);
    expect(ids(`def f():\n    """Example: Client('${stripe}')"""\n    return 1`)).toEqual([]);
  });
});
